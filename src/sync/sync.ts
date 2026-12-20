import {
  attachTotpToBitwardenItem,
  createBitwardenLoginWithTotp,
  listExternalLogins,
  pingBridge,
  requestNativeMessagingPermission,
  setBitwardenSession,
  syncBitwardenVault,
  unlockBitwardenCli,
} from '../lib/bridge.ts';
import {
  correlateAccountsToExternalLogins,
  type AccountCorrelation,
  type ExternalLoginItem,
} from '../lib/correlate.ts';
import { normalizeHost } from '../lib/domain.ts';
import { isValidBase32, normalizeBase32 } from '../lib/otp.ts';
import { parseAnyOtpAuthUri, serializeOtpAuthUri } from '../lib/otpauth.ts';
import {
  addAccountsBatch,
  getAccounts,
  linkAccountToExternalRef,
  updateSettings,
  type AddAccountInput,
} from '../lib/storage.ts';
import type { Account, ExternalProvider } from '../lib/types.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const bannerEl = $('sync-banner');
const bridgeBadge = $('bridge-badge');
const providerSelect = $<HTMLSelectElement>('provider-select');
const bwUnlockPanel = $('bw-unlock-panel');
const btnBwSync = $('btn-bw-sync');
const workspaceEl = $('workspace');

let activeProvider: ExternalProvider = 'bitwarden';
let localAccounts: Account[] = [];
let externalLogins: ExternalLoginItem[] = [];
let correlations: AccountCorrelation[] = [];

const extId = chrome.runtime?.id || '<extension-id>';
$('ext-id-code').textContent = extId;
$('install-cmd-code').textContent = `./bridge/install-macos.sh ${extId}`;

function showBanner(msg: string, tone: 'success' | 'info' | 'error' = 'success'): void {
  bannerEl.className = `banner ${tone}`;
  bannerEl.textContent = msg;
  bannerEl.classList.remove('hidden');
}

