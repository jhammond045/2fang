import { normalizeHost, normalizePathname } from '../lib/domain.ts';
import type {
  BackgroundRequest,
  BackgroundResponse,
  ContentRequest,
  ContentResponse,
} from '../lib/messages.ts';
import { formatCodeForDisplay } from '../lib/otp.ts';
import {
  createExcludedFieldFromElement,
  createFieldBindingFromElement,
  detectHeuristicOtpTarget,
  detectSegmentedGroup,
  fillOtpIntoTarget,
  isEditableOtpInput,
  isElementVisible,
  isTargetExcluded,
  readOtpTargetValue,
  resolveBinding,
  type ResolvedOtpTarget,
} from '../lib/selector.ts';
import type {
  ExcludedField,
  FieldBinding,
  PageQrCandidate,
  Settings,
  SiteAccountMatch,
} from '../lib/types.ts';

// Guard against double-injection in the same frame
const GLOBAL_FLAG = '__twofang_content_loaded__';
if (!(window as unknown as Record<string, boolean>)[GLOBAL_FLAG]) {
  (window as unknown as Record<string, boolean>)[GLOBAL_FLAG] = true;
  initTwoFangContent();
}

function initTwoFangContent(): void {
  const host = normalizeHost(location.hostname);
  if (!host) return;

  let cachedMatches: SiteAccountMatch[] = [];
  let cachedExcluded: ExcludedField[] = [];
  let cachedSettings: Settings = {
    autoFillByDefault: true,
    showInlineBadge: true,
    hidePillWhenFilled: true,
    autoLearnOnPaste: true,
    agentMode: false,
    autoLockMinutes: 60,
    onboardingCompleted: false,
  };
  let vaultLocked = false;
  let lastFetchAt = 0;

  // Track which primary inputs we already auto-filled so we never fight the user
  const autoFilledInputs = new WeakMap<HTMLInputElement, number>();

  // Active inline floating pill state
  let pillAnchor: HTMLInputElement | null = null;
  let pillTarget: ResolvedOtpTarget | null = null;
  let pillMatches: SiteAccountMatch[] = [];
  let pillFilledJustNow = false;
  let pillTickTimer: number | null = null;

  // Shadow DOM UI container (lazily created only when needed)
  let shadowHost: HTMLDivElement | null = null;
  let shadowRoot: ShadowRoot | null = null;
  let pillEl: HTMLDivElement | null = null;
  let toastContainerEl: HTMLDivElement | null = null;

  function ensureUiRoot(): ShadowRoot {
    if (shadowRoot && shadowHost?.isConnected) return shadowRoot;

    shadowHost = document.createElement('div');
    shadowHost.id = 'twofang-ui-host';
    shadowHost.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;';
    shadowRoot = shadowHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      @keyframes tf-spring-in {
        0% { opacity: 0; transform: translateY(-6px) scale(0.92); }
        65% { opacity: 1; transform: translateY(1px) scale(1.02); }
        100% { opacity: 1; transform: translateY(0) scale(1); }
      }
      @keyframes tf-toast-in {
        0% { opacity: 0; transform: translateY(10px) scale(0.94); }
        70% { opacity: 1; transform: translateY(-2px) scale(1.015); }
        100% { opacity: 1; transform: translateY(0) scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .tf-pill, .tf-toast, .tf-banner { animation: none !important; transition: none !important; }
      }
      .tf-pill {
        position: fixed;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 7px 8px;
        border-radius: 12px;
        background: #111318;
        color: #f4f6fa;
        border: 1px solid rgba(255,255,255,0.13);
        box-shadow: 0 14px 36px rgba(0,0,0,0.42), 0 3px 8px rgba(0,0,0,0.24);
        font-size: 12px;
        line-height: 1.2;
        min-width: 228px;
        max-width: 340px;
        z-index: 2147483647;
        animation: tf-spring-in 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-pill.compact {
        flex-direction: row;
        align-items: center;
        min-width: auto;
        padding: 5px 8px 5px 7px;
      }
      .tf-pill-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 2px;
      }
      .tf-pill-title-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .tf-pill-title {
        font-size: 11px;
        font-weight: 650;
        color: #9ca3af;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tf-pill-controls {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
      }
      .tf-pill-list {
        display: flex;
        flex-direction: column;
        gap: 5px;
        max-height: 240px;
        overflow-y: auto;
      }
      .tf-brand {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        background: #1c202b;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .tf-pill-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        background: #1a202c;
        color: #fff;
        border: 1px solid rgba(52, 211, 153, 0.32);
        border-radius: 8px;
        padding: 6px 9px;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        text-align: left;
        transition: background 140ms, border-color 140ms, transform 180ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-pill.compact .tf-pill-btn {
        width: auto;
        padding: 4px 8px;
      }
      .tf-pill-btn:hover {
        background: #065f46;
        border-color: #34d399;
        transform: translateY(-1px);
      }
      .tf-pill-btn:active {
        transform: scale(0.96);
      }
      .tf-pill-row-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .tf-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.04em;
        color: #34d399;
        font-weight: 700;
        font-size: 13.5px;
        flex-shrink: 0;
      }
      .tf-account-name {
        color: #e5e7eb;
        font-size: 12px;
        font-weight: 550;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        min-width: 0;
      }
      .tf-account-sub {
        color: #9ca3af;
        font-size: 10.5px;
        font-weight: 500;
        margin-left: 4px;
      }
      .tf-timer {
        font-variant-numeric: tabular-nums;
        color: #9ca3af;
        font-size: 11px;
        min-width: 22px;
        text-align: right;
        flex-shrink: 0;
      }
      .tf-timer.urgent { color: #f87171; font-weight: 700; }
      .tf-icon-btn {
        background: transparent;
        border: none;
        color: #9ca3af;
        cursor: pointer;
        padding: 3px 6px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        transition: color 120ms, background 120ms, transform 140ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-icon-btn:hover {
        color: #ffffff;
        background: rgba(255,255,255,0.1);
      }
      .tf-icon-btn:active {
        transform: scale(0.92);
      }
      .tf-icon-btn.ignore:hover {
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.16);
      }
      .tf-status-tag {
        color: #34d399;
        font-weight: 650;
        font-size: 11.5px;
        white-space: nowrap;
      }
      .tf-toast-wrap {
        position: fixed;
        bottom: 20px;
        right: 20px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        align-items: flex-end;
        pointer-events: none;
        z-index: 2147483647;
      }
      .tf-toast {
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 10px;
        background: #111318;
        color: #f9fafb;
        border: 1px solid rgba(255,255,255,0.12);
        border-left: 3px solid #10b981;
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 13px;
        font-weight: 500;
        box-shadow: 0 12px 32px rgba(0,0,0,0.35);
        max-width: 380px;
        animation: tf-toast-in 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-toast.error { border-left-color: #ef4444; }
      .tf-toast.info { border-left-color: #60a5fa; }
      .tf-toast-action {
        background: rgba(255,255,255,0.12);
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 4px 9px;
        font-size: 12px;
        font-weight: 650;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 120ms, transform 120ms;
      }
      .tf-toast-action:hover { background: rgba(255,255,255,0.22); }
      .tf-toast-action:active { transform: scale(0.94); }

      /* Field picker & Region selector */
      .tf-banner {
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        background: #111318;
        color: #fff;
        border: 1px solid rgba(52, 211, 153, 0.5);
        border-radius: 999px;
        padding: 9px 16px;
        font-size: 13px;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: 10px;
        box-shadow: 0 12px 36px rgba(0,0,0,0.4);
        animation: tf-spring-in 240ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-banner kbd {
        background: rgba(255,255,255,0.12);
        border-radius: 4px;
        padding: 2px 6px;
        font-size: 11px;
        font-family: inherit;
      }
      .tf-highlight {
        position: fixed;
        pointer-events: none;
        border: 2px solid #10b981;
        background: rgba(16, 185, 129, 0.14);
        border-radius: 6px;
        box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.25);
        transition: all 80ms cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .tf-scrim {
        position: fixed;
        inset: 0;
        background: rgba(10, 12, 16, 0.42);
        cursor: crosshair;
        pointer-events: auto;
      }
      .tf-crop-box {
        position: fixed;
        pointer-events: none;
        border: 2px solid #34d399;
        background: rgba(52, 211, 153, 0.12);
        box-shadow: 0 0 0 9999px rgba(10, 12, 16, 0.35);
      }
    `;

    toastContainerEl = document.createElement('div');
    toastContainerEl.className = 'tf-toast-wrap';

    shadowRoot.append(style, toastContainerEl);
    (document.documentElement || document.body).appendChild(shadowHost);
    return shadowRoot;
  }

  function fangIconSvg(): string {
    return `<svg width="12" height="12" viewBox="0 0 128 128" fill="none" aria-hidden="true">
      <path d="M26 24H58V64L42 106L26 78V24Z" fill="#FFFFFF"/>
      <path d="M70 24H102V78L86 106L70 64V24Z" fill="#34D399"/>
    </svg>`;
  }

  function ignoreIconSvg(): string {
    return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/>
      <line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/>
    </svg>`;
  }

  function showToast(
    message: string,
    options: {
      tone?: 'success' | 'info' | 'error';
      durationMs?: number;
      actionLabel?: string;
      onAction?: () => void;
    } = {},
  ): void {
    ensureUiRoot();
    if (!toastContainerEl) return;

    const toast = document.createElement('div');
    toast.className = `tf-toast ${options.tone ?? 'success'}`;

    const text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(text);

    if (options.actionLabel && options.onAction) {
      const btn = document.createElement('button');
      btn.className = 'tf-toast-action';
      btn.textContent = options.actionLabel;
      btn.addEventListener('click', () => {
        options.onAction?.();
        toast.remove();
      });
      toast.appendChild(btn);
    }

    toastContainerEl.appendChild(toast);
    window.setTimeout(() => {
      toast.remove();
    }, options.durationMs ?? 4500);
  }

  async function sendBg<T = BackgroundResponse>(msg: BackgroundRequest): Promise<T | null> {
    try {
      return (await chrome.runtime.sendMessage(msg)) as T;
    } catch {
      return null;
    }
  }

  async function fetchSiteMatches(force = false): Promise<SiteAccountMatch[]> {
    const now = Date.now();
    if (!force && now - lastFetchAt < 1500 && cachedMatches.length > 0) {
      return cachedMatches;
    }
    const resp = await sendBg<{
      ok: boolean;
      matches?: SiteAccountMatch[];
      excludedFields?: ExcludedField[];
      settings?: Settings;
      locked?: boolean;
    }>({
      type: 'GET_SITE_MATCHES',
      host,
      pathname: normalizePathname(location.pathname),
    });

    if (resp?.ok) {
      cachedMatches = resp.matches ?? [];
      cachedExcluded = resp.excludedFields ?? [];
      vaultLocked = Boolean(resp.locked);
      if (resp.settings) cachedSettings = resp.settings;
      lastFetchAt = now;
    }
    return cachedMatches;
  }

  function markTargetFilled(
    target: ResolvedOtpTarget,
    account: { issuer: string; label: string },
  ): void {
    target.primary.setAttribute('data-twofang-status', 'filled');
    target.primary.setAttribute('data-twofang-account', account.label || account.issuer);
    if (cachedSettings.agentMode) {
      window.postMessage(
        {
          source: 'twofang-extension',
          type: 'FILLED',
          host,
          issuer: account.issuer,
          label: account.label,
        },
        location.origin,
      );
    }
  }

  function hidePill(): void {
    if (pillEl) {
      pillEl.remove();
      pillEl = null;
    }
    if (pillTickTimer !== null) {
      window.clearInterval(pillTickTimer);
      pillTickTimer = null;
    }
    pillAnchor = null;
    pillTarget = null;
    pillFilledJustNow = false;
  }

  function positionPill(): void {
    if (!pillEl || !pillAnchor || !pillAnchor.isConnected) {
      hidePill();
      return;
    }
    const rect = pillAnchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hidePill();
      return;
    }

    const pillRect = pillEl.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= pillRect.height + 12
        ? rect.bottom + 6
        : Math.max(8, rect.top - pillRect.height - 6);
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - pillRect.width - 8),
    );

    pillEl.style.top = `${Math.round(top)}px`;
    pillEl.style.left = `${Math.round(left)}px`;
  }

  /**
   * Permanently ignore the currently anchored field so 2fang never pops up or autofills it again.
   */
  async function excludeCurrentPillTarget(): Promise<void> {
    if (!pillTarget) return;
    const targetPrimary = pillTarget.primary;
    const excludedPayload = createExcludedFieldFromElement(targetPrimary, location.href);
    hidePill();

    const resp = await sendBg<{ ok: boolean; excluded?: ExcludedField }>({
      type: 'ADD_EXCLUDED_FIELD',
      excluded: excludedPayload,
    });

    if (resp?.ok && resp.excluded) {
      cachedExcluded.unshift(resp.excluded);
      const exId = resp.excluded.id;
      showToast(`2fang will ignore this field on ${host}`, {
        tone: 'info',
        actionLabel: 'Undo',
        onAction: async () => {
          await sendBg({ type: 'REMOVE_EXCLUDED_FIELD', excludedId: exId });
          await evaluatePage(true);
        },
      });
    }
  }

  function createAccountRowButton(match: SiteAccountMatch, isMulti: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'tf-pill-btn';
    btn.type = 'button';
    const displayAccount =
      match.account.label && match.account.label !== match.account.issuer
        ? match.account.label
        : match.account.issuer || match.account.label;
    const fullLabel = match.account.issuer
      ? match.account.label && match.account.label !== match.account.issuer
        ? `${match.account.issuer} (${match.account.label})`
        : match.account.issuer
      : match.account.label;
    btn.title = `Fill ${fullLabel}`;
    btn.setAttribute('aria-label', `Fill 2FA code for ${fullLabel}`);
    btn.dataset.twofangAction = 'fill';
    btn.dataset.twofangIssuer = match.account.issuer;
    btn.dataset.twofangAccount = match.account.label;

    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', async () => {
      const fresh = await sendBg<{
        ok: boolean;
        code?: string;
        remaining?: number;
        period?: number;
      }>({
        type: 'GENERATE_CODE',
        accountId: match.account.id,
        consumeHotp: true,
      });
      const liveCode = fresh?.ok && fresh.code ? fresh.code : match.code;
      // Filling fires `input`, which can hide the pill and clear pillTarget, so hold on to it here
      const target = pillTarget;
      if (target) {
        fillOtpIntoTarget(target, liveCode);
        markTargetFilled(target, match.account);
        const binding = createFieldBindingFromElement(
          target.primary,
          location.href,
          match.binding?.autoFill ?? cachedSettings.autoFillByDefault,
        );
        await sendBg({
          type: 'SAVE_FIELD_BINDING',
          accountId: match.account.id,
          binding,
        });
        autoFilledInputs.set(target.primary, Date.now());
        const updatedMatches = await fetchSiteMatches(true);
        const chosen =
          updatedMatches.find((m) => m.account.id === match.account.id) ?? match;
        renderPill(target, [chosen], true);
      }
    });

    const left = document.createElement('div');
    left.className = 'tf-pill-row-left';

    const codeSpan = document.createElement('span');
    codeSpan.className = 'tf-code';
    codeSpan.dataset.accountId = match.account.id;
    codeSpan.textContent = formatCodeForDisplay(match.code);
    left.appendChild(codeSpan);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'tf-account-name';
    if (isMulti) {
      // Multi-account vertical list: prominently show account label so accounts on the same site are unmistakable!
      nameSpan.textContent = displayAccount;
      if (match.account.issuer && match.account.label && match.account.issuer !== match.account.label) {
        const sub = document.createElement('span');
        sub.className = 'tf-account-sub';
        sub.textContent = `· ${match.account.issuer}`;
        nameSpan.appendChild(sub);
      }
    } else {
      // Single-account compact chip
      nameSpan.textContent = match.account.issuer
        ? match.account.label && match.account.label !== match.account.issuer
          ? `${match.account.issuer} · ${match.account.label}`
          : match.account.issuer
        : match.account.label;
    }
    left.appendChild(nameSpan);

    btn.appendChild(left);

    if (match.period > 0) {
      const timer = document.createElement('span');
      timer.className = `tf-timer ${match.remaining <= 5 ? 'urgent' : ''}`;
      timer.dataset.role = 'timer';
      timer.dataset.accountId = match.account.id;
      timer.textContent = `${match.remaining}s`;
      btn.appendChild(timer);
    }

    return btn;
  }

  /** True once the field holds at least as many characters as the shortest matching code. */
  function isTargetFilled(target: ResolvedOtpTarget, matches: SiteAccountMatch[]): boolean {
    const value = readOtpTargetValue(target).replace(/\s/g, '');
    return value.length > 0 && value.length >= Math.min(...matches.map((m) => m.code.length));
  }

  function renderPill(
    target: ResolvedOtpTarget,
    matches: SiteAccountMatch[],
    filledJustNow = false,
  ): void {
    if (!cachedSettings.showInlineBadge && !filledJustNow) return;
    if (matches.length === 0) {
      hidePill();
      return;
    }
    if (isTargetExcluded(target, cachedExcluded, document)) {
      hidePill();
      return;
    }

    if (cachedSettings.hidePillWhenFilled && (filledJustNow || isTargetFilled(target, matches))) {
      hidePill();
      return;
    }

    const root = ensureUiRoot();
    pillAnchor = target.primary;
    pillTarget = target;
    pillMatches = matches;
    pillFilledJustNow = filledJustNow;

    const isMulti = !filledJustNow && matches.length > 1;

    if (!pillEl) {
      pillEl = document.createElement('div');
      pillEl.setAttribute('role', 'region');
      pillEl.setAttribute('aria-label', '2fang 2FA autofill');
      root.appendChild(pillEl);
    }

    pillEl.className = `tf-pill ${isMulti ? 'multi' : 'compact'}`;
    pillEl.innerHTML = '';

    const ignoreBtn = document.createElement('button');
    ignoreBtn.className = 'tf-icon-btn ignore';
    ignoreBtn.type = 'button';
    ignoreBtn.title = 'Not a 2FA field — never show 2fang on this input again';
    ignoreBtn.setAttribute('aria-label', 'Not 2FA — ignore this input field');
    ignoreBtn.dataset.twofangAction = 'ignore';
    ignoreBtn.innerHTML = `${ignoreIconSvg()}${isMulti ? '<span>Not 2FA</span>' : ''}`;
    ignoreBtn.addEventListener('mousedown', (e) => e.preventDefault());
    ignoreBtn.addEventListener('click', () => void excludeCurrentPillTarget());

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tf-icon-btn';
    closeBtn.type = 'button';
    closeBtn.title = 'Dismiss for now';
    closeBtn.setAttribute('aria-label', 'Dismiss 2fang pill');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('mousedown', (e) => e.preventDefault());
    closeBtn.addEventListener('click', () => hidePill());

    if (filledJustNow) {
      const primaryMatch = matches[0];
      const brand = document.createElement('span');
      brand.className = 'tf-brand';
      brand.innerHTML = fangIconSvg();
      pillEl.appendChild(brand);

      const status = document.createElement('span');
      status.className = 'tf-status-tag';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const displayName =
        primaryMatch.account.label && primaryMatch.account.label !== primaryMatch.account.issuer
          ? `${primaryMatch.account.issuer || ''} ${primaryMatch.account.label}`.trim()
          : primaryMatch.account.issuer || primaryMatch.account.label;
      status.textContent = `Filled ${displayName}`;
      pillEl.appendChild(status);

      if (primaryMatch.period > 0) {
        const timer = document.createElement('span');
        timer.className = `tf-timer ${primaryMatch.remaining <= 5 ? 'urgent' : ''}`;
        timer.dataset.role = 'timer';
        timer.textContent = `${primaryMatch.remaining}s`;
        pillEl.appendChild(timer);
      }

      if (primaryMatch.binding) {
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'tf-icon-btn';
        toggleBtn.title = 'Switch this field between auto-fill and click-to-fill';
        toggleBtn.textContent = primaryMatch.binding.autoFill ? 'Auto: On' : 'Auto: Off';
        toggleBtn.addEventListener('mousedown', (e) => e.preventDefault());
        toggleBtn.addEventListener('click', async () => {
          if (!primaryMatch.binding) return;
          const next = !primaryMatch.binding.autoFill;
          primaryMatch.binding.autoFill = next;
          await sendBg({
            type: 'SET_BINDING_AUTOFILL',
            accountId: primaryMatch.account.id,
            bindingId: primaryMatch.binding.id,
            autoFill: next,
          });
          toggleBtn.textContent = next ? 'Auto: On' : 'Auto: Off';
          showToast(
            next
              ? 'Auto-fill enabled for this field'
              : 'Switched to click-to-fill for this field',
            { tone: 'info', durationMs: 2500 },
          );
        });
        pillEl.appendChild(toggleBtn);
      }

      pillEl.append(ignoreBtn, closeBtn);
    } else if (isMulti) {
      // Vertical list layout for multiple accounts on the same site!
      const header = document.createElement('div');
      header.className = 'tf-pill-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'tf-pill-title-wrap';
      const brand = document.createElement('span');
      brand.className = 'tf-brand';
      brand.innerHTML = fangIconSvg();
      const title = document.createElement('span');
      title.className = 'tf-pill-title';
      const sharedIssuer = matches.every(
        (m) => m.account.issuer && m.account.issuer === matches[0].account.issuer,
      )
        ? matches[0].account.issuer
        : host;
      title.textContent = `${sharedIssuer} · ${matches.length} accounts`;
      titleWrap.append(brand, title);

      const controls = document.createElement('div');
      controls.className = 'tf-pill-controls';
      controls.append(ignoreBtn, closeBtn);

      header.append(titleWrap, controls);
      pillEl.appendChild(header);

      const list = document.createElement('div');
      list.className = 'tf-pill-list';
      for (const match of matches) {
        list.appendChild(createAccountRowButton(match, true));
      }
      pillEl.appendChild(list);
    } else {
      // Single match compact horizontal chip
      const brand = document.createElement('span');
      brand.className = 'tf-brand';
      brand.innerHTML = fangIconSvg();
      pillEl.appendChild(brand);
      pillEl.appendChild(createAccountRowButton(matches[0], false));
      pillEl.append(ignoreBtn, closeBtn);
    }

    positionPill();

    if (pillTickTimer === null) {
      pillTickTimer = window.setInterval(async () => {
        if (!pillEl || !pillAnchor || !pillAnchor.isConnected) {
          hidePill();
          return;
        }
        positionPill();

        let needsRefresh = false;
        for (const m of pillMatches) {
          if (m.period > 0) {
            m.remaining -= 1;
            if (m.remaining <= 0) {
              needsRefresh = true;
            }
          }
        }

        if (needsRefresh) {
          const refreshed = await fetchSiteMatches(true);
          if (pillTarget && refreshed.length > 0) {
            const nextList = pillFilledJustNow
              ? [refreshed.find((r) => r.account.id === pillMatches[0]?.account.id) ?? refreshed[0]]
              : refreshed;
            renderPill(pillTarget, nextList, pillFilledJustNow);
          }
        } else if (pillEl) {
          const timers = pillEl.querySelectorAll<HTMLElement>('[data-role="timer"]');
          timers.forEach((t) => {
            const accId = t.dataset.accountId;
            const match = accId
              ? pillMatches.find((m) => m.account.id === accId)
              : pillMatches[0];
            if (match && match.period > 0) {
              t.textContent = `${Math.max(1, match.remaining)}s`;
              t.classList.toggle('urgent', match.remaining <= 5);
            }
          });
        }
      }, 1000);
    }
  }

  /**
   * Core page evaluation: resolve saved bindings (skipping excluded fields) -> auto-fill or show vertical/compact pill.
   */
  async function evaluatePage(forceFetch = false): Promise<void> {
    const matches = await fetchSiteMatches(forceFetch);
    if (matches.length === 0) {
      hidePill();
      return;
    }

    // 1. Check remembered bindings first
    const resolvedBindings: Array<{ match: SiteAccountMatch; target: ResolvedOtpTarget }> = [];
    for (const match of matches) {
      const bindingsToTry: FieldBinding[] = [];
      if (match.binding) bindingsToTry.push(match.binding);
      for (const b of match.account.bindings) {
        if (b !== match.binding && b.host === host) {
          bindingsToTry.push(b);
        }
      }

      for (const binding of bindingsToTry) {
        const target = resolveBinding(binding, document);
        if (target && !isTargetExcluded(target, cachedExcluded, document)) {
          resolvedBindings.push({ match: { ...match, binding }, target });
          break;
        }
      }
    }

    if (resolvedBindings.length > 0) {
      const primary = resolvedBindings[0];
      const sameTargetMatches = resolvedBindings
        .filter((item) => item.target.primary === primary.target.primary)
        .map((item) => item.match);

      // If multiple site accounts exist for the same site, include ALL matching site accounts in the vertical picker
      // (only auto-fill automatically when there is strictly 1 matching account for this site!)
      const currentVal = readOtpTargetValue(primary.target);
      const alreadyFilled = autoFilledInputs.has(primary.target.primary);

      if (
        matches.length === 1 &&
        sameTargetMatches.length === 1 &&
        primary.match.binding?.autoFill &&
        !currentVal &&
        !alreadyFilled
      ) {
        const fresh = await sendBg<{ ok: boolean; code?: string }>({
          type: 'GENERATE_CODE',
          accountId: primary.match.account.id,
          consumeHotp: true,
        });
        const liveCode = fresh?.ok && fresh.code ? fresh.code : primary.match.code;
        if (fillOtpIntoTarget(primary.target, liveCode)) {
          autoFilledInputs.set(primary.target.primary, Date.now());
          markTargetFilled(primary.target, primary.match.account);
          renderPill(primary.target, [primary.match], true);
          return;
        }
      }

      if (!alreadyFilled || !currentVal) {
        renderPill(primary.target, matches.length > 1 ? matches : sameTargetMatches, false);
      }
      return;
    }

    // 2. Account matches site, no binding yet -> detect heuristic OTP input (respecting exclusions!)
    const heuristicTarget = detectHeuristicOtpTarget(document);
    if (heuristicTarget && !isTargetExcluded(heuristicTarget, cachedExcluded, document)) {
      const currentVal = readOtpTargetValue(heuristicTarget);
      const alreadyFilled = autoFilledInputs.has(heuristicTarget.primary);

      // In Browser Agent Mode, auto-fill a clear single-match detected OTP field on first visit too!
      if (cachedSettings.agentMode && matches.length === 1 && !currentVal && !alreadyFilled) {
        const fresh = await sendBg<{ ok: boolean; code?: string }>({
          type: 'GENERATE_CODE',
          accountId: matches[0].account.id,
          consumeHotp: true,
        });
        const liveCode = fresh?.ok && fresh.code ? fresh.code : matches[0].code;
        if (fillOtpIntoTarget(heuristicTarget, liveCode)) {
          autoFilledInputs.set(heuristicTarget.primary, Date.now());
          markTargetFilled(heuristicTarget, matches[0].account);
          renderPill(heuristicTarget, [matches[0]], true);
          return;
        }
      }

      if (!currentVal) {
        renderPill(heuristicTarget, matches, false);
      }
    }
  }

  let evalDebounce: number | null = null;
  function scheduleEvaluate(): void {
    if (evalDebounce !== null) window.clearTimeout(evalDebounce);
    evalDebounce = window.setTimeout(() => {
      evalDebounce = null;
      void evaluatePage(false);
    }, 280);
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.addedNodes.length > 0) {
        scheduleEvaluate();
        break;
      }
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener('scroll', positionPill, true);
  window.addEventListener('resize', positionPill);

  async function showPillForField(target: EventTarget | null): Promise<void> {
    if (!isEditableOtpInput(target)) return;
    if (cachedMatches.length === 0) {
      await fetchSiteMatches(false);
    }
    if (cachedMatches.length === 0) return;

    const segmented = detectSegmentedGroup(target);
    const focusedTarget: ResolvedOtpTarget = segmented
      ? { kind: 'segmented', elements: segmented, primary: segmented[0] }
      : { kind: 'single', elements: [target], primary: target };

    if (isTargetExcluded(focusedTarget, cachedExcluded, document)) {
      return;
    }

    for (const m of cachedMatches) {
      if (m.binding) {
        const resolved = resolveBinding(m.binding, document);
        if (resolved && resolved.elements.includes(target)) {
          renderPill(resolved, cachedMatches.length > 1 ? cachedMatches : [m], false);
          return;
        }
      }
    }

    if (segmented) {
      renderPill(focusedTarget, cachedMatches, false);
      return;
    }

    const heuristic = detectHeuristicOtpTarget(document);
    if (heuristic && heuristic.elements.includes(target)) {
      renderPill(heuristic, cachedMatches, false);
    }
  }

  document.addEventListener('focusin', (e) => void showPillForField(e.target), true);

  // Hide the pill as soon as its field is complete (typed, pasted, or filled); bring it back if cleared
  document.addEventListener(
    'input',
    (e) => {
      if (!cachedSettings.hidePillWhenFilled || !(e.target instanceof HTMLInputElement)) return;
      if (pillTarget?.elements.includes(e.target)) {
        if (isTargetFilled(pillTarget, pillMatches)) hidePill();
      } else if (!e.target.value) {
        void showPillForField(e.target);
      }
    },
    true,
  );

  // Zero-friction auto-learning on paste!
  document.addEventListener(
    'paste',
    async (e) => {
      const target = e.target;
      if (!isEditableOtpInput(target)) return;
      const pasted = e.clipboardData?.getData('text')?.trim() ?? '';
      const digitsOnly = pasted.replace(/\s+/g, '');
      if (!/^\d{4,10}$/.test(digitsOnly)) return;

      const binding = createFieldBindingFromElement(
        target,
        location.href,
        cachedSettings.autoFillByDefault,
      );

      const resp = await sendBg<{
        ok: boolean;
        learned?: boolean;
        account?: { id: string; issuer: string; label: string };
        bindingId?: string;
      }>({
        type: 'CHECK_PASTE_LEARN',
        pastedCode: digitsOnly,
        host,
        binding,
      });

      if (resp?.ok && resp.learned && resp.account) {
        autoFilledInputs.set(target, Date.now());
        const name = resp.account.issuer || resp.account.label;
        const accId = resp.account.id;
        const bId = resp.bindingId;
        showToast(`2fang remembered this field for ${name}`, {
          tone: 'success',
          actionLabel: bId ? 'Undo' : undefined,
          onAction: bId
            ? () => {
                void sendBg({
                  type: 'REMOVE_FIELD_BINDING',
                  accountId: accId,
                  bindingId: bId,
                });
              }
            : undefined,
        });
        await fetchSiteMatches(true);
      }
    },
    true,
  );

  // Interactive Field Picker Mode
  let cleanupPicker: (() => void) | null = null;

  function startFieldPicker(req: Extract<ContentRequest, { type: 'START_FIELD_PICKER' }>): void {
    cleanupPicker?.();
    const root = ensureUiRoot();

    const banner = document.createElement('div');
    banner.className = 'tf-banner';
    banner.innerHTML = `<span>Click the 2FA input to fill <strong>${escapeHtml(
      req.issuer || req.label,
    )}</strong> &amp; remember it</span><kbd>Esc</kbd>`;

    const highlight = document.createElement('div');
    highlight.className = 'tf-highlight';
    highlight.style.display = 'none';

    root.append(banner, highlight);

    const updateHighlight = (el: Element | null) => {
      if (!isEditableOtpInput(el)) {
        highlight.style.display = 'none';
        return;
      }
      const segmented = detectSegmentedGroup(el);
      const boxes = segmented ?? [el];
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const box of boxes) {
        const r = box.getBoundingClientRect();
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
        right = Math.max(right, r.right);
        bottom = Math.max(bottom, r.bottom);
      }
      highlight.style.display = 'block';
      highlight.style.left = `${left - 3}px`;
      highlight.style.top = `${top - 3}px`;
      highlight.style.width = `${right - left + 6}px`;
      highlight.style.height = `${bottom - top + 6}px`;
    };

    const onMouseMove = (e: MouseEvent) => {
      updateHighlight(document.elementFromPoint(e.clientX, e.clientY));
    };

    const onClick = async (e: MouseEvent) => {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      if (!isEditableOtpInput(target)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const segmented = detectSegmentedGroup(target);
      const resolved: ResolvedOtpTarget = segmented
        ? { kind: 'segmented', elements: segmented, primary: segmented[0] }
        : { kind: 'single', elements: [target], primary: target };

      fillOtpIntoTarget(resolved, req.code);
      autoFilledInputs.set(resolved.primary, Date.now());

      const binding = createFieldBindingFromElement(
        resolved.primary,
        location.href,
        req.autoFillDefault,
      );
      await sendBg({
        type: 'SAVE_FIELD_BINDING',
        accountId: req.accountId,
        binding,
      });

      cleanup();
      showToast(`Filled & remembered field for ${req.issuer || req.label}`, { tone: 'success' });
      await fetchSiteMatches(true);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      document.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      banner.remove();
      highlight.remove();
      cleanupPicker = null;
    };

    cleanupPicker = cleanup;
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  // Interactive QR Region Drag-to-Scan Overlay (top frame only)
  let cleanupRegionScan: (() => void) | null = null;

  function startRegionSelect(domain?: string): void {
    if (window !== window.top) return;
    cleanupRegionScan?.();
    const root = ensureUiRoot();

    const scrim = document.createElement('div');
    scrim.className = 'tf-scrim';

    const banner = document.createElement('div');
    banner.className = 'tf-banner';
    banner.innerHTML = `<span>Drag a box around the 2FA QR code on screen</span><kbd>Esc</kbd>`;

    const cropBox = document.createElement('div');
    cropBox.className = 'tf-crop-box';
    cropBox.style.display = 'none';

    root.append(scrim, cropBox, banner);

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      cropBox.style.display = 'block';
      cropBox.style.left = `${startX}px`;
      cropBox.style.top = `${startY}px`;
      cropBox.style.width = '0px';
      cropBox.style.height = '0px';
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      cropBox.style.left = `${x}px`;
      cropBox.style.top = `${y}px`;
      cropBox.style.width = `${w}px`;
      cropBox.style.height = `${h}px`;
    };

    const onMouseUp = async (e: MouseEvent) => {
      if (!dragging) return;
      dragging = false;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const width = Math.abs(e.clientX - startX);
      const height = Math.abs(e.clientY - startY);

      cleanup();

      if (width < 20 || height < 20) return;

      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const resp = await sendBg<{
        ok: boolean;
        account?: { issuer: string; label: string };
        duplicate?: boolean;
        error?: string;
      }>({
        type: 'SCAN_CAPTURED_REGION',
        rect: { x, y, width, height, dpr: window.devicePixelRatio || 1 },
        domain: domain || host,
      });

      if (resp?.ok && resp.account) {
        const name = resp.account.issuer
          ? `${resp.account.issuer} (${resp.account.label})`
          : resp.account.label;
        showToast(
          resp.duplicate ? `Already in 2fang: ${name}` : `Added ${name} to 2fang`,
          { tone: 'success' },
        );
        await evaluatePage(true);
      } else {
        showToast(resp?.error || 'No 2FA QR code found in that area', { tone: 'error' });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      scrim.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
      scrim.remove();
      cropBox.remove();
      banner.remove();
      cleanupRegionScan = null;
    };

    cleanupRegionScan = cleanup;
    scrim.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('keydown', onKeyDown, true);
  }

  function findQrCandidates(): PageQrCandidate[] {
    if (window !== window.top) return [];
    const dpr = window.devicePixelRatio || 1;
    const candidates: Array<PageQrCandidate & { priority: number }> = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const els = document.querySelectorAll('img, canvas, svg');
    for (const el of els) {
      if (!(el instanceof Element)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 48 || rect.height < 48) continue;
      if (rect.width > 720 || rect.height > 720) continue;
      if (rect.right < 0 || rect.bottom < 0 || rect.left > vw || rect.top > vh) continue;

      const ratio = rect.width / rect.height;
      if (ratio < 0.75 || ratio > 1.35) continue;

      const squareness = 1 - Math.abs(1 - ratio);
      const alt = (el.getAttribute('alt') || el.getAttribute('aria-label') || el.id || '').toLowerCase();
      const qrHint = /qr|otp|2fa|auth|barcode|scan/.test(alt) ? 2 : 0;

      candidates.push({
        x: Math.max(0, rect.left),
        y: Math.max(0, rect.top),
        width: Math.min(vw - Math.max(0, rect.left), rect.width),
        height: Math.min(vh - Math.max(0, rect.top), rect.height),
        dpr,
        priority: qrHint + squareness,
      });
    }

    candidates.sort((a, b) => b.priority - a.priority);
    return candidates.map(({ x, y, width, height, dpr: d }) => ({ x, y, width, height, dpr: d }));
  }

  function escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  chrome.runtime.onMessage.addListener(
    (message: ContentRequest, _sender, sendResponse: (res: ContentResponse) => void) => {
      switch (message.type) {
        case 'GET_QR_CANDIDATES': {
          sendResponse({ ok: true, candidates: findQrCandidates() });
          return false;
        }

        case 'START_REGION_SELECT': {
          startRegionSelect(message.domain);
          sendResponse({ ok: true });
          return false;
        }

        case 'SHOW_TOAST': {
          if (window === window.top) {
            showToast(message.message, { tone: message.tone });
          }
          sendResponse({ ok: true });
          return false;
        }

        case 'REFRESH_PAGE_BINDINGS': {
          void evaluatePage(true);
          sendResponse({ ok: true });
          return false;
        }

        case 'START_FIELD_PICKER': {
          startFieldPicker(message);
          sendResponse({ ok: true });
          return false;
        }

        case 'FILL_ACCOUNT_CODE': {
          let target: ResolvedOtpTarget | null = null;

          const active = document.activeElement;
          if (isEditableOtpInput(active) && isElementVisible(active)) {
            const seg = detectSegmentedGroup(active);
            target = seg
              ? { kind: 'segmented', elements: seg, primary: seg[0] }
              : { kind: 'single', elements: [active], primary: active };
          }

          if (!target && message.binding) {
            const resolved = resolveBinding(message.binding, document);
            if (resolved && !isTargetExcluded(resolved, cachedExcluded, document)) {
              target = resolved;
            }
          }

          if (!target) {
            const heuristic = detectHeuristicOtpTarget(document);
            if (heuristic && !isTargetExcluded(heuristic, cachedExcluded, document)) {
              target = heuristic;
            }
          }

          if (!target) {
            sendResponse({ ok: true, filled: false, reason: 'no_input_found' });
            return false;
          }

          const filled = fillOtpIntoTarget(target, message.code);
          if (!filled) {
            sendResponse({ ok: true, filled: false, reason: 'fill_failed' });
            return false;
          }

          autoFilledInputs.set(target.primary, Date.now());
          markTargetFilled(target, { issuer: message.issuer, label: message.label });
          const binding = createFieldBindingFromElement(
            target.primary,
            location.href,
            message.binding?.autoFill ?? message.autoFillDefault,
          );
          if (window === window.top) {
            showToast(`Filled ${message.issuer || message.label} · field remembered`, {
              tone: 'success',
              durationMs: 2800,
            });
          }
          sendResponse({ ok: true, filled: true, binding });
          return false;
        }

        default:
          return false;
      }
    },
  );

  // Opt-in Browser Agent Mode bridge (Playwright / Chrome DevTools MCP)
  // Strictly same-origin, strictly scoped to accounts already matching this host, NEVER exposes Base32 secrets!
  window.addEventListener('message', async (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data as
      | { source?: string; type?: string; requestId?: string; account?: string }
      | undefined;
    if (!data || data.source !== 'twofang-agent') return;

    await fetchSiteMatches(true);
    if (!cachedSettings.agentMode) {
      window.postMessage(
        {
          source: 'twofang-extension',
          type: 'ERROR',
          requestId: data.requestId,
          ok: false,
          error: 'Browser Agent Mode is disabled in 2fang Settings',
        },
        location.origin,
      );
      return;
    }

    if (data.type === 'STATUS') {
      const detected =
        cachedMatches.some((m) => m.binding && resolveBinding(m.binding, document)) ||
        Boolean(detectHeuristicOtpTarget(document));
      window.postMessage(
        {
          source: 'twofang-extension',
          type: 'STATUS_RESULT',
          requestId: data.requestId,
          ok: true,
          host,
          locked: vaultLocked,
          detectedField: detected,
          accounts: cachedMatches.map((m) => ({
            issuer: m.account.issuer,
            label: m.account.label,
            hasBinding: Boolean(m.binding),
            remaining: m.remaining,
            period: m.period,
          })),
        },
        location.origin,
      );
      return;
    }

    if (data.type === 'FILL') {
      if (vaultLocked) {
        window.postMessage(
          {
            source: 'twofang-extension',
            type: 'FILL_RESULT',
            requestId: data.requestId,
            ok: false,
            filled: false,
            error: '2fang vault is locked',
          },
          location.origin,
        );
        return;
      }

      let chosen = cachedMatches[0];
      if (data.account && cachedMatches.length > 0) {
        const needle = data.account.trim().toLowerCase();
        chosen =
          cachedMatches.find(
            (m) =>
              m.account.label.toLowerCase() === needle ||
              m.account.issuer.toLowerCase() === needle ||
              m.account.label.toLowerCase().includes(needle),
          ) ?? cachedMatches[0];
      }

      if (!chosen) {
        window.postMessage(
          {
            source: 'twofang-extension',
            type: 'FILL_RESULT',
            requestId: data.requestId,
            ok: false,
            filled: false,
            error: `No 2fang account matches ${host}`,
          },
          location.origin,
        );
        return;
      }

      let target: ResolvedOtpTarget | null = null;
      if (chosen.binding) {
        const resolved = resolveBinding(chosen.binding, document);
        if (resolved && !isTargetExcluded(resolved, cachedExcluded, document)) target = resolved;
      }
      if (!target) {
        const active = document.activeElement;
        if (isEditableOtpInput(active) && isElementVisible(active)) {
          const seg = detectSegmentedGroup(active);
          target = seg
            ? { kind: 'segmented', elements: seg, primary: seg[0] }
            : { kind: 'single', elements: [active], primary: active };
        }
      }
      if (!target) {
        const heuristic = detectHeuristicOtpTarget(document);
        if (heuristic && !isTargetExcluded(heuristic, cachedExcluded, document)) {
          target = heuristic;
        }
      }

      if (!target) {
        window.postMessage(
          {
            source: 'twofang-extension',
            type: 'FILL_RESULT',
            requestId: data.requestId,
            ok: false,
            filled: false,
            error: 'No 2FA input field found on page',
          },
          location.origin,
        );
        return;
      }

      const fresh = await sendBg<{ ok: boolean; code?: string }>({
        type: 'GENERATE_CODE',
        accountId: chosen.account.id,
        consumeHotp: true,
      });
      const liveCode = fresh?.ok && fresh.code ? fresh.code : chosen.code;
      const filled = fillOtpIntoTarget(target, liveCode);
      if (filled) {
        autoFilledInputs.set(target.primary, Date.now());
        markTargetFilled(target, chosen.account);
        const binding = createFieldBindingFromElement(
          target.primary,
          location.href,
          chosen.binding?.autoFill ?? cachedSettings.autoFillByDefault,
        );
        await sendBg({
          type: 'SAVE_FIELD_BINDING',
          accountId: chosen.account.id,
          binding,
        });
        renderPill(target, [chosen], true);
      }

      window.postMessage(
        {
          source: 'twofang-extension',
          type: 'FILL_RESULT',
          requestId: data.requestId,
          ok: filled,
          filled,
          issuer: chosen.account.issuer,
          label: chosen.account.label,
        },
        location.origin,
      );
    }
  });

  void evaluatePage(true);
}
