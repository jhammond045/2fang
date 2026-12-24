import {
  clearBackupHandle,
  getSavedBackupHandle,
  pickAndSyncAutoBackupFile,
  readTextFromHandle,
  supportsFileSystemBackup,
  trySilentAutoBackupSync,
  writeAccountsToHandle,
} from '../lib/backup.ts';
import { parseWebUrl, scoreAccountForPage } from '../lib/domain.ts';
import {
  exportBitwardenJson,
  exportOnePasswordCsv,
  parseAnyImportFile,
  type ImportedEntry,
} from '../lib/importers.ts';
import { sendToBackground, type ContentRequest } from '../lib/messages.ts';
import { formatCodeForDisplay, generateAccountCode, isValidBase32 } from '../lib/otp.ts';
import {
  accountDedupeKey,
  exportOtpAuthTxt,
  parseAnyOtpAuthUri,
  parseOtpAuthUri,
  serializeOtpAuthUri,
} from '../lib/otpauth.ts';
import { scanScreenshotForOtpAuth } from '../lib/qr.ts';
import {
  addAccount,
  addAccountsBatch,
  deleteAccount,
  deleteAccountsByIds,
  disableVaultPasscode,
  enableVaultPasscode,
  getAccounts,
  getExcludedFields,
  getSettings,
  getVaultStatus,
  importMultiFormatFile,
  incrementHotpCounter,
  lockVault,
  markAccountUsed,
  recordBackupCompleted,
  recordRecentCopy,
  recoverVault,
  removeExcludedField,
  removeFieldBinding,
  saveFieldBinding,
  setBindingAutoFill,
  unlockVault,
  updateAccount,
  updateSettings,
} from '../lib/storage.ts';
import { computeSafeFileSyncPlan, type SafeFileSyncPlan } from '../lib/sync.ts';
import type {
  Account,
  ExcludedField,
  FieldBinding,
  PageQrCandidate,
  Settings,
  VaultStatus,
} from '../lib/types.ts';

interface ActiveTabInfo {
  tabId?: number;
  host?: string;
  pathname?: string;
  url?: string;
}

type ViewName = 'lock' | 'main' | 'add' | 'detail' | 'settings';

let activeTab: ActiveTabInfo = {};
let accounts: Account[] = [];
let excludedFields: ExcludedField[] = [];
let vaultStatus: VaultStatus = {
  encrypted: false,
  locked: false,
  hasRecoveryKey: false,
  autoLockMinutes: 60,
};
let settings: Settings = {
  autoFillByDefault: true,
  showInlineBadge: true,
  hidePillWhenFilled: true,
  autoLearnOnPaste: true,
  agentMode: false,
  autoLockMinutes: 60,
  onboardingCompleted: false,
};
let searchQuery = '';
let tickTimer: number | null = null;
let currentDetailAccountId: string | null = null;
let activeView: ViewName = 'main';
let pendingFileSyncPlan: SafeFileSyncPlan | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const views: Record<ViewName, HTMLElement> = {
  lock: $('view-lock'),
  main: $('view-main'),
  add: $('view-add'),
  detail: $('view-detail'),
  settings: $('view-settings'),
};

const headerActions = $('header-actions');
const btnLockNow = $('btn-lock-now');
const bannerEl = $('banner');
const sitePill = $('site-pill');
const searchWrap = $('search-wrap');
const searchInput = $<HTMLInputElement>('search-input');
const accountListEl = $('account-list');
const emptyStateEl = $('empty-state');

function showView(view: ViewName, direction: 'forward' | 'back' | 'none' = 'forward'): void {
  activeView = view;
  for (const [name, el] of Object.entries(views) as Array<[ViewName, HTMLElement]>) {
    const isTarget = name === view;
    el.classList.toggle('hidden', !isTarget);
    el.classList.remove('view-enter-forward', 'view-enter-back');
    if (isTarget && direction !== 'none') {
      // Force reflow so spring animation replays cleanly
      void el.offsetWidth;
      el.classList.add(direction === 'forward' ? 'view-enter-forward' : 'view-enter-back');
    }
  }
  headerActions.classList.toggle('hidden', view === 'lock');
}

let bannerTimer: number | null = null;
function showBanner(
  message: string,
  options: {
    tone?: 'success' | 'info' | 'error';
    durationMs?: number;
    actionLabel?: string;
    onAction?: () => void;
  } = {},
): void {
  if (bannerTimer !== null) {
    window.clearTimeout(bannerTimer);
    bannerTimer = null;
  }
  bannerEl.className = `banner ${options.tone ?? 'success'}`;
  bannerEl.innerHTML = '';

  const text = document.createElement('span');
  text.textContent = message;
  bannerEl.appendChild(text);

  if (options.actionLabel && options.onAction) {
    const btn = document.createElement('button');
    btn.className = 'banner-action';
    btn.type = 'button';
    btn.textContent = options.actionLabel;
    btn.addEventListener('click', () => {
      options.onAction?.();
      bannerEl.classList.add('hidden');
    });
    bannerEl.appendChild(btn);
  }

  bannerEl.classList.remove('hidden');
  if (options.durationMs !== 0) {
    bannerTimer = window.setTimeout(() => {
      bannerEl.classList.add('hidden');
    }, options.durationMs ?? 4000);
  }
}

function hydrateVersionLabels(): void {
  try {
    const version = chrome.runtime.getManifest().version;
    $('footer-version').textContent = `v${version}`;
    $('about-version').textContent = `v${version}`;
  } catch {
    // Fallback static version already in HTML
  }
}

async function queryActiveTab(): Promise<ActiveTabInfo> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const parsed = parseWebUrl(tab?.url);
    return {
      tabId: tab?.id,
      url: tab?.url,
      host: parsed?.host,
      pathname: parsed?.pathname,
    };
  } catch {
    return {};
  }
}

async function ensureContentScriptOnActiveTab(): Promise<boolean> {
  if (!activeTab.tabId || !activeTab.host) return false;
  try {
    await chrome.tabs.sendMessage(activeTab.tabId, {
      type: 'GET_QR_CANDIDATES',
    } satisfies ContentRequest);
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeTab.tabId, allFrames: true },
        files: ['content.js'],
      });
      return true;
    } catch {
      return false;
    }
  }
}

async function refreshActiveTabBindings(): Promise<void> {
  if (!activeTab.tabId || !activeTab.host) return;
  chrome.tabs
    .sendMessage(activeTab.tabId, { type: 'REFRESH_PAGE_BINDINGS' } satisfies ContentRequest)
    .catch(() => {});
}