function setBadge(text: string, state: 'ok' | 'warn' | 'err' | '' = ''): void {
  bridgeBadge.className = `pill ${state}`;
  bridgeBadge.textContent = text;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

async function connectAndInspect(): Promise<void> {
  activeProvider = providerSelect.value as ExternalProvider;
  await updateSettings({ externalProvider: activeProvider });

  const granted = await requestNativeMessagingPermission();
  if (!granted) {
    setBadge('Permission denied', 'err');
    showBanner('Chrome Native Messaging permission is required to talk to 2fang-bridge.', 'error');
    return;
  }

  setBadge('Connecting...', 'warn');
  try {
    const ping = await pingBridge();
    if (!ping.ok || !ping.providers) {
      throw new Error(ping.error || '2fang-bridge returned an error');
    }

    const prov =
      activeProvider === 'bitwarden' ? ping.providers.bitwarden : ping.providers.onepassword;

    if (!prov.installed) {
      setBadge(`${activeProvider} CLI missing`, 'err');
      showBanner(
        activeProvider === 'bitwarden'
          ? '2fang-bridge connected, but Bitwarden CLI (bw) is not installed. Run: brew install bitwarden-cli && bw login'
          : '2fang-bridge connected, but 1Password CLI (op) is not installed. Run: brew install --cask 1password-cli',
        'error',
      );
      bwUnlockPanel.classList.add('hidden');
      workspaceEl.classList.add('hidden');
      return;
    }

    if (activeProvider === 'bitwarden' && prov.status === 'unauthenticated') {
      setBadge('bw not logged in', 'warn');
      showBanner('Run "bw login" in your terminal first, then click Connect again.', 'info');
      bwUnlockPanel.classList.add('hidden');
      workspaceEl.classList.add('hidden');
      return;
    }

    if (activeProvider === 'bitwarden' && prov.status !== 'unlocked') {
      setBadge('Bitwarden locked', 'warn');
      bwUnlockPanel.classList.remove('hidden');
      btnBwSync.classList.add('hidden');
      workspaceEl.classList.add('hidden');
      showBanner(
        `Bridge v${ping.version} connected! Unlock Bitwarden (${prov.userEmail || 'CLI'}) below.`,
        'info',
      );
      return;
    }

    setBadge(`Connected · ${prov.userEmail || activeProvider}`, 'ok');
    bwUnlockPanel.classList.add('hidden');
    btnBwSync.classList.toggle('hidden', activeProvider !== 'bitwarden');
    await loadSyncWorkspace();
  } catch (err) {
    setBadge('Bridge not installed', 'err');
    bwUnlockPanel.classList.add('hidden');
    workspaceEl.classList.add('hidden');
    showBanner(
      err instanceof Error
        ? `${err.message}. Run the macOS/Windows install script above first.`
        : 'Could not connect to 2fang-bridge.',
      'error',
    );
  }
}

async function loadSyncWorkspace(): Promise<void> {
  showBanner(`Loading logins from ${activeProvider}...`, 'info');
  try {
    [localAccounts, externalLogins] = await Promise.all([
      getAccounts(),
      listExternalLogins(activeProvider),
    ]);

    correlations = correlateAccountsToExternalLogins(
      localAccounts.filter((a) => Boolean(a.secret)),
      externalLogins,
    );

    workspaceEl.classList.remove('hidden');
    // Push/Merge is currently implemented for Bitwarden; default 1Password to Pull tab
    $('tab-push').classList.toggle('hidden', activeProvider !== 'bitwarden');
    if (activeProvider === 'onepassword') {
      switchTab('pull');
    }

    renderPushList();
    renderPullList();
    showBanner(
      `Loaded ${externalLogins.length} login${externalLogins.length === 1 ? '' : 's'} from ${activeProvider} and ${localAccounts.length} local 2fang account${localAccounts.length === 1 ? '' : 's'}.`,
      'success',
    );
  } catch (err) {
    showBanner(err instanceof Error ? err.message : 'Failed to load vault items', 'error');
  }
}

function renderPushList(): void {
  const list = $('push-list');
  list.innerHTML = '';

  if (correlations.length === 0) {
    list.innerHTML =
      '<p class="muted">No local 2fang accounts with secrets to merge. Try the "Pull from Vault → 2fang" tab!</p>';
    $('push-summary').textContent = '';
    ($('btn-confirm-push') as HTMLButtonElement).disabled = true;
    return;
  }

  for (const corr of correlations) {
    const acc = corr.account;
    const row = document.createElement('div');
    row.className = 'map-row';
    row.dataset.accountId = acc.id;

    const info = document.createElement('div');
    info.className = 'row-info';
    info.innerHTML = `
      <div class="row-title">${escapeHtml(acc.issuer || acc.label)}</div>
      <div class="row-sub">${escapeHtml(acc.label)}${acc.domains.length ? ` · ${escapeHtml(acc.domains.join(', '))}` : ''}</div>
    `;

    const selectWrap = document.createElement('div');
    selectWrap.className = 'map-select-wrap';

    const select = document.createElement('select');
    select.dataset.role = 'target-select';

    const skipOpt = document.createElement('option');
    skipOpt.value = 'skip';
    skipOpt.textContent = corr.alreadySynced
      ? '✓ Already in Bitwarden (Skip)'
      : '— Skip (do not push)';
    select.appendChild(skipOpt);

    const createOpt = document.createElement('option');
    createOpt.value = 'create_new';
    createOpt.textContent = `+ Create new Bitwarden login ("${acc.issuer || acc.label}")`;
    select.appendChild(createOpt);

    if (corr.candidates.length > 0) {
      const topGroup = document.createElement('optgroup');
      topGroup.label = 'Suggested Matches (ranked by site, username & most recent)';
      for (const cand of corr.candidates) {
        const opt = document.createElement('option');
        opt.value = cand.item.id;
        const date = formatShortDate(cand.item.revisionDate);
        const flag = cand.hasDifferentTotp ? ' [⚠ has OTP]' : '';
        opt.textContent = `${cand.item.name} (${cand.item.username || 'no user'})${date ? ` · ${date}` : ''}${flag}`;
        topGroup.appendChild(opt);
      }
      select.appendChild(topGroup);
    }

    const candIds = new Set(corr.candidates.map((c) => c.item.id));
    const others = externalLogins.filter((it) => !candIds.has(it.id));
    if (others.length > 0) {
      const allGroup = document.createElement('optgroup');
      allGroup.label = 'All Other Bitwarden Logins';
      for (const it of others) {
        const opt = document.createElement('option');
        opt.value = it.id;
        opt.textContent = `${it.name} (${it.username || 'no user'})${it.hasTotp ? ' [⚠ has OTP]' : ''}`;
        allGroup.appendChild(opt);
      }
      select.appendChild(allGroup);
    }

    select.value = corr.recommendedItemId;
    selectWrap.appendChild(select);

    const warnLabel = document.createElement('label');
    warnLabel.className = 'overwrite-warn hidden';
    warnLabel.innerHTML = `<input type="checkbox" data-role="overwrite-ok" /><span>Target login already has an OTP — check to overwrite</span>`;
    selectWrap.appendChild(warnLabel);

    const badge = document.createElement('span');
    badge.className = 'pill';
    badge.dataset.role = 'row-status';

    const updateRowState = () => {
      const val = select.value;
      const chosenLogin = externalLogins.find((l) => l.id === val);
      const cand = corr.candidates.find((c) => c.item.id === val);
      const needsOverwriteConfirm = Boolean(
        chosenLogin && chosenLogin.hasTotp && !(cand && cand.sameSecretAlready),
      );
      warnLabel.classList.toggle('hidden', !needsOverwriteConfirm);

      if (val === 'skip') {
        badge.className = corr.alreadySynced ? 'pill ok' : 'pill';
        badge.textContent = corr.alreadySynced ? 'Synced ✓' : 'Skip';
      } else if (val === 'create_new') {
        badge.className = 'pill warn';
        badge.textContent = 'New Login';
      } else if (needsOverwriteConfirm) {
        badge.className = 'pill warn';
        badge.textContent = 'Overwrite?';
      } else {
        badge.className = 'pill ok';
        badge.textContent = cand?.reason || 'Attach OTP';
      }
      updatePushSummary();
    };

    select.addEventListener('change', updateRowState);
    warnLabel.querySelector('input')?.addEventListener('change', updatePushSummary);
    updateRowState();

    row.append(info, selectWrap, badge);
    list.appendChild(row);
  }

  updatePushSummary();
}

function updatePushSummary(): void {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('#push-list .map-row'));
  let attachCount = 0;
  let createCount = 0;
  let blockedOverwrites = 0;

  for (const row of rows) {
    const sel = row.querySelector<HTMLSelectElement>('[data-role="target-select"]');
    const warn = row.querySelector<HTMLElement>('.overwrite-warn');
    const overwriteChecked =
      row.querySelector<HTMLInputElement>('[data-role="overwrite-ok"]')?.checked ?? false;
    if (!sel) continue;

    if (sel.value === 'create_new') {
      createCount++;
    } else if (sel.value !== 'skip') {
      if (warn && !warn.classList.contains('hidden') && !overwriteChecked) {
        blockedOverwrites++;
      } else {
        attachCount++;
      }
    }
  }

  const parts: string[] = [];
  if (attachCount) parts.push(`Attach OTP to ${attachCount} Bitwarden login${attachCount === 1 ? '' : 's'}`);
  if (createCount) parts.push(`Create ${createCount} new login${createCount === 1 ? '' : 's'}`);
  if (blockedOverwrites) parts.push(`${blockedOverwrites} overwrite${blockedOverwrites === 1 ? '' : 's'} need confirmation`);
  $('push-summary').textContent = parts.join(' · ') || 'Nothing selected to merge';
  ($('btn-confirm-push') as HTMLButtonElement).disabled =
    attachCount + createCount === 0 || blockedOverwrites > 0;
}

