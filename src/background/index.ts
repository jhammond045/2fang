import { fetchExternalLiveTotp } from '../lib/bridge.ts';
import { normalizeHost, parseWebUrl } from '../lib/domain.ts';
import type { BackgroundRequest, BackgroundResponse, ContentRequest } from '../lib/messages.ts';
import { generateAccountCode } from '../lib/otp.ts';
import type { Account } from '../lib/types.ts';
import { parseAnyOtpAuthUri } from '../lib/otpauth.ts';
import { scanScreenshotForOtpAuth } from '../lib/qr.ts';
import {
  addAccount,
  addAccountsBatch,
  addExcludedField,
  findAccountsForPage,
  getAccounts,
  getExcludedFields,
  getRecentCopy,
  getSettings,
  getVaultStatus,
  incrementHotpCounter,
  markAccountUsed,
  removeExcludedField,
  removeFieldBinding,
  saveFieldBinding,
  setBindingAutoFill,
} from '../lib/storage.ts';
import type { PageQrCandidate, SiteAccountMatch } from '../lib/types.ts';

const MENU_SCAN_QR = 'twofang-scan-page-qr';
const MENU_FILL_CODE = 'twofang-fill-code';

function setupContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SCAN_QR,
      title: 'Scan QR code with 2fang',
      contexts: ['page', 'image', 'selection', 'frame'],
    });
    chrome.contextMenus.create({
      id: MENU_FILL_CODE,
      title: 'Fill 2FA code with 2fang',
      contexts: ['editable', 'page'],
    });
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  setupContextMenus();
  if (details.reason === 'install') {
    const url = chrome.runtime.getURL('welcome.html');
    void chrome.tabs.create({ url });
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
});

async function resolveAccountCode(
  account: Account,
): Promise<{ code: string; remaining: number; period: number }> {
  if (account.secret) {
    return generateAccountCode(account);
  }
  if (account.externalRef) {
    return fetchExternalLiveTotp(account.externalRef.provider, account.externalRef.itemId);
  }
  throw new Error('Account has neither a local secret nor an external vault link');
}

/**
 * Update toolbar badge for a tab based on matching 2fang accounts (or locked state).
 */
async function updateBadgeForTab(tabId: number, url?: string): Promise<void> {
  const vault = await getVaultStatus();
  if (vault.locked) {
    await chrome.action.setBadgeText({ tabId, text: '•' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#64748b' });
    await chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
    return;
  }

  const parsed = parseWebUrl(url);
  if (!parsed) {
    await chrome.action.setBadgeText({ tabId, text: '' });
    return;
  }

  const matches = await findAccountsForPage(parsed.host, parsed.pathname);
  if (matches.length > 0) {
    await chrome.action.setBadgeText({ tabId, text: String(matches.length) });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#059669' });
    await chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
  } else {
    await chrome.action.setBadgeText({ tabId, text: '' });
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await updateBadgeForTab(tabId, tab.url);
  } catch {
    // Tab may have closed
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    await updateBadgeForTab(tabId, tab.url);
  }
});

chrome.storage.onChanged.addListener(async () => {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id) {
      await updateBadgeForTab(activeTab.id, activeTab.url);
    }
  } catch {
    // Ignore
  }
});

async function ensureContentScript(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'GET_QR_CANDIDATES' } satisfies ContentRequest);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js'],
    });
  }
}

async function notifyTab(tabId: number, message: ContentRequest): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // Tab may not accept content scripts
  }
}