async function loadState(preserveView = false): Promise<void> {
  const [tab, loadedVault, loadedSettings, loadedExcluded] = await Promise.all([
    queryActiveTab(),
    getVaultStatus(),
    getSettings(),
    getExcludedFields(),
  ]);
  activeTab = tab;
  vaultStatus = loadedVault;
  settings = loadedSettings;
  excludedFields = loadedExcluded;

  if (activeTab.host) {
    sitePill.textContent = activeTab.host;
    sitePill.title = activeTab.host;
    sitePill.classList.remove('hidden');
  } else {
    sitePill.classList.add('hidden');
  }

  btnLockNow.classList.toggle('hidden', !vaultStatus.encrypted || vaultStatus.locked);

  if (vaultStatus.locked) {
    accounts = [];
    $('recovery-toggle-wrap').classList.toggle('hidden', !vaultStatus.hasRecoveryKey);
    $('form-unlock').classList.remove('hidden');
    $('form-recover').classList.add('hidden');
    showView('lock', 'none');
    $<HTMLInputElement>('unlock-passcode').focus();
    return;
  }

  accounts = await getAccounts();
  renderSettingsControls();
  renderVaultSettingsPanel();
  renderExcludedFieldsList();
  void renderAutoBackupPanel();
  await renderAccountList();

  if (!preserveView || activeView === 'lock') {
    showView('main', 'none');
  }
}

function renderSettingsControls(): void {
  $<HTMLInputElement>('set-autofill').checked = settings.autoFillByDefault;
  $<HTMLInputElement>('set-inline-badge').checked = settings.showInlineBadge;
  $<HTMLInputElement>('set-hide-filled').checked = settings.hidePillWhenFilled;
  $<HTMLInputElement>('set-learn-paste').checked = settings.autoLearnOnPaste;
  $<HTMLInputElement>('set-agent-mode').checked = Boolean(settings.agentMode);
  $<HTMLSelectElement>('set-autolock').value = String(settings.autoLockMinutes);
}

async function renderAutoBackupPanel(): Promise<void> {
  const nudge = $('backup-nudge-badge');
  const unsaved = settings.changesSinceBackup ?? 0;
  if (unsaved > 0 && accounts.length > 0) {
    nudge.textContent = `${unsaved} unsaved`;
    nudge.classList.remove('hidden');
  } else {
    nudge.classList.add('hidden');
  }

  const statusBadge = $('autobackup-status');
  const desc = $('autobackup-desc');
  const syncBtn = $('btn-sync-autobackup');
  const clearWrap = $('autobackup-clear-wrap');

  if (!supportsFileSystemBackup()) {
    statusBadge.textContent = 'Unavailable';
    return;
  }

  const handle = await getSavedBackupHandle();
  if (!handle) {
    statusBadge.textContent = 'Not set';
    statusBadge.classList.remove('active');
    desc.textContent =
      'Pick a file inside your Google Drive, iCloud, Dropbox, or local folder. 2fang keeps it synced automatically whenever your accounts change.';
    syncBtn.classList.add('hidden');
    clearWrap.classList.add('hidden');
    return;
  }

  statusBadge.textContent = handle.name;
  statusBadge.classList.add('active');
  const lastStr = settings.lastBackupAt
    ? `Last synced ${new Date(settings.lastBackupAt).toLocaleString()}`
    : 'Ready to sync';
  desc.textContent = `${handle.name} · ${lastStr}`;
  syncBtn.classList.remove('hidden');
  clearWrap.classList.remove('hidden');
}

async function resolveDisplayCode(
  account: Account,
): Promise<{ code: string; remaining: number; period: number }> {
  if (account.secret) {
    return generateAccountCode(account);
  }
  if (account.externalRef) {
    const resp = await sendToBackground<{
      ok: boolean;
      code?: string;
      remaining?: number;
      period?: number;
    }>({ type: 'GENERATE_CODE', accountId: account.id });
    if (resp?.ok && resp.code) {
      return {
        code: resp.code,
        remaining: resp.remaining ?? 30,
        period: resp.period ?? 30,
      };
    }
    return { code: 'LOCKED', remaining: 0, period: 0 };
  }
  return { code: '------', remaining: 0, period: 0 };
}

async function triggerSilentBackupIfConfigured(): Promise<void> {
  const res = await trySilentAutoBackupSync(accounts);
  if (res.synced) {
    const keys = accounts.filter((a) => a.secret).map((a) => accountDedupeKey(a));
    settings = await recordBackupCompleted(keys);
    await renderAutoBackupPanel();
  }
}

function renderVaultSettingsPanel(): void {
  const badge = $('vault-status-badge');
  badge.textContent = vaultStatus.encrypted ? 'Encrypted' : 'Off';
  badge.classList.toggle('active', vaultStatus.encrypted);

  const showingRecovery = !$('vault-recovery-display').classList.contains('hidden');
  if (showingRecovery) return;

  $('vault-setup-panel').classList.toggle('hidden', vaultStatus.encrypted);
  $('vault-active-panel').classList.toggle('hidden', !vaultStatus.encrypted);
  $('form-disable-vault').classList.add('hidden');
}

function renderExcludedFieldsList(): void {
  const list = $('excluded-list');
  list.innerHTML = '';

  if (excludedFields.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No ignored fields. Click the ignore icon on any floating 2fang pill to exclude a non-2FA input.';
    list.appendChild(empty);
    return;
  }

  for (const ex of excludedFields) {
    const row = document.createElement('div');
    row.className = 'binding-item';

    const info = document.createElement('div');
    info.className = 'binding-info';
    info.innerHTML = `
      <span class="binding-host" title="${escapeHtml(ex.host)}">${escapeHtml(ex.host)}</span>
      <span class="binding-sel" title="${escapeHtml(ex.selector)}">${escapeHtml(ex.selector)}</span>
    `;

    const controls = document.createElement('div');
    controls.className = 'binding-controls';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn';
    delBtn.title = 'Stop ignoring this field';
    delBtn.textContent = 'Restore';
    delBtn.addEventListener('click', async () => {
      await removeExcludedField(ex.id);
      excludedFields = await getExcludedFields();
      renderExcludedFieldsList();
      await refreshActiveTabBindings();
      showBanner(`Restored field on ${ex.host}`, { tone: 'info', durationMs: 2500 });
    });

    controls.appendChild(delBtn);
    row.append(info, controls);
    list.appendChild(row);
  }
}

interface RankedAccount {
  account: Account;
  score: number;
  bestBinding?: FieldBinding;
  code: string;
  remaining: number;
  period: number;
}