async function executePushToBitwarden(): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-confirm-push');
  btn.disabled = true;
  btn.textContent = 'Merging...';

  const rows = Array.from(document.querySelectorAll<HTMLElement>('#push-list .map-row'));
  let succeeded = 0;
  let failed = 0;

  for (const row of rows) {
    const accId = row.dataset.accountId!;
    const account = localAccounts.find((a) => a.id === accId);
    const sel = row.querySelector<HTMLSelectElement>('[data-role="target-select"]');
    const badge = row.querySelector<HTMLElement>('[data-role="row-status"]');
    if (!account || !sel || !badge || sel.value === 'skip') continue;

    const otpauthUri = serializeOtpAuthUri(account);
    badge.className = 'pill warn';
    badge.textContent = 'Saving...';

    try {
      if (sel.value === 'create_new') {
        const res = await createBitwardenLoginWithTotp({
          name: account.issuer || account.label,
          username: account.label,
          uris: account.domains.map((d) => `https://${d}`),
          otpauthUri,
        });
        await linkAccountToExternalRef(account.id, {
          provider: 'bitwarden',
          itemId: res.itemId,
          itemName: res.itemName,
        });
      } else {
        const res = await attachTotpToBitwardenItem(sel.value, otpauthUri);
        await linkAccountToExternalRef(account.id, {
          provider: 'bitwarden',
          itemId: res.itemId,
          itemName: res.itemName,
        });
      }
      badge.className = 'pill ok';
      badge.textContent = 'Merged ✓';
      sel.value = 'skip';
      succeeded++;
    } catch (err) {
      badge.className = 'pill err';
      badge.textContent = 'Failed';
      badge.title = err instanceof Error ? err.message : 'Error';
      failed++;
    }
  }

  btn.textContent = 'Confirm & Merge to Bitwarden';
  showBanner(
    `Merged ${succeeded} account${succeeded === 1 ? '' : 's'} into Bitwarden${failed ? ` (${failed} failed)` : ''}!`,
    failed ? 'error' : 'success',
  );
  await loadSyncWorkspace();
}