async function triggerPageQrScan(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.id || !tab.windowId) return;
  const parsedUrl = parseWebUrl(tab.url);

  try {
    await ensureContentScript(tab.id);
    const vault = await getVaultStatus();
    if (vault.locked) {
      await notifyTab(tab.id, {
        type: 'SHOW_TOAST',
        message: '2fang vault is locked. Click the 2fang icon to unlock first.',
        tone: 'info',
      });
      return;
    }

    let candidates: PageQrCandidate[] = [];
    try {
      const resp = (await chrome.tabs.sendMessage(tab.id, {
        type: 'GET_QR_CANDIDATES',
      } satisfies ContentRequest)) as { ok: boolean; candidates?: PageQrCandidate[] };
      if (resp?.ok && resp.candidates) candidates = resp.candidates;
    } catch {
      // Proceed without DOM candidates
    }

    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const scan = await scanScreenshotForOtpAuth(dataUrl, { candidates });

    if (scan.otpauthUri) {
      const items = parseAnyOtpAuthUri(scan.otpauthUri);
      if (items.length > 1) {
        const { imported, skippedDuplicates } = await addAccountsBatch(
          items.map((item) => ({ ...item, domain: parsedUrl?.host })),
        );
        await notifyTab(tab.id, {
          type: 'SHOW_TOAST',
          message: `Imported ${imported.length} account${imported.length === 1 ? '' : 's'} from Google Authenticator${skippedDuplicates ? ` (${skippedDuplicates} skipped)` : ''}`,
          tone: 'success',
        });
      } else {
        const { account, duplicate } = await addAccount({
          ...items[0],
          domain: parsedUrl?.host,
        });
        const label = account.issuer ? `${account.issuer} (${account.label})` : account.label;
        await notifyTab(tab.id, {
          type: 'SHOW_TOAST',
          message: duplicate ? `Already in 2fang: ${label}` : `Added ${label} to 2fang`,
          tone: 'success',
        });
      }
      await notifyTab(tab.id, { type: 'REFRESH_PAGE_BINDINGS' });
      await updateBadgeForTab(tab.id, tab.url);
      return;
    }

    await notifyTab(tab.id, {
      type: 'START_REGION_SELECT',
      domain: parsedUrl?.host,
    });
  } catch (err) {
    await notifyTab(tab.id, {
      type: 'SHOW_TOAST',
      message: err instanceof Error ? err.message : 'Could not scan this page',
      tone: 'error',
    });
  }
}

async function triggerQuickFill(tab: chrome.tabs.Tab): Promise<void> {
  if (!tab.id) return;
  const parsedUrl = parseWebUrl(tab.url);
  if (!parsedUrl) return;

  await ensureContentScript(tab.id);
  const vault = await getVaultStatus();
  if (vault.locked) {
    await notifyTab(tab.id, {
      type: 'SHOW_TOAST',
      message: '2fang vault is locked. Open 2fang to unlock.',
      tone: 'info',
    });
    return;
  }

  const matches = await findAccountsForPage(parsedUrl.host, parsedUrl.pathname);
  if (matches.length === 0) {
    await notifyTab(tab.id, {
      type: 'SHOW_TOAST',
      message: 'No 2fang account linked to this site yet. Open 2fang to pick one.',
      tone: 'info',
    });
    return;
  }

  const best = matches[0];
  const settings = await getSettings();
  const { code } = await resolveAccountCode(best.account);

  const response = (await chrome.tabs.sendMessage(tab.id, {
    type: 'FILL_ACCOUNT_CODE',
    accountId: best.account.id,
    issuer: best.account.issuer,
    label: best.account.label,
    code,
    binding: best.bestBinding,
    autoFillDefault: settings.autoFillByDefault,
  } satisfies ContentRequest)) as { ok: boolean; filled?: boolean; binding?: any };

  if (response?.ok && response.filled) {
    if (response.binding) {
      await saveFieldBinding(best.account.id, response.binding);
    } else {
      await markAccountUsed(best.account.id, parsedUrl.host);
    }
    if (best.account.type === 'hotp') {
      await incrementHotpCounter(best.account.id);
    }
  } else {
    await notifyTab(tab.id, {
      type: 'START_FIELD_PICKER',
      accountId: best.account.id,
      issuer: best.account.issuer,
      label: best.account.label,
      code,
      autoFillDefault: settings.autoFillByDefault,
    });
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab) return;
  if (info.menuItemId === MENU_SCAN_QR) {
    await triggerPageQrScan(tab);
  } else if (info.menuItemId === MENU_FILL_CODE) {
    await triggerQuickFill(tab);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === 'scan-page-qr') {
    await triggerPageQrScan(tab);
  } else if (command === 'fill-otp') {
    await triggerQuickFill(tab);
  }
});