async function buildRankedAccounts(): Promise<RankedAccount[]> {
  const q = searchQuery.trim().toLowerCase();
  const filtered = q
    ? accounts.filter(
        (acc) =>
          acc.issuer.toLowerCase().includes(q) ||
          acc.label.toLowerCase().includes(q) ||
          acc.domains.some((d) => d.includes(q)),
      )
    : accounts;

  const ranked = await Promise.all(
    filtered.map(async (account) => {
      const { score, bestBinding } = activeTab.host
        ? scoreAccountForPage(account, activeTab.host, activeTab.pathname ?? '/')
        : { score: 0, bestBinding: undefined };
      const { code, remaining, period } = await resolveDisplayCode(account);
      return { account, score, bestBinding, code, remaining, period };
    }),
  );

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.account.lastUsedAt ?? b.account.createdAt) - (a.account.lastUsedAt ?? a.account.createdAt);
  });

  return ranked;
}

async function renderAccountList(): Promise<void> {
  if (accounts.length === 0) {
    searchWrap.classList.add('hidden');
    accountListEl.innerHTML = '';
    emptyStateEl.classList.remove('hidden');
    return;
  }

  emptyStateEl.classList.add('hidden');
  searchWrap.classList.toggle('hidden', accounts.length < 4 && !searchQuery);

  const ranked = await buildRankedAccounts();
  accountListEl.innerHTML = '';

  if (ranked.length === 0) {
    const noRes = document.createElement('div');
    noRes.className = 'muted';
    noRes.style.cssText = 'text-align:center;padding:24px 12px;';
    noRes.textContent = `No accounts matching "${searchQuery}"`;
    accountListEl.appendChild(noRes);
    return;
  }

  const matched = ranked.filter((r) => r.score > 0);
  const others = ranked.filter((r) => r.score === 0);
  let staggerIdx = 0;

  if (matched.length > 0 && activeTab.host) {
    const label = document.createElement('div');
    label.className = 'section-label site-section';
    label.innerHTML = `<span>This site · ${escapeHtml(activeTab.host)}</span>`;
    accountListEl.appendChild(label);
    for (const item of matched) {
      accountListEl.appendChild(createAccountCard(item, true, staggerIdx++));
    }
  }

  if (others.length > 0) {
    if (matched.length > 0) {
      const label = document.createElement('div');
      label.className = 'section-label';
      label.textContent = 'All accounts';
      accountListEl.appendChild(label);
    }
    for (const item of others) {
      accountListEl.appendChild(createAccountCard(item, false, staggerIdx++));
    }
  }
}