function renderPullList(): void {
  const list = $('pull-list');
  list.innerHTML = '';

  const withOtp = externalLogins.filter((it) => it.hasTotp);
  if (withOtp.length === 0) {
    list.innerHTML = `<p class="muted">No logins with TOTP fields found in ${activeProvider}.</p>`;
    $('pull-summary').textContent = '';
    ($('btn-confirm-pull') as HTMLButtonElement).disabled = true;
    return;
  }

  const localSecrets = new Set(
    localAccounts.filter((a) => a.secret).map((a) => normalizeBase32(a.secret)),
  );
  const localLinkedIds = new Set(
    localAccounts
      .filter((a) => a.externalRef?.provider === activeProvider)
      .map((a) => a.externalRef!.itemId),
  );

  for (const item of withOtp) {
    let secretNorm = '';
    if (item.totp) {
      try {
        secretNorm = item.totp.toLowerCase().startsWith('otpauth://')
          ? normalizeBase32(parseAnyOtpAuthUri(item.totp)[0].secret)
          : normalizeBase32(item.totp);
      } catch {
        // ignore
      }
    }
    const alreadyIn2fang =
      localLinkedIds.has(item.id) || Boolean(secretNorm && localSecrets.has(secretNorm));

    const row = document.createElement('label');
    row.className = 'pull-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.itemId = item.id;
    cb.checked = !alreadyIn2fang;
    cb.addEventListener('change', updatePullSummary);

    const domains = item.uris.map((u) => normalizeHost(u)).filter(Boolean);
    const info = document.createElement('div');
    info.className = 'row-info';
    info.innerHTML = `
      <div class="row-title">${escapeHtml(item.name || 'Unnamed Login')}</div>
      <div class="row-sub">${escapeHtml(item.username || 'No username')}${domains.length ? ` · ${escapeHtml(domains.slice(0, 2).join(', '))}` : ''}</div>
    `;

    const badge = document.createElement('span');
    badge.className = alreadyIn2fang ? 'pill ok' : 'pill';
    badge.textContent = alreadyIn2fang ? 'In 2fang ✓' : 'New';

    row.append(cb, info, badge);
    list.appendChild(row);
  }

  updatePullSummary();
}

function updatePullSummary(): void {
  const checked = document.querySelectorAll<HTMLInputElement>('#pull-list input[type="checkbox"]:checked').length;
  const mode =
    document.querySelector<HTMLInputElement>('input[name="pull-mode"]:checked')?.value || 'hybrid';
  $('pull-summary').textContent = `${checked} login${checked === 1 ? '' : 's'} selected (${
    mode === 'source_of_truth' ? 'Live Source-of-Truth' : 'Offline Hybrid'
  })`;
  ($('btn-confirm-pull') as HTMLButtonElement).disabled = checked === 0;
}