async function handleMessage(
  message: BackgroundRequest,
  sender: chrome.runtime.MessageSender,
): Promise<BackgroundResponse> {
  switch (message.type) {
    case 'GET_SITE_MATCHES': {
      const [settings, vault, excludedFields] = await Promise.all([
        getSettings(),
        getVaultStatus(),
        getExcludedFields(message.host),
      ]);
      if (vault.locked) {
        return { ok: true, matches: [], excludedFields, settings, locked: true };
      }
      const rawMatches = await findAccountsForPage(message.host, message.pathname);
      const matches: SiteAccountMatch[] = [];
      for (const { account, score, bestBinding } of rawMatches) {
        try {
          const { code, remaining, period } = await resolveAccountCode(account);
          matches.push({
            account,
            code,
            remaining,
            period,
            score,
            binding: bestBinding,
          });
        } catch {
          // If an external vault (e.g. Bitwarden CLI) is locked/unavailable, skip without crashing other accounts
        }
      }
      return { ok: true, matches, excludedFields, settings, locked: false };
    }

    case 'GENERATE_CODE': {
      const accounts = await getAccounts();
      const account = accounts.find((a) => a.id === message.accountId);
      if (!account) return { ok: false, error: 'Account not found or vault locked' };
      const { code, remaining, period } = await resolveAccountCode(account);
      if (message.consumeHotp && account.type === 'hotp' && account.secret) {
        await incrementHotpCounter(account.id);
      }
      return { ok: true, code, remaining, period };
    }

    case 'SAVE_FIELD_BINDING': {
      const updated = await saveFieldBinding(message.accountId, message.binding);
      if (!updated) return { ok: false, error: 'Account not found or vault locked' };
      if (sender.tab?.id) {
        await updateBadgeForTab(sender.tab.id, sender.tab.url);
      }
      return { ok: true };
    }

    case 'SET_BINDING_AUTOFILL': {
      const ok = await setBindingAutoFill(message.accountId, message.bindingId, message.autoFill);
      if (!ok) return { ok: false, error: 'Binding not found' };
      return { ok: true };
    }

    case 'REMOVE_FIELD_BINDING': {
      const ok = await removeFieldBinding(message.accountId, message.bindingId);
      if (!ok) return { ok: false, error: 'Binding not found' };
      return { ok: true };
    }

    case 'ADD_EXCLUDED_FIELD': {
      const excluded = await addExcludedField(message.excluded);
      return { ok: true, excluded };
    }

    case 'REMOVE_EXCLUDED_FIELD': {
      const ok = await removeExcludedField(message.excludedId);
      if (!ok) return { ok: false, error: 'Excluded field not found' };
      return { ok: true };
    }

    case 'CHECK_PASTE_LEARN': {
      const settings = await getSettings();
      const vault = await getVaultStatus();
      if (!settings.autoLearnOnPaste || vault.locked) {
        return { ok: true, learned: false };
      }

      const cleanedCode = message.pastedCode.replace(/\s+/g, '');
      if (!/^\d{4,10}$/.test(cleanedCode)) {
        return { ok: true, learned: false };
      }

      const accounts = await getAccounts();
      const recent = await getRecentCopy(180_000);
      let matchedAccount = recent
        ? accounts.find((a) => a.id === recent.accountId && recent.code === cleanedCode)
        : undefined;

      if (!matchedAccount) {
        const now = Date.now();
        for (const acc of accounts) {
          if (!acc.secret) continue;
          const cur = await generateAccountCode(acc, now);
          if (cur.code === cleanedCode) {
            matchedAccount = acc;
            break;
          }
          if (acc.type === 'totp') {
            const prev = await generateAccountCode(acc, now - acc.period * 1000);
            if (prev.code === cleanedCode) {
              matchedAccount = acc;
              break;
            }
          }
        }
      }

      if (!matchedAccount) {
        return { ok: true, learned: false };
      }

      const bindingToSave = {
        ...message.binding,
        host: normalizeHost(message.host),
        autoFill: settings.autoFillByDefault,
      };
      const updated = await saveFieldBinding(matchedAccount.id, bindingToSave);
      if (!updated) {
        return { ok: true, learned: false };
      }

      const savedBinding = updated.bindings.find(
        (b) => b.host === bindingToSave.host && b.selector === bindingToSave.selector,
      );

      if (sender.tab?.id) {
        await updateBadgeForTab(sender.tab.id, sender.tab.url);
      }

      return {
        ok: true,
        learned: true,
        account: updated,
        bindingId: savedBinding?.id,
      };
    }

    case 'CAPTURE_VISIBLE_TAB': {
      let windowId: number | undefined;
      if (message.tabId) {
        const tab = await chrome.tabs.get(message.tabId);
        windowId = tab.windowId;
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        windowId = tab?.windowId;
      }
      if (windowId === undefined) {
        return { ok: false, error: 'No active tab window found' };
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      return { ok: true, dataUrl };
    }

    case 'ADD_OTPAUTH_URI': {
      const items = parseAnyOtpAuthUri(message.uri);
      if (items.length > 1) {
        const { imported } = await addAccountsBatch(
          items.map((item) => ({ ...item, domain: message.domain })),
        );
        return {
          ok: true,
          account: imported[0] ?? (await getAccounts())[0],
          duplicate: imported.length === 0,
        };
      }
      const { account, duplicate } = await addAccount({
        ...items[0],
        domain: message.domain,
      });
      return { ok: true, account, duplicate };
    }

    case 'OPEN_CAMERA_SCANNER': {
      const params = new URLSearchParams();
      if (message.domain) params.set('domain', normalizeHost(message.domain));
      if (message.tabId !== undefined) params.set('tabId', String(message.tabId));
      const url = chrome.runtime.getURL(
        `scanner.html${params.toString() ? `?${params.toString()}` : ''}`,
      );
      await chrome.windows.create({
        url,
        type: 'popup',
        width: 440,
        height: 620,
        focused: true,
      });
      return { ok: true };
    }

    case 'OPEN_WELCOME': {
      const url = chrome.runtime.getURL('welcome.html');
      await chrome.tabs.create({ url });
      return { ok: true };
    }

    case 'OPEN_SYNC': {
      const url = chrome.runtime.getURL('sync.html');
      await chrome.tabs.create({ url });
      return { ok: true };
    }

    case 'START_PAGE_REGION_SCAN': {
      await ensureContentScript(message.tabId);
      await notifyTab(message.tabId, {
        type: 'START_REGION_SELECT',
        domain: message.domain,
      });
      return { ok: true };
    }

    case 'SCAN_CAPTURED_REGION': {
      const tab = sender.tab;
      if (!tab?.windowId || !tab.id) {
        return { ok: false, error: 'No sender tab available' };
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const scan = await scanScreenshotForOtpAuth(dataUrl, { cropRect: message.rect });
      if (!scan.otpauthUri) {
        return {
          ok: false,
          error: scan.nonOtpQr
            ? 'Found a QR code, but it is not a 2FA (otpauth://) code.'
            : 'No QR code detected in the selected area. Try drawing a slightly wider box.',
        };
      }
      const items = parseAnyOtpAuthUri(scan.otpauthUri);
      const domain = message.domain || parseWebUrl(tab.url)?.host;
      if (items.length > 1) {
        const { imported } = await addAccountsBatch(items.map((item) => ({ ...item, domain })));
        await updateBadgeForTab(tab.id, tab.url);
        return {
          ok: true,
          account: imported[0] ?? (await getAccounts())[0],
          duplicate: imported.length === 0,
        };
      }
      const { account, duplicate } = await addAccount({
        ...items[0],
        domain,
      });
      await updateBadgeForTab(tab.id, tab.url);
      return { ok: true, account, duplicate };
    }

    case 'GET_SETTINGS': {
      const settings = await getSettings();
      return { ok: true, settings };
    }

    default:
      return { ok: false, error: 'Unknown message type' };
  }
}

chrome.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  return true;
});