const RING_RADIUS = 10.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function createAccountCard(item: RankedAccount, isMatched: boolean, index: number): HTMLElement {
  const { account, bestBinding, code, remaining, period } = item;
  const card = document.createElement('div');
  card.className = `account-card ${isMatched ? 'matched' : ''}`;
  card.dataset.accountId = account.id;
  card.style.animationDelay = `${Math.min(index, 8) * 28}ms`;

  const top = document.createElement('div');
  top.className = 'account-top';

  const meta = document.createElement('div');
  meta.className = 'account-meta';

  const issuerRow = document.createElement('div');
  issuerRow.className = 'account-issuer-row';

  const issuerEl = document.createElement('span');
  issuerEl.className = 'account-issuer';
  issuerEl.textContent = account.issuer || account.label;
  issuerRow.appendChild(issuerEl);

  if (bestBinding) {
    const chip = document.createElement('span');
    chip.className = 'binding-chip';
    chip.textContent = bestBinding.autoFill ? 'Auto-fill' : 'Remembered';
    chip.title = `Remembered input on ${bestBinding.host}`;
    issuerRow.appendChild(chip);
  } else if (account.externalRef) {
    const chip = document.createElement('span');
    chip.className = 'binding-chip';
    chip.textContent = account.externalRef.provider === 'bitwarden' ? 'Bitwarden' : '1Password';
    chip.title = account.secret
      ? `Linked to ${account.externalRef.provider}`
      : `Live source-of-truth from ${account.externalRef.provider}`;
    issuerRow.appendChild(chip);
  }

  meta.appendChild(issuerRow);

  if (account.issuer && account.label && account.issuer !== account.label) {
    const labelEl = document.createElement('div');
    labelEl.className = 'account-label';
    labelEl.textContent = account.label;
    meta.appendChild(labelEl);
  } else if (account.domains.length > 0) {
    const domEl = document.createElement('div');
    domEl.className = 'account-label';
    domEl.textContent = account.domains[0];
    meta.appendChild(domEl);
  }

  const topActions = document.createElement('div');
  topActions.className = 'account-top-actions';

  if (activeTab.host) {
    const pickBtn = document.createElement('button');
    pickBtn.className = 'mini-btn';
    pickBtn.type = 'button';
    pickBtn.title = 'Click an input on the page to bind & fill';
    pickBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>`;
    pickBtn.addEventListener('click', () => void startFieldPickerForAccount(account));
    topActions.appendChild(pickBtn);
  }

  const editBtn = document.createElement('button');
  editBtn.className = 'mini-btn';
  editBtn.type = 'button';
  editBtn.title = 'Edit account & remembered fields';
  editBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>`;
  editBtn.addEventListener('click', () => openAccountDetail(account.id));
  topActions.appendChild(editBtn);

  top.append(meta, topActions);

  const bottom = document.createElement('div');
  bottom.className = 'account-bottom';

  const codeBtn = document.createElement('button');
  codeBtn.className = 'code-btn';
  codeBtn.type = 'button';
  codeBtn.title = 'Click to copy code';

  const codeVal = document.createElement('span');
  codeVal.className = 'code-value';
  codeVal.dataset.role = 'code';
  codeVal.textContent = formatCodeForDisplay(code);

  const copiedTag = document.createElement('span');
  copiedTag.className = 'code-copied';
  copiedTag.textContent = 'Copied ✓';

  codeBtn.append(codeVal, copiedTag);
  codeBtn.addEventListener('click', async () => {
    const fresh = await resolveDisplayCode(account);
    if (!/^\d{4,10}$/.test(fresh.code)) {
      showBanner('Unlock Bitwarden/1Password in Password Manager Sync first', { tone: 'info' });
      return;
    }
    await navigator.clipboard.writeText(fresh.code);
    await recordRecentCopy(account.id, fresh.code);
    await markAccountUsed(account.id);
    if (account.type === 'hotp' && account.secret) {
      await incrementHotpCounter(account.id);
      accounts = await getAccounts();
      await renderAccountList();
    }
    copiedTag.classList.remove('visible');
    void copiedTag.offsetWidth;
    copiedTag.classList.add('visible');
    window.setTimeout(() => copiedTag.classList.remove('visible'), 1300);
  });

  const right = document.createElement('div');
  right.className = 'code-right';

  if (account.type === 'totp' && period > 0) {
    const ring = document.createElement('div');
    ring.className = 'ring-wrap';
    const progress = remaining / period;
    const offset = RING_CIRCUMFERENCE * (1 - progress);
    const urgency = remaining <= 4 ? 'urgent' : remaining <= 7 ? 'warn' : '';

    ring.innerHTML = `
      <svg class="ring-svg" width="26" height="26" viewBox="0 0 26 26">
        <circle class="ring-bg" cx="13" cy="13" r="${RING_RADIUS}" fill="none" stroke-width="2.2" />
        <circle class="ring-fg ${urgency}" data-role="ring" cx="13" cy="13" r="${RING_RADIUS}" fill="none" stroke-width="2.2"
          stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          stroke-linecap="round" />
      </svg>
      <span class="ring-num" data-role="sec">${remaining}</span>
    `;
    right.appendChild(ring);
  } else if (account.type === 'hotp') {
    const nextBtn = document.createElement('button');
    nextBtn.className = 'mini-btn';
    nextBtn.type = 'button';
    nextBtn.textContent = 'Next';
    nextBtn.title = 'Generate next HOTP counter value';
    nextBtn.addEventListener('click', async () => {
      await incrementHotpCounter(account.id);
      accounts = await getAccounts();
      await renderAccountList();
    });
    right.appendChild(nextBtn);
  }

  if (activeTab.host) {
    const fillBtn = document.createElement('button');
    fillBtn.className = 'fill-btn';
    fillBtn.type = 'button';
    fillBtn.textContent = 'Fill';
    fillBtn.title = 'Fill into page & remember the input field';
    fillBtn.addEventListener('click', () => void fillAccountOnPage(account, bestBinding));
    right.appendChild(fillBtn);
  }

  bottom.append(codeBtn, right);
  card.append(top, bottom);
  return card;
}

function startTicker(): void {
  if (tickTimer !== null) window.clearInterval(tickTimer);
  tickTimer = window.setInterval(async () => {
    if (activeView !== 'main' || vaultStatus.locked) return;
    const cards = accountListEl.querySelectorAll<HTMLElement>('.account-card');
    for (const card of cards) {
      const id = card.dataset.accountId;
      const account = accounts.find((a) => a.id === id);
      if (!account || account.type !== 'totp' || !account.secret) continue;

      const { code, remaining, period } = await generateAccountCode(account);
      const codeEl = card.querySelector<HTMLElement>('[data-role="code"]');
      if (codeEl) codeEl.textContent = formatCodeForDisplay(code);

      const secEl = card.querySelector<HTMLElement>('[data-role="sec"]');
      if (secEl) secEl.textContent = String(remaining);

      const ringEl = card.querySelector<SVGCircleElement>('[data-role="ring"]');
      if (ringEl && period > 0) {
        const offset = RING_CIRCUMFERENCE * (1 - remaining / period);
        ringEl.setAttribute('stroke-dashoffset', offset.toFixed(2));
        ringEl.classList.toggle('warn', remaining <= 7 && remaining > 4);
        ringEl.classList.toggle('urgent', remaining <= 4);
      }
    }
  }, 500);
}

async function fillAccountOnPage(account: Account, binding?: FieldBinding): Promise<void> {
  if (!activeTab.tabId || !activeTab.host) {
    showBanner('Open a website tab to fill codes', { tone: 'info' });
    return;
  }

  const ready = await ensureContentScriptOnActiveTab();
  if (!ready) {
    showBanner('Cannot inject into this browser page', { tone: 'error' });
    return;
  }

  const { code } = await resolveDisplayCode(account);
  if (!/^\d{4,10}$/.test(code)) {
    showBanner('External vault locked — unlock in Password Manager Sync', { tone: 'error' });
    return;
  }
  const resp = (await chrome.tabs.sendMessage(activeTab.tabId, {
    type: 'FILL_ACCOUNT_CODE',
    accountId: account.id,
    issuer: account.issuer,
    label: account.label,
    code,
    binding,
    autoFillDefault: settings.autoFillByDefault,
  } satisfies ContentRequest)) as { ok: boolean; filled?: boolean; binding?: FieldBinding };

  if (resp?.ok && resp.filled) {
    if (resp.binding) {
      await saveFieldBinding(account.id, resp.binding);
    } else {
      await markAccountUsed(account.id, activeTab.host);
    }
    if (account.type === 'hotp') {
      await incrementHotpCounter(account.id);
    }
    window.close();
  } else {
    await startFieldPickerForAccount(account);
  }
}

async function startFieldPickerForAccount(account: Account): Promise<void> {
  if (!activeTab.tabId || !activeTab.host) {
    showBanner('Open a website tab to pick an input field', { tone: 'info' });
    return;
  }
  const ready = await ensureContentScriptOnActiveTab();
  if (!ready) {
    showBanner('Cannot pick fields on this page', { tone: 'error' });
    return;
  }
  const { code } = await resolveDisplayCode(account);
  if (!/^\d{4,10}$/.test(code)) {
    showBanner('External vault locked — unlock in Password Manager Sync', { tone: 'error' });
    return;
  }
  await chrome.tabs.sendMessage(activeTab.tabId, {
    type: 'START_FIELD_PICKER',
    accountId: account.id,
    issuer: account.issuer,
    label: account.label,
    code,
    autoFillDefault: settings.autoFillByDefault,
  } satisfies ContentRequest);
  window.close();
}

async function scanPageQr(): Promise<void> {
  if (!activeTab.tabId || !activeTab.host) {
    showBanner('Navigate to a webpage with a 2FA QR code first', { tone: 'info' });
    return;
  }

  showBanner('Scanning page for QR code...', { tone: 'info', durationMs: 0 });

  try {
    let candidates: PageQrCandidate[] = [];
    const ready = await ensureContentScriptOnActiveTab();
    if (ready) {
      try {
        const resp = (await chrome.tabs.sendMessage(activeTab.tabId, {
          type: 'GET_QR_CANDIDATES',
        } satisfies ContentRequest)) as { ok: boolean; candidates?: PageQrCandidate[] };
        if (resp?.ok && resp.candidates) candidates = resp.candidates;
      } catch {
        // Proceed with full screenshot scan
      }
    }

    const captureResp = await sendToBackground<{ ok: boolean; dataUrl?: string; error?: string }>({
      type: 'CAPTURE_VISIBLE_TAB',
      tabId: activeTab.tabId,
    });
    if (!captureResp?.ok || !captureResp.dataUrl) {
      throw new Error(captureResp?.error || 'Could not capture current tab');
    }

    const scan = await scanScreenshotForOtpAuth(captureResp.dataUrl, { candidates });

    if (scan.otpauthUri) {
      const items = parseAnyOtpAuthUri(scan.otpauthUri);
      if (items.length > 1) {
        const { imported, skippedDuplicates } = await addAccountsBatch(
          items.map((item) => ({ ...item, domain: activeTab.host })),
        );
        accounts = await getAccounts();
        await triggerSilentBackupIfConfigured();
        showView('main', 'back');
        await renderAccountList();
        await refreshActiveTabBindings();
        showBanner(
          `Imported ${imported.length} account${imported.length === 1 ? '' : 's'} from Google Authenticator${skippedDuplicates ? ` (${skippedDuplicates} skipped)` : ''}`,
          { tone: 'success' },
        );
        return;
      }

      const { account, duplicate } = await addAccount({
        ...items[0],
        domain: activeTab.host,
      });
      accounts = await getAccounts();
      await triggerSilentBackupIfConfigured();
      showView('main', 'back');
      await renderAccountList();
      await refreshActiveTabBindings();

      const name = account.issuer || account.label;
      showBanner(
        duplicate ? `${name} is already saved (linked to ${activeTab.host})` : `Added ${name} for ${activeTab.host}`,
        { tone: 'success' },
      );
      return;
    }

    showBanner(
      scan.nonOtpQr
        ? 'Found a non-2FA QR code. Drag around the 2FA QR?'
        : 'No QR found automatically. Drag to select it on page?',
      {
        tone: 'info',
        durationMs: 0,
        actionLabel: 'Select area',
        onAction: async () => {
          if (activeTab.tabId) {
            await sendToBackground({
              type: 'START_PAGE_REGION_SCAN',
              tabId: activeTab.tabId,
              domain: activeTab.host,
            });
            window.close();
          }
        },
      },
    );
  } catch (err) {
    showBanner(err instanceof Error ? err.message : 'Scan failed', { tone: 'error' });
  }
}

async function openCameraScanner(): Promise<void> {
  await sendToBackground({
    type: 'OPEN_CAMERA_SCANNER',
    domain: activeTab.host,
    tabId: activeTab.tabId,
  });
  window.close();
}

function openManualAdd(): void {
  $<HTMLFormElement>('form-add').reset();
  $<HTMLInputElement>('add-domain').value = activeTab.host ?? '';
  showView('add', 'forward');
  $<HTMLInputElement>('add-uri').focus();
}

function openAccountDetail(accountId: string): void {
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return;

  currentDetailAccountId = accountId;
  $('detail-title').textContent = account.issuer || account.label;
  $<HTMLInputElement>('detail-id').value = account.id;
  $<HTMLInputElement>('detail-issuer').value = account.issuer;
  $<HTMLInputElement>('detail-label').value = account.label;
  $<HTMLInputElement>('detail-domains').value = account.domains.join(', ');

  renderDetailBindings(account);
  showView('detail', 'forward');
}

function renderDetailBindings(account: Account): void {
  const container = $('detail-bindings');
  container.innerHTML = '';

  if (account.bindings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No input fields remembered yet. Click Fill or Pick field on a login page.';
    container.appendChild(empty);
    return;
  }

  for (const b of account.bindings) {
    const row = document.createElement('div');
    row.className = 'binding-item';

    const hostLabel = b.inputKind === 'segmented' ? `${b.host} (${b.segmentCount}-box)` : b.host;
    const info = document.createElement('div');
    info.className = 'binding-info';
    info.innerHTML = `
      <span class="binding-host" title="${escapeHtml(hostLabel)}">${escapeHtml(hostLabel)}</span>
      <span class="binding-sel" title="${escapeHtml(b.selector)}">${escapeHtml(b.selector)}</span>
    `;

    const controls = document.createElement('div');
    controls.className = 'binding-controls';

    const autoBtn = document.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = `auto-pill ${b.autoFill ? 'on' : ''}`;
    autoBtn.textContent = b.autoFill ? 'Auto' : 'Click';
    autoBtn.title = 'Toggle between automatic fill and click-to-fill';
    autoBtn.addEventListener('click', async () => {
      await setBindingAutoFill(account.id, b.id, !b.autoFill);
      accounts = await getAccounts();
      const updated = accounts.find((a) => a.id === account.id);
      if (updated) renderDetailBindings(updated);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn';
    delBtn.title = 'Forget this field';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', async () => {
      await removeFieldBinding(account.id, b.id);
      accounts = await getAccounts();
      const updated = accounts.find((a) => a.id === account.id);
      if (updated) renderDetailBindings(updated);
    });

    controls.append(autoBtn, delBtn);
    row.append(info, controls);
    container.appendChild(row);
  }
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleImportContent(text: string, fileName = ''): Promise<void> {
  const summary = await importMultiFormatFile(text, fileName);
  accounts = await getAccounts();
  await triggerSilentBackupIfConfigured();
  await renderAccountList();

  const parts: string[] = [];
  parts.push(`Imported ${summary.imported} account${summary.imported === 1 ? '' : 's'}`);
  if (summary.format && summary.format !== 'txt') {
    parts.push(`(${summary.format})`);
  }
  if (summary.skippedDuplicates > 0) {
    parts.push(`${summary.skippedDuplicates} duplicate${summary.skippedDuplicates === 1 ? '' : 's'} skipped`);
  }
  if (summary.errors.length > 0) {
    parts.push(`${summary.errors.length} invalid line${summary.errors.length === 1 ? '' : 's'}`);
  }

  showView('main', 'back');
  showBanner(parts.join(' · '), {
    tone: summary.imported > 0 ? 'success' : summary.errors.length > 0 ? 'error' : 'info',
  });
}

function triggerShake(el: HTMLElement): void {
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function bindEvents(): void {
  // Navigation
  $('btn-scan-page').addEventListener('click', () => void scanPageQr());
  $('empty-scan-page').addEventListener('click', () => void scanPageQr());

  $('btn-camera').addEventListener('click', () => void openCameraScanner());
  $('empty-camera').addEventListener('click', () => void openCameraScanner());

  $('btn-add-manual').addEventListener('click', openManualAdd);
  $('empty-manual').addEventListener('click', openManualAdd);
  $('btn-add-back').addEventListener('click', () => showView('main', 'back'));

  $('btn-settings').addEventListener('click', async () => {
    excludedFields = await getExcludedFields();
    vaultStatus = await getVaultStatus();
    settings = await getSettings();
    renderSettingsControls();
    renderVaultSettingsPanel();
    renderExcludedFieldsList();
    await renderAutoBackupPanel();
    showView('settings', 'forward');
  });
  $('btn-settings-back').addEventListener('click', () => showView('main', 'back'));
  $('empty-import').addEventListener('click', () => {
    showView('settings', 'forward');
    $<HTMLInputElement>('import-file-input').click();
  });

  $('btn-detail-back').addEventListener('click', async () => {
    showView('main', 'back');
    await renderAccountList();
  });

  // Lock & Unlock
  const performLock = async () => {
    await lockVault();
    await loadState();
    await refreshActiveTabBindings();
    showBanner('Vault locked', { tone: 'info', durationMs: 2200 });
  };
  btnLockNow.addEventListener('click', () => void performLock());
  $('btn-settings-lock').addEventListener('click', () => void performLock());

  $<HTMLFormElement>('form-unlock').addEventListener('submit', async (e) => {
    e.preventDefault();
    const passInput = $<HTMLInputElement>('unlock-passcode');
    try {
      await unlockVault(passInput.value);
      passInput.value = '';
      await loadState();
      await refreshActiveTabBindings();
      showBanner('Vault unlocked', { tone: 'success', durationMs: 2000 });
    } catch {
      triggerShake(passInput);
      showBanner('Incorrect passcode', { tone: 'error', durationMs: 2600 });
      passInput.select();
    }
  });

  $('btn-show-recovery').addEventListener('click', () => {
    $('form-unlock').classList.add('hidden');
    $('recovery-toggle-wrap').classList.add('hidden');
    $('form-recover').classList.remove('hidden');
    $<HTMLInputElement>('recover-key').focus();
  });

  $('btn-cancel-recover').addEventListener('click', () => {
    $('form-recover').classList.add('hidden');
    $('form-unlock').classList.remove('hidden');
    $('recovery-toggle-wrap').classList.toggle('hidden', !vaultStatus.hasRecoveryKey);
  });

  $<HTMLFormElement>('form-recover').addEventListener('submit', async (e) => {
    e.preventDefault();
    const keyInput = $<HTMLInputElement>('recover-key');
    const newPass = $<HTMLInputElement>('recover-new-passcode');
    try {
      await recoverVault(keyInput.value, newPass.value);
      keyInput.value = '';
      newPass.value = '';
      await loadState();
      await refreshActiveTabBindings();
      showBanner('Vault recovered and passcode updated!', { tone: 'success' });
    } catch (err) {
      triggerShake(keyInput);
      showBanner(err instanceof Error ? err.message : 'Recovery failed', { tone: 'error' });
    }
  });

  // Enable / Disable Vault Encryption
  $<HTMLFormElement>('form-enable-vault').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p1 = $<HTMLInputElement>('vault-new-pass').value;
    const p2 = $<HTMLInputElement>('vault-confirm-pass').value;
    const genRec = $<HTMLInputElement>('vault-gen-recovery').checked;

    if (p1.length < 4) {
      showBanner('Passcode must be at least 4 characters', { tone: 'error' });
      return;
    }
    if (p1 !== p2) {
      showBanner('Passcodes do not match', { tone: 'error' });
      return;
    }

    try {
      showBanner('Encrypting vault...', { tone: 'info', durationMs: 0 });
      const { recoveryKey } = await enableVaultPasscode(p1, genRec);
      $<HTMLInputElement>('vault-new-pass').value = '';
      $<HTMLInputElement>('vault-confirm-pass').value = '';
      vaultStatus = await getVaultStatus();
      btnLockNow.classList.remove('hidden');

      if (recoveryKey) {
        $('vault-setup-panel').classList.add('hidden');
        $('vault-active-panel').classList.add('hidden');
        $('vault-recovery-code').textContent = recoveryKey;
        $('vault-recovery-display').classList.remove('hidden');
        $('vault-status-badge').textContent = 'Encrypted';
        $('vault-status-badge').classList.add('active');
        showBanner('Vault encrypted! Save your Recovery Key below.', { tone: 'success' });
      } else {
        renderVaultSettingsPanel();
        showBanner('Vault encrypted with AES-256-GCM', { tone: 'success' });
      }
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Encryption failed', { tone: 'error' });
    }
  });

  $('btn-copy-recovery').addEventListener('click', async () => {
    const code = $('vault-recovery-code').textContent ?? '';
    await navigator.clipboard.writeText(code);
    showBanner('Copied Recovery Key to clipboard', { tone: 'success', durationMs: 2500 });
  });

  $('btn-dismiss-recovery').addEventListener('click', () => {
    $('vault-recovery-code').textContent = '';
    $('vault-recovery-display').classList.add('hidden');
    renderVaultSettingsPanel();
  });

  $('btn-toggle-disable-vault').addEventListener('click', () => {
    $('form-disable-vault').classList.toggle('hidden');
    $<HTMLInputElement>('vault-disable-pass').focus();
  });

  $<HTMLFormElement>('form-disable-vault').addEventListener('submit', async (e) => {
    e.preventDefault();
    const passEl = $<HTMLInputElement>('vault-disable-pass');
    try {
      await disableVaultPasscode(passEl.value);
      passEl.value = '';
      vaultStatus = await getVaultStatus();
      btnLockNow.classList.add('hidden');
      renderVaultSettingsPanel();
      showBanner('Passcode removed — vault returned to instant mode', { tone: 'info' });
    } catch {
      triggerShake(passEl);
      showBanner('Incorrect passcode', { tone: 'error' });
    }
  });

  $<HTMLSelectElement>('set-autolock').addEventListener('change', async (e) => {
    const mins = Number.parseInt((e.target as HTMLSelectElement).value, 10);
    settings = await updateSettings({ autoLockMinutes: Number.isFinite(mins) ? mins : 60 });
  });

  // Search filter
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    void renderAccountList();
  });

  // Auto-populate fields when pasting an otpauth:// URI
  $<HTMLInputElement>('add-uri').addEventListener('input', (e) => {
    const val = (e.target as HTMLInputElement).value.trim();
    if (!val.toLowerCase().startsWith('otpauth://')) return;
    try {
      const parsed = parseOtpAuthUri(val);
      $<HTMLInputElement>('add-issuer').value = parsed.issuer;
      $<HTMLInputElement>('add-label').value = parsed.label;
      $<HTMLInputElement>('add-secret').value = parsed.secret;
      $<HTMLSelectElement>('add-type').value = parsed.type;
      $<HTMLSelectElement>('add-digits').value = String(parsed.digits);
      $<HTMLInputElement>('add-period').value = String(parsed.period);
    } catch {
      // Wait until paste finishes
    }
  });

  // Submit manual/URI form
  $<HTMLFormElement>('form-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawUri = $<HTMLInputElement>('add-uri').value.trim();
    const domain = $<HTMLInputElement>('add-domain').value.trim();

    try {
      if (rawUri) {
        const items = parseAnyOtpAuthUri(rawUri);
        if (items.length > 1) {
          const { imported, skippedDuplicates } = await addAccountsBatch(
            items.map((item) => ({ ...item, domain: domain || undefined })),
          );
          accounts = await getAccounts();
          await triggerSilentBackupIfConfigured();
          showView('main', 'back');
          await renderAccountList();
          await refreshActiveTabBindings();
          showBanner(
            `Imported ${imported.length} accounts from Google Authenticator${skippedDuplicates ? ` (${skippedDuplicates} skipped)` : ''}`,
            { tone: 'success' },
          );
          return;
        }
        const parsed = items[0];
        const result = await addAccount({
          ...parsed,
          issuer: $<HTMLInputElement>('add-issuer').value.trim() || parsed.issuer,
          label: $<HTMLInputElement>('add-label').value.trim() || parsed.label,
          domain: domain || undefined,
        });
        accounts = await getAccounts();
        await triggerSilentBackupIfConfigured();
        showView('main', 'back');
        await renderAccountList();
        await refreshActiveTabBindings();
        showBanner(
          result.duplicate
            ? 'Account already exists in 2fang'
            : `Added ${result.account.issuer || result.account.label}`,
          { tone: 'success' },
        );
        return;
      }

      const secret = $<HTMLInputElement>('add-secret').value.trim();
      if (!isValidBase32(secret)) {
        showBanner('Please enter a valid Base32 secret key', { tone: 'error' });
        return;
      }
      const issuer = $<HTMLInputElement>('add-issuer').value.trim();
      const label = $<HTMLInputElement>('add-label').value.trim();
      const result = await addAccount({
        type: $<HTMLSelectElement>('add-type').value as 'totp' | 'hotp',
        issuer,
        label: label || issuer || 'Account',
        secret,
        digits: Number.parseInt($<HTMLSelectElement>('add-digits').value, 10) || 6,
        period: Number.parseInt($<HTMLInputElement>('add-period').value, 10) || 30,
        domain: domain || undefined,
      });

      accounts = await getAccounts();
      await triggerSilentBackupIfConfigured();
      showView('main', 'back');
      await renderAccountList();
      await refreshActiveTabBindings();
      showBanner(
        result.duplicate
          ? 'Account already exists in 2fang'
          : `Added ${result.account.issuer || result.account.label}`,
        { tone: 'success' },
      );
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Could not add account', { tone: 'error' });
    }
  });

  // Submit detail edit form
  $<HTMLFormElement>('form-detail').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $<HTMLInputElement>('detail-id').value;
    const issuer = $<HTMLInputElement>('detail-issuer').value;
    const label = $<HTMLInputElement>('detail-label').value;
    const domains = $<HTMLInputElement>('detail-domains')
      .value.split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    await updateAccount(id, { issuer, label, domains });
    accounts = await getAccounts();
    showView('main', 'back');
    await renderAccountList();
    await refreshActiveTabBindings();
    showBanner('Saved account changes', { tone: 'success', durationMs: 2500 });
  });

  $('btn-detail-pick').addEventListener('click', async () => {
    if (!currentDetailAccountId) return;
    const acc = accounts.find((a) => a.id === currentDetailAccountId);
    if (acc) await startFieldPickerForAccount(acc);
  });

  $('btn-detail-copy-uri').addEventListener('click', async () => {
    if (!currentDetailAccountId) return;
    const acc = accounts.find((a) => a.id === currentDetailAccountId);
    if (!acc) return;
    await navigator.clipboard.writeText(serializeOtpAuthUri(acc));
    showBanner('Copied otpauth:// URI to clipboard', { tone: 'success', durationMs: 2500 });
  });

  $('btn-detail-delete').addEventListener('click', async () => {
    if (!currentDetailAccountId) return;
    const acc = accounts.find((a) => a.id === currentDetailAccountId);
    if (!acc) return;
    const name = acc.issuer ? `${acc.issuer} (${acc.label})` : acc.label;
    if (!window.confirm(`Delete 2FA account "${name}"? Make sure you have a backup.`)) {
      return;
    }
    await deleteAccount(acc.id);
    accounts = await getAccounts();
    showView('main', 'back');
    await renderAccountList();
    await refreshActiveTabBindings();
    showBanner(`Deleted ${name}`, { tone: 'info', durationMs: 2500 });
  });

  // Import / Export
  const fileInput = $<HTMLInputElement>('import-file-input');
  $('btn-import-file').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    const name = file.name;
    fileInput.value = '';
    try {
      await handleImportContent(text, name);
    } catch (err) {
      showBanner(err instanceof Error ? err.message : 'Import failed', { tone: 'error' });
    }
  });

  $('btn-export-file').addEventListener('click', async () => {
    const exportable = accounts.filter((a) => Boolean(a.secret));
    if (exportable.length === 0) {
      showBanner('No local accounts to export yet', { tone: 'info' });
      return;
    }
    const content = exportOtpAuthTxt(exportable);
    const date = new Date().toISOString().slice(0, 10);
    downloadTextFile(`2fang-otpauth-${date}.txt`, content);
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    await renderAutoBackupPanel();
    showBanner(`Exported ${exportable.length} otpauth:// address${exportable.length === 1 ? '' : 'es'}`, {
      tone: 'success',
    });
  });

  $('btn-export-bitwarden').addEventListener('click', async () => {
    const exportable = accounts.filter((a) => Boolean(a.secret));
    if (exportable.length === 0) {
      showBanner('No local accounts to export yet', { tone: 'info' });
      return;
    }
    const date = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `2fang-bitwarden-${date}.json`,
      exportBitwardenJson(exportable),
      'application/json;charset=utf-8',
    );
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    await renderAutoBackupPanel();
    showBanner(`Exported ${exportable.length} accounts as Bitwarden JSON`, { tone: 'success' });
  });

  $('btn-export-1password').addEventListener('click', async () => {
    const exportable = accounts.filter((a) => Boolean(a.secret));
    if (exportable.length === 0) {
      showBanner('No local accounts to export yet', { tone: 'info' });
      return;
    }
    const date = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `2fang-1password-${date}.csv`,
      exportOnePasswordCsv(exportable),
      'text/csv;charset=utf-8',
    );
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    await renderAutoBackupPanel();
    showBanner(`Exported ${exportable.length} accounts as 1Password CSV`, { tone: 'success' });
  });

  // Safe Two-Way File Sync (Google Drive / iCloud / Local Folder)
  $('btn-pick-autobackup').addEventListener('click', async () => {
    try {
      const exportable = accounts.filter((a) => Boolean(a.secret));
      const { fileName, writtenCount } = await pickAndSyncAutoBackupFile(exportable);
      settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
      $('sync-confirm-box').classList.add('hidden');
      pendingFileSyncPlan = null;
      await renderAutoBackupPanel();
      showBanner(`Sync file set to ${fileName} (${writtenCount} accounts written)`, {
        tone: 'success',
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showBanner(err instanceof Error ? err.message : 'Could not set sync file', {
        tone: 'error',
      });
    }
  });

  $('btn-sync-autobackup').addEventListener('click', async () => {
    const handle = await getSavedBackupHandle();
    if (!handle) return;
    const readRes = await readTextFromHandle(handle, true);
    if ('error' in readRes) {
      // File disappeared or unreadable — NEVER delete local accounts!
      showBanner(`${readRes.error}. Local accounts were kept safe.`, { tone: 'error' });
      return;
    }

    let fileEntries: ImportedEntry[] = [];
    try {
      fileEntries = parseAnyImportFile(readRes.text, handle.name).entries;
    } catch {
      fileEntries = [];
    }

    const plan = computeSafeFileSyncPlan(
      accounts,
      fileEntries,
      settings.lastSyncedFileKeys ?? [],
    );

    if (plan.status === 'file_empty_or_truncated' || plan.status === 'confirm_deletions') {
      pendingFileSyncPlan = plan;
      $('sync-confirm-title').textContent = plan.summary;
      const names = plan.missingFromFile
        .slice(0, 6)
        .map((a) => `• ${a.issuer ? `${a.issuer} (${a.label})` : a.label}`)
        .join('\n');
      const more =
        plan.missingFromFile.length > 6 ? `\n…and ${plan.missingFromFile.length - 6} more` : '';
      $('sync-confirm-items').textContent = `${names}${more}`;
      $('sync-confirm-items').style.whiteSpace = 'pre-line';
      $('sync-confirm-box').classList.remove('hidden');
      $('btn-sync-confirm-delete').classList.toggle(
        'hidden',
        plan.status === 'file_empty_or_truncated',
      );
      showBanner('Confirmation required before applying file deletions', { tone: 'info' });
      return;
    }

    // Safe additive merge + write back!
    if (plan.toAdd.length > 0) {
      await addAccountsBatch(plan.toAdd);
      accounts = await getAccounts();
      await renderAccountList();
    }
    const exportable = accounts.filter((a) => Boolean(a.secret));
    await writeAccountsToHandle(handle, exportable, true);
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    $('sync-confirm-box').classList.add('hidden');
    await renderAutoBackupPanel();
    showBanner(
      plan.toAdd.length > 0
        ? `Synced ${handle.name}: imported ${plan.toAdd.length} new account${plan.toAdd.length === 1 ? '' : 's'}`
        : `Synced ${exportable.length} accounts with ${handle.name}`,
      { tone: 'success' },
    );
  });

  $('btn-sync-keep-local').addEventListener('click', async () => {
    const handle = await getSavedBackupHandle();
    if (!handle) return;
    if (pendingFileSyncPlan && pendingFileSyncPlan.toAdd.length > 0) {
      await addAccountsBatch(pendingFileSyncPlan.toAdd);
      accounts = await getAccounts();
      await renderAccountList();
    }
    const exportable = accounts.filter((a) => Boolean(a.secret));
    await writeAccountsToHandle(handle, exportable, true);
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    pendingFileSyncPlan = null;
    $('sync-confirm-box').classList.add('hidden');
    await renderAutoBackupPanel();
    showBanner(`Kept all local accounts and rewrote ${handle.name}`, { tone: 'success' });
  });

  $('btn-sync-confirm-delete').addEventListener('click', async () => {
    const handle = await getSavedBackupHandle();
    if (!handle || !pendingFileSyncPlan) return;
    const idsToDelete = pendingFileSyncPlan.missingFromFile.map((a) => a.id);
    if (pendingFileSyncPlan.toAdd.length > 0) {
      await addAccountsBatch(pendingFileSyncPlan.toAdd);
    }
    const deleted = await deleteAccountsByIds(idsToDelete);
    accounts = await getAccounts();
    await renderAccountList();
    const exportable = accounts.filter((a) => Boolean(a.secret));
    await writeAccountsToHandle(handle, exportable, true);
    settings = await recordBackupCompleted(exportable.map((a) => accountDedupeKey(a)));
    pendingFileSyncPlan = null;
    $('sync-confirm-box').classList.add('hidden');
    await renderAutoBackupPanel();
    showBanner(`Deleted ${deleted} removed account${deleted === 1 ? '' : 's'} and synced ${handle.name}`, {
      tone: 'info',
    });
  });

  $('btn-clear-autobackup').addEventListener('click', async () => {
    await clearBackupHandle();
    pendingFileSyncPlan = null;
    $('sync-confirm-box').classList.add('hidden');
    await renderAutoBackupPanel();
    showBanner('Disconnected sync file', { tone: 'info', durationMs: 2500 });
  });

  $('btn-open-pm-sync').addEventListener('click', async () => {
    await sendToBackground({ type: 'OPEN_SYNC' });
    window.close();
  });

  $('btn-copy-all-uris').addEventListener('click', async () => {
    if (accounts.length === 0) {
      showBanner('No accounts to copy yet', { tone: 'info' });
      return;
    }
    await navigator.clipboard.writeText(exportOtpAuthTxt(accounts));
    showBanner(`Copied ${accounts.length} otpauth:// lines`, { tone: 'success' });
  });

  $('btn-toggle-paste-import').addEventListener('click', () => {
    $('paste-import-box').classList.toggle('hidden');
  });

  $('btn-run-paste-import').addEventListener('click', async () => {
    const textarea = $<HTMLTextAreaElement>('paste-import-text');
    const text = textarea.value.trim();
    if (!text) return;
    textarea.value = '';
    $('paste-import-box').classList.add('hidden');
    await handleImportContent(text);
  });

  // Settings toggles
  $<HTMLInputElement>('set-autofill').addEventListener('change', async (e) => {
    settings = await updateSettings({
      autoFillByDefault: (e.target as HTMLInputElement).checked,
    });
  });

  $<HTMLInputElement>('set-inline-badge').addEventListener('change', async (e) => {
    settings = await updateSettings({
      showInlineBadge: (e.target as HTMLInputElement).checked,
    });
  });

  $<HTMLInputElement>('set-hide-filled').addEventListener('change', async (e) => {
    settings = await updateSettings({
      hidePillWhenFilled: (e.target as HTMLInputElement).checked,
    });
    await refreshActiveTabBindings();
  });

  $<HTMLInputElement>('set-learn-paste').addEventListener('change', async (e) => {
    settings = await updateSettings({
      autoLearnOnPaste: (e.target as HTMLInputElement).checked,
    });
  });

  $<HTMLInputElement>('set-agent-mode').addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    settings = await updateSettings({ agentMode: enabled });
    await refreshActiveTabBindings();
    showBanner(
      enabled
        ? 'Browser Agent Mode enabled (Playwright / DevTools MCP)'
        : 'Browser Agent Mode disabled',
      { tone: 'info', durationMs: 2600 },
    );
  });

  // Replay setup walkthrough
  $('btn-replay-walkthrough').addEventListener('click', async () => {
    await sendToBackground({ type: 'OPEN_WELCOME' });
    window.close();
  });
}

hydrateVersionLabels();
bindEvents();
void loadState().then(() => startTicker());