async function executePullFromExternal(): Promise<void> {
  const mode =
    document.querySelector<HTMLInputElement>('input[name="pull-mode"]:checked')?.value || 'hybrid';
  const checkedIds = Array.from(
    document.querySelectorAll<HTMLInputElement>('#pull-list input[type="checkbox"]:checked'),
  ).map((cb) => cb.dataset.itemId!);

  const toImport: AddAccountInput[] = [];
  for (const id of checkedIds) {
    const item = externalLogins.find((it) => it.id === id);
    if (!item) continue;
    const domains = Array.from(new Set(item.uris.map((u) => normalizeHost(u)).filter(Boolean)));
    const externalRef = {
      provider: activeProvider,
      itemId: item.id,
      itemName: item.name,
    };

    if (mode === 'source_of_truth' || !item.totp) {
      toImport.push({
        type: 'totp',
        issuer: item.name || activeProvider,
        label: item.username || item.name || 'Account',
        secret: '', // Live Source-of-Truth: no secret stored in Chrome!
        domains,
        externalRef,
      });
    } else {
      try {
        if (item.totp.toLowerCase().startsWith('otpauth://')) {
          const [parsed] = parseAnyOtpAuthUri(item.totp);
          toImport.push({
            ...parsed,
            issuer: parsed.issuer || item.name,
            label: parsed.label === 'Account' && item.username ? item.username : parsed.label,
            domains,
            externalRef,
          });
        } else {
          const secret = normalizeBase32(item.totp);
          if (isValidBase32(secret)) {
            toImport.push({
              type: 'totp',
              issuer: item.name,
              label: item.username || item.name || 'Account',
              secret,
              domains,
              externalRef,
            });
          }
        }
      } catch {
        // Fallback to live source-of-truth link if TOTP format is exotic
        toImport.push({
          type: 'totp',
          issuer: item.name,
          label: item.username || item.name || 'Account',
          secret: '',
          domains,
          externalRef,
        });
      }
    }
  }

  const { imported, skippedDuplicates } = await addAccountsBatch(toImport);
  showBanner(
    `Added ${imported.length} account${imported.length === 1 ? '' : 's'} from ${activeProvider}${skippedDuplicates ? ` (${skippedDuplicates} already present)` : ''}!`,
    'success',
  );
  await loadSyncWorkspace();
}

function switchTab(tab: 'push' | 'pull'): void {
  $('tab-push').classList.toggle('active', tab === 'push');
  $('tab-pull').classList.toggle('active', tab === 'pull');
  $('panel-push').classList.toggle('hidden', tab !== 'push');
  $('panel-pull').classList.toggle('hidden', tab !== 'pull');
}

// Wire up events
$('btn-copy-install').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('install-cmd-code').textContent || '');
  $('btn-copy-install').textContent = 'Copied ✓';
  window.setTimeout(() => {
    $('btn-copy-install').textContent = 'Copy';
  }, 1500);
});

$('btn-connect-bridge').addEventListener('click', () => void connectAndInspect());
providerSelect.addEventListener('change', () => {
  activeProvider = providerSelect.value as ExternalProvider;
});

$('btn-bw-sync').addEventListener('click', async () => {
  try {
    showBanner('Syncing Bitwarden vault...', 'info');
    await syncBitwardenVault();
    await loadSyncWorkspace();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : 'Sync failed', 'error');
  }
});

$<HTMLFormElement>('form-bw-session').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('bw-session-input');
  if (!input.value.trim()) return;
  await setBitwardenSession(input.value.trim());
  input.value = '';
  await connectAndInspect();
});

$<HTMLFormElement>('form-bw-password').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('bw-master-input');
  if (!input.value) return;
  try {
    showBanner('Unlocking Bitwarden CLI...', 'info');
    await unlockBitwardenCli(input.value);
    input.value = '';
    await connectAndInspect();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : 'Could not unlock Bitwarden', 'error');
  }
});

$('tab-push').addEventListener('click', () => switchTab('push'));
$('tab-pull').addEventListener('click', () => switchTab('pull'));
$('btn-reload-logins').addEventListener('click', () => void loadSyncWorkspace());
$('btn-confirm-push').addEventListener('click', () => void executePushToBitwarden());
$('btn-confirm-pull').addEventListener('click', () => void executePullFromExternal());
document.querySelectorAll<HTMLInputElement>('input[name="pull-mode"]').forEach((r) => {
  r.addEventListener('change', updatePullSummary);
});
