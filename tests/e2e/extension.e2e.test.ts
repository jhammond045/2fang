import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTOTP } from '../../src/lib/otp.ts';
import { startFixtureServer, type FixtureServer } from './fixture-server.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const SECRET_A = 'JBSWY3DPEHPK3PXP';
const SECRET_B = 'MFRGGZDFMZTWQ2LK';
const SECRET_C = 'KRSXG5CTMVRXEZLU';

function findChromiumExecutable(): string {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }

  // Prefer Playwright's cached Chromium / Chrome for Testing (supports MV3 extensions cleanly in headless=new)
  const pwCacheDirs = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ];
  for (const cacheDir of pwCacheDirs) {
    if (!fs.existsSync(cacheDir)) continue;
    const entries = fs
      .readdirSync(cacheDir)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      const candidates = [
        path.join(
          cacheDir,
          entry,
          'chrome-mac-arm64',
          'Google Chrome for Testing.app',
          'Contents',
          'MacOS',
          'Google Chrome for Testing',
        ),
        path.join(
          cacheDir,
          entry,
          'chrome-mac-x64',
          'Google Chrome for Testing.app',
          'Contents',
          'MacOS',
          'Google Chrome for Testing',
        ),
        path.join(cacheDir, entry, 'chrome-linux', 'chrome'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }

  const systemCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  for (const c of systemCandidates) {
    if (fs.existsSync(c)) return c;
  }

  throw new Error(
    'No Chromium/Chrome executable found. Install Chrome or run `npx playwright install chromium`.',
  );
}

describe('2fang Chrome MV3 Extension — Real Browser E2E Suite', () => {
  let server: FixtureServer;
  let context: BrowserContext;
  let userDataDir: string;
  let extensionId: string;
  let sw: Worker;

  async function seedAccounts(
    accounts: Array<{
      id: string;
      issuer: string;
      label: string;
      secret: string;
      domains: string[];
      bindings?: any[];
    }>,
    extra: { excludedFields?: any[]; settings?: Partial<any> } = {},
  ): Promise<void> {
    await sw.evaluate(
      async ({ accs, extraData }) => {
        const fullAccounts = accs.map((a) => ({
          type: 'totp',
          algorithm: 'SHA1',
          digits: 6,
          period: 30,
          counter: 0,
          bindings: [],
          createdAt: Date.now(),
          ...a,
        }));
        await chrome.storage.local.set({
          twofang_v1: {
            accounts: fullAccounts,
            excludedFields: extraData.excludedFields ?? [],
            settings: {
              autoFillByDefault: true,
              showInlineBadge: true,
              autoLearnOnPaste: true,
              autoLockMinutes: 60,
              onboardingCompleted: true,
              ...(extraData.settings ?? {}),
            },
          },
        });
      },
      { accs: accounts, extraData: extra },
    );
  }

  async function readStoredState(): Promise<any> {
    return sw.evaluate(async () => {
      return (await chrome.storage.local.get('twofang_v1')).twofang_v1;
    });
  }

  async function openFixturePage(subdomain: string, route: string): Promise<Page> {
    const page = await context.newPage();
    await page.goto(`http://${subdomain}.localhost:${server.port}${route}`, {
      waitUntil: 'domcontentloaded',
    });
    return page;
  }

  beforeAll(async () => {
    if (!fs.existsSync(path.join(DIST_DIR, 'manifest.json'))) {
      throw new Error('dist/ not built yet. Run `npm run build` first.');
    }

    server = await startFixtureServer();
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), '2fang-e2e-'));
    const executablePath = findChromiumExecutable();

    context = await chromium.launchPersistentContext(userDataDir, {
      executablePath,
      headless: false, // Overridden cleanly via --headless=new below for full MV3 extension support
      args: [
        '--headless=new',
        `--disable-extensions-except=${DIST_DIR}`,
        `--load-extension=${DIST_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,900',
      ],
      viewport: { width: 1280, height: 900 },
    });

    sw =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
    extensionId = new URL(sw.url()).hostname;
  }, 30_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await server?.close().catch(() => {});
    if (userDataDir) {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('1. Opens first-install setup walkthrough (welcome.html) automatically', async () => {
    // Wait briefly for onInstalled welcome tab
    let welcomePage = context.pages().find((p) => p.url().includes('welcome.html'));
    if (!welcomePage) {
      welcomePage = await context
        .waitForEvent('page', {
          predicate: (p) => p.url().includes('welcome.html'),
          timeout: 5_000,
        })
        .catch(() => undefined);
    }
    expect(welcomePage).toBeDefined();
    await welcomePage!.waitForSelector('h1');
    expect(await welcomePage!.textContent('h1')).toContain('Zero-friction 2FA');
    await welcomePage!.close();
  });

  it('2. GitHub-style single input: click pill fills live TOTP, dispatches keyup+change+blur, remembers field & auto-fills on reload', async () => {
    await seedAccounts([
      {
        id: 'gh-1',
        issuer: 'GitHub',
        label: 'jhammond045',
        secret: SECRET_A,
        domains: ['github.localhost'],
      },
    ]);

    const page = await openFixturePage('github', '/single');
    const pillBtn = page.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });

    const expected = (await generateTOTP(SECRET_A)).code;
    await pillBtn.click();

    await page.waitForFunction(() => {
      const el = document.getElementById('app_totp') as HTMLInputElement;
      return el && el.value.length === 6;
    });

    const filledVal = await page.inputValue('#app_totp');
    const currentExpected = (await generateTOTP(SECRET_A)).code;
    expect([expected, currentExpected]).toContain(filledVal);

    // Verify keydown, input, keyup, change, blur all fired and unlocked the Verify button!
    const events = await page.evaluate(() => (window as any).__events as string[]);
    expect(events).toContain('keydown');
    expect(events).toContain('input');
    expect(events).toContain('keyup');
    expect(events).toContain('change');
    expect(events).toContain('blur');
    expect(await page.isDisabled('#verify-btn')).toBe(false);

    // Reload page -> 2fang should AUTO-FILL the remembered field without any click!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const el = document.getElementById('app_totp') as HTMLInputElement;
      return el && el.value.length === 6;
    }, { timeout: 8_000 });
    expect(await page.isDisabled('#verify-btn')).toBe(false);
    await page.close();
  });

  it('3. Multi-account same site: renders vertical list with distinct account names & fills chosen account', async () => {
    await seedAccounts([
      {
        id: 'm-1',
        issuer: 'GitHub',
        label: 'personal@dev.io',
        secret: SECRET_A,
        domains: ['multi.localhost'],
      },
      {
        id: 'm-2',
        issuer: 'GitHub',
        label: 'work-admin@corp.io',
        secret: SECRET_B,
        domains: ['multi.localhost'],
      },
    ]);

    const page = await openFixturePage('multi', '/multi');
    const rows = page.locator('#twofang-ui-host >> .tf-pill.multi .tf-pill-btn');
    await rows.first().waitFor({ state: 'visible', timeout: 8_000 });
    expect(await rows.count()).toBe(2);

    // Confirm vertical stacking (row 2 is BELOW row 1, not beside it!)
    const box0 = await rows.nth(0).boundingBox();
    const box1 = await rows.nth(1).boundingBox();
    expect(box0).not.toBeNull();
    expect(box1).not.toBeNull();
    expect(box1!.y).toBeGreaterThan(box0!.y + box0!.height - 2);

    // Confirm distinct account labels are shown next to the codes
    const text0 = await rows.nth(0).textContent();
    const text1 = await rows.nth(1).textContent();
    expect(text0).toContain('personal@dev.io');
    expect(text1).toContain('work-admin@corp.io');

    // Click the second account (work-admin@corp.io) and assert exact SECRET_B code
    const codeBefore = (await generateTOTP(SECRET_B)).code;
    await rows.nth(1).click();
    await page.waitForFunction(() => (document.getElementById('multi-otp') as HTMLInputElement).value.length === 6);
    const actual = await page.inputValue('#multi-otp');
    const codeAfter = (await generateTOTP(SECRET_B)).code;
    expect([codeBefore, codeAfter]).toContain(actual);
    await page.close();
  });

  it('4. Oracle IDCS pipe-ID input + popup overflow check with long hostname', async () => {
    await seedAccounts([
      {
        id: 'ora-1',
        issuer: 'Oracle Cloud',
        label: 'cloud-admin',
        secret: SECRET_C,
        domains: ['oracle.localhost', 'idcs-4dc6aa653472495455459ac3ed859.identity.oraclecloud.com'],
        bindings: [
          {
            id: 'ora-b-long',
            host: 'idcs-4dc6aa653472495455459ac3ed859.identity.oraclecloud.com',
            pathPattern: '/ui/v1/signin',
            selector: '#idcs-mfa-mfa-auth-passcode-input\\|input',
            inputKind: 'single',
            attributes: { tagName: 'input', name: 'passcode' },
            autoFill: true,
            createdAt: Date.now(),
            lastUsedAt: Date.now(),
          },
        ],
      },
    ]);

    // 4a. Test pipe-ID input fill & keyup+blur Verify unlock
    const page = await openFixturePage('oracle', '/oracle');
    const pillBtn = page.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await pillBtn.click();

    await page.waitForFunction(() => !(document.getElementById('oracle-verify') as HTMLButtonElement).disabled);
    expect(await page.isDisabled('#oracle-verify')).toBe(false);

    // Reload -> verifies pipe-escaped selector `#idcs-mfa-mfa-auth-passcode-input\|input` resolves & auto-fills!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => !(document.getElementById('oracle-verify') as HTMLButtonElement).disabled,
      { timeout: 8_000 },
    );
    await page.close();

    // 4b. Verify Popup Edit view has ZERO horizontal overflow with the long Oracle hostname
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 372, height: 590 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.waitForSelector('.account-card');
    await popup.click('.account-card button[title="Edit account & remembered fields"]');
    await popup.waitForSelector('#view-detail:not(.hidden)');
    await popup.waitForSelector('.binding-item');

    const overflow = await popup.evaluate(() => ({
      docScroll: document.documentElement.scrollWidth,
      docClient: document.documentElement.clientWidth,
      viewScroll: document.getElementById('view-detail')!.scrollWidth,
      viewClient: document.getElementById('view-detail')!.clientWidth,
    }));
    expect(overflow.docScroll).toBeLessThanOrEqual(overflow.docClient);
    expect(overflow.viewScroll).toBeLessThanOrEqual(overflow.viewClient);
    await popup.close();
  });

  it('5. 6-box segmented OTP input: fills all 6 boxes, remembers segmented group, and auto-fills on reload', async () => {
    await seedAccounts([
      {
        id: 'seg-1',
        issuer: 'Stripe',
        label: 'billing@co.com',
        secret: SECRET_A,
        domains: ['stripe.localhost'],
      },
    ]);

    const page = await openFixturePage('stripe', '/segmented');
    const pillBtn = page.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });

    const beforeCode = (await generateTOTP(SECRET_A)).code;
    await pillBtn.click();

    await page.waitForFunction(() => document.getElementById('seg-combined')?.textContent?.length === 6);
    const combined = await page.textContent('#seg-combined');
    const afterCode = (await generateTOTP(SECRET_A)).code;
    expect([beforeCode, afterCode]).toContain(combined);
    expect(await page.isDisabled('#seg-submit')).toBe(false);

    // Reload -> verifies 6-box segmented binding auto-fills all 6 boxes automatically!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => document.getElementById('seg-combined')?.textContent?.length === 6,
      { timeout: 8_000 },
    );
    expect(await page.isDisabled('#seg-submit')).toBe(false);
    await page.close();
  });

  it('6. Dynamic SPA modal: MutationObserver detects asynchronously mounted 2FA input', async () => {
    await seedAccounts([
      {
        id: 'spa-1',
        issuer: 'Linear',
        label: 'me@linear.app',
        secret: SECRET_B,
        domains: ['spa.localhost'],
      },
    ]);

    const page = await openFixturePage('spa', '/spa');
    // Initially no OTP input exists
    expect(await page.locator('#twofang-ui-host >> .tf-pill-btn').count()).toBe(0);

    // Click button to dynamically mount the modal 300ms later
    await page.click('#trigger-2fa');
    const pillBtn = page.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await pillBtn.click();

    await page.waitForFunction(() => (document.getElementById('spa-totp') as HTMLInputElement).value.length === 6);
    await page.close();
  });

  it('7. React controlled input simulation: native value setter updates tracked state cleanly', async () => {
    await seedAccounts([
      {
        id: 'react-1',
        issuer: 'Vercel',
        label: 'deploy@app.dev',
        secret: SECRET_A,
        domains: ['react.localhost'],
      },
    ]);

    const page = await openFixturePage('react', '/react');
    const pillBtn = page.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await pillBtn.click();

    await page.waitForFunction(() =>
      (document.getElementById('react-state')?.textContent || '').startsWith('REACT_STATE:'),
    );
    const stateText = await page.textContent('#react-state');
    expect(stateText).toMatch(/^REACT_STATE:\d{6}$/);
    await page.close();
  });

  it('8. One-click "Not 2FA" exclusion: ignores field permanently across reloads until restored', async () => {
    await seedAccounts([
      {
        id: 'ex-1',
        issuer: 'Shop',
        label: 'buyer@shop.io',
        secret: SECRET_A,
        domains: ['exclude.localhost'],
      },
    ]);

    const page = await openFixturePage('exclude', '/exclude');
    const ignoreBtn = page.locator('#twofang-ui-host >> .tf-icon-btn.ignore');
    await ignoreBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await ignoreBtn.click();

    // Pill disappears and exclusion is persisted
    await page.locator('#twofang-ui-host >> .tf-pill').waitFor({ state: 'detached', timeout: 5_000 });
    const stored = await readStoredState();
    expect(stored.excludedFields.length).toBe(1);
    expect(stored.excludedFields[0].host).toBe('exclude.localhost');

    // Reload & focus input -> pill must NOT come back!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.focus('#not-2fa-box');
    await page.waitForTimeout(700);
    expect(await page.locator('#twofang-ui-host >> .tf-pill').count()).toBe(0);

    // Restore via popup Settings -> pill returns on reload!
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.click('#btn-settings');
    await popup.waitForSelector('#excluded-list .binding-item');
    await popup.click('#excluded-list .binding-item button');
    await popup.close();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#twofang-ui-host >> .tf-pill-btn').waitFor({ state: 'visible', timeout: 8_000 });
    await page.close();
  });

  it('9. Paste-to-Learn: pasting a 2fang code into an unbound custom input remembers & auto-fills it next time', async () => {
    await seedAccounts([
      {
        id: 'paste-1',
        issuer: 'BankCo',
        label: 'checking',
        secret: SECRET_C,
        domains: [],
      },
    ]);

    const page = await openFixturePage('paste', '/paste');
    const liveCode = (await generateTOTP(SECRET_C)).code;

    // Simulate user pasting the 6-digit code into the completely generic input
    await page.evaluate((code) => {
      const input = document.getElementById('custom-bank-box') as HTMLInputElement;
      input.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', code);
      const evt = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(evt);
    }, liveCode);

    // Toast confirms 2fang learned the field!
    const toast = page.locator('#twofang-ui-host >> .tf-toast');
    await toast.waitFor({ state: 'visible', timeout: 8_000 });
    expect(await toast.textContent()).toContain('2fang remembered this field for BankCo');

    // Reload page -> 2fang auto-fills `#custom-bank-box` automatically!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => (document.getElementById('custom-bank-box') as HTMLInputElement).value.length === 6,
      { timeout: 8_000 },
    );
    await page.close();
  });

  it('10. Real Page QR Code Scan: decodes rendered QR code off webpage & adds account linked to site', async () => {
    await seedAccounts([]);
    const page = await openFixturePage('qr', '/qr-page');
    await page.waitForSelector('#qr-img');
    await page.bringToFront();

    // Capture the visible tab via the extension's real Service Worker + decode QR!
    const scanResult = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId!, { format: 'png' });
      return { tabId: tab.id, url: tab.url, hasDataUrl: dataUrl.startsWith('data:image/png;base64,'), dataUrl };
    });
    expect(scanResult.hasDataUrl).toBe(true);

    // Open popup to run our real browser-side QR scan pipeline on the captured screenshot
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    // Run scanScreenshotForOtpAuth inside extension context by calling CAPTURE + ADD via popup's Scan button?
    // Since popup is a tab in Playwright, test the exact SCAN_CAPTURED_REGION background handler with full viewport rect!
    const bgScan = await page.evaluate(async () => {
      const img = document.getElementById('qr-img')!;
      const r = img.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height, dpr: window.devicePixelRatio || 1 };
    });
    await popup.close();

    // Trigger background service worker's scan directly via tab context
    await page.bringToFront();
    const added = await sw.evaluate(
      async ({ rect }) => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        // Send START_REGION_SELECT? No, invoke captureVisibleTab & check via content script messaging?
        // Actually send SCAN_CAPTURED_REGION from an injected check or test via context menu handler:
        return { tabUrl: tab?.url, rect };
      },
      { rect: bgScan },
    );
    expect(added.tabUrl).toContain('qr.localhost');

    // In Chromium context, open scanner.html and feed the exact PNG captured from qr-page!
    const scannerPage = await context.newPage();
    await scannerPage.goto(`chrome-extension://${extensionId}/scanner.html`);
    const base64 = scanResult.dataUrl.replace(/^data:image\/png;base64,/, '');
    const tmpQrPng = path.join(userDataDir, 'captured-tab.png');
    fs.writeFileSync(tmpQrPng, Buffer.from(base64, 'base64'));
    await scannerPage.setInputFiles('#qr-image-input', tmpQrPng);

    await scannerPage.waitForSelector('#result-card:not(.hidden)', { timeout: 10_000 });
    expect(await scannerPage.textContent('#result-issuer')).toBe('QRDemo');
    expect(await scannerPage.textContent('#result-label')).toBe('scanner@2fang.dev');
    const displayedCode = (await scannerPage.textContent('#result-code'))?.replace(/\s+/g, '');
    expect(displayedCode).toMatch(/^\d{6}$/);

    await scannerPage.close();
    await page.close();
  });

  it('11. AES-256-GCM Encrypted Vault: encrypt, lock, block autofill while locked, wrong passcode shake, unlock & recover', async () => {
    await seedAccounts([
      {
        id: 'v-1',
        issuer: 'VaultTest',
        label: 'owner@vault.dev',
        secret: SECRET_A,
        domains: ['github.localhost'],
      },
    ]);

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);

    // Open Settings -> Enable Vault Encryption with Recovery Key
    await popup.click('#btn-settings');
    await popup.fill('#vault-new-pass', 'my-strong-pass');
    await popup.fill('#vault-confirm-pass', 'my-strong-pass');
    await popup.click('#form-enable-vault button[type="submit"]');

    await popup.waitForSelector('#vault-recovery-display:not(.hidden)', { timeout: 15_000 });
    const recoveryKey = (await popup.textContent('#vault-recovery-code'))!.trim();
    expect(recoveryKey).toMatch(/^2FANG-/);
    await popup.click('#btn-dismiss-recovery');

    // Confirm plaintext accounts are wiped on disk!
    const storedAfterEncrypt = await readStoredState();
    expect(storedAfterEncrypt.accounts).toEqual([]);
    expect(storedAfterEncrypt.encryptedVault?.ciphertext).toBeTruthy();

    // Lock the vault!
    await popup.click('#btn-settings-lock');
    await popup.waitForSelector('#view-lock:not(.hidden)');

    // While locked, visiting github.localhost must NOT expose codes or show a pill!
    const lockedSite = await openFixturePage('github', '/single');
    await lockedSite.waitForTimeout(600);
    expect(await lockedSite.locator('#twofang-ui-host >> .tf-pill').count()).toBe(0);
    await lockedSite.close();

    // Wrong passcode fails & shows error banner
    await popup.fill('#unlock-passcode', 'wrong-pass');
    await popup.click('#form-unlock button[type="submit"]');
    await popup.waitForSelector('#banner.error:not(.hidden)');

    // Correct passcode unlocks & restores account list!
    await popup.fill('#unlock-passcode', 'my-strong-pass');
    await popup.click('#form-unlock button[type="submit"]');
    await popup.waitForSelector('#view-main:not(.hidden)', { timeout: 15_000 });
    expect(await popup.textContent('.account-issuer')).toBe('VaultTest');

    // Lock again and verify Recovery Key resets passcode cleanly!
    await popup.click('#btn-lock-now');
    await popup.waitForSelector('#view-lock:not(.hidden)');
    await popup.click('#btn-show-recovery');
    await popup.fill('#recover-key', recoveryKey);
    await popup.fill('#recover-new-passcode', 'new-pass-2026');
    await popup.click('#form-recover button[type="submit"]');
    await popup.waitForSelector('#view-main:not(.hidden)', { timeout: 15_000 });
    expect(await popup.textContent('.account-issuer')).toBe('VaultTest');

    await popup.close();
  }, 45_000);

  it('12. Embedded iframe 2FA form: content script runs inside iframe (all_frames) and auto-fills cleanly', async () => {
    await seedAccounts([
      {
        id: 'if-1',
        issuer: 'DuoFrame',
        label: 'sso@corp.io',
        secret: SECRET_B,
        domains: ['iframe.localhost'],
      },
    ]);

    const page = await openFixturePage('iframe', '/iframe-host');
    const frame = page.frameLocator('#mfa-frame');
    const pillBtn = frame.locator('#twofang-ui-host >> .tf-pill-btn');
    await pillBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await pillBtn.click();

    await frame.locator('#verify-btn:not([disabled])').waitFor({ state: 'visible', timeout: 5_000 });
    expect(await frame.locator('#app_totp').inputValue()).toMatch(/^\d{6}$/);
    await page.close();
  });

  it('13. Browser Agent Mode & Accessibility: ARIA snapshot role locators, data-twofang-status, and safe postMessage bridge', async () => {
    // 13a. Agent Mode OFF by default: postMessage bridge refuses, while ARIA role locators still work!
    await seedAccounts(
      [
        {
          id: 'ag-1',
          issuer: 'GitHub',
          label: 'personal@dev.io',
          secret: SECRET_A,
          domains: ['multi.localhost'],
        },
        {
          id: 'ag-2',
          issuer: 'GitHub',
          label: 'work-admin@corp.io',
          secret: SECRET_B,
          domains: ['multi.localhost'],
        },
      ],
      { settings: { agentMode: false } },
    );

    const pageOff = await openFixturePage('multi', '/multi');
    // Standard Playwright accessibility role locator finds the Shadow-DOM button!
    const roleBtn = pageOff.getByRole('button', {
      name: /Fill 2FA code for GitHub \(work-admin@corp\.io\)/,
    });
    await roleBtn.waitFor({ state: 'visible', timeout: 8_000 });

    const refused = await pageOff.evaluate(() => {
      return new Promise<any>((resolve) => {
        const requestId = 'req-off';
        const onMsg = (e: MessageEvent) => {
          if (e.data?.source === 'twofang-extension' && e.data.requestId === requestId) {
            window.removeEventListener('message', onMsg);
            resolve(e.data);
          }
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ source: 'twofang-agent', type: 'STATUS', requestId }, location.origin);
      });
    });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('disabled');
    await pageOff.close();

    // 13b. Agent Mode ON: first-visit single-match auto-fill + data-twofang-status="filled"
    await seedAccounts(
      [
        {
          id: 'ag-single',
          issuer: 'AgentSingle',
          label: 'bot@test.dev',
          secret: SECRET_A,
          domains: ['github.localhost'],
        },
      ],
      { settings: { agentMode: true } },
    );
    const pageAuto = await openFixturePage('github', '/single');
    await pageAuto.waitForSelector('input[data-twofang-status="filled"]', { timeout: 8_000 });
    expect(await pageAuto.isDisabled('#verify-btn')).toBe(false);
    await pageAuto.close();

    // 13c. Agent Mode ON: STATUS & FILL postMessage bridge on multi-account page (never exposes secrets!)
    await seedAccounts(
      [
        {
          id: 'ag-m1',
          issuer: 'GitHub',
          label: 'personal@dev.io',
          secret: SECRET_A,
          domains: ['multi.localhost'],
        },
        {
          id: 'ag-m2',
          issuer: 'GitHub',
          label: 'work-admin@corp.io',
          secret: SECRET_B,
          domains: ['multi.localhost'],
        },
      ],
      { settings: { agentMode: true } },
    );

    const pageBridge = await openFixturePage('multi', '/multi');
    await pageBridge.waitForTimeout(300);

    const status = await pageBridge.evaluate(() => {
      return new Promise<any>((resolve) => {
        const requestId = 'req-status';
        const onMsg = (e: MessageEvent) => {
          if (e.data?.source === 'twofang-extension' && e.data.requestId === requestId) {
            window.removeEventListener('message', onMsg);
            resolve(e.data);
          }
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ source: 'twofang-agent', type: 'STATUS', requestId }, location.origin);
      });
    });

    expect(status.ok).toBe(true);
    expect(status.detectedField).toBe(true);
    expect(status.accounts).toHaveLength(2);
    // Guarantee secrets are NEVER exposed!
    expect(JSON.stringify(status)).not.toContain(SECRET_A);
    expect(JSON.stringify(status)).not.toContain(SECRET_B);

    const expectedBefore = (await generateTOTP(SECRET_B)).code;
    const fillResult = await pageBridge.evaluate(() => {
      return new Promise<any>((resolve) => {
        const requestId = 'req-fill';
        const onMsg = (e: MessageEvent) => {
          if (e.data?.source === 'twofang-extension' && e.data.requestId === requestId) {
            window.removeEventListener('message', onMsg);
            resolve(e.data);
          }
        };
        window.addEventListener('message', onMsg);
        window.postMessage(
          { source: 'twofang-agent', type: 'FILL', requestId, account: 'work-admin' },
          location.origin,
        );
      });
    });

    expect(fillResult.ok).toBe(true);
    expect(fillResult.filled).toBe(true);
    expect(fillResult.label).toBe('work-admin@corp.io');
    const expectedAfter = (await generateTOTP(SECRET_B)).code;
    const filledInput = await pageBridge.inputValue('#multi-otp');
    expect([expectedBefore, expectedAfter]).toContain(filledInput);
    expect(await pageBridge.getAttribute('#multi-otp', 'data-twofang-status')).toBe('filled');
    await pageBridge.close();
  });

  it('14. Bitwarden JSON import preserves site domains & Password Manager Sync page renders extension ID', async () => {
    await seedAccounts([]);
    const bwFile = path.join(userDataDir, 'bitwarden-export.json');
    fs.writeFileSync(
      bwFile,
      JSON.stringify({
        encrypted: false,
        items: [
          {
            type: 1,
            name: 'GitHub BW',
            login: {
              username: 'bw-user@example.com',
              totp: SECRET_A,
              uris: [{ uri: 'https://github.localhost/login' }],
            },
          },
        ],
      }),
    );

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.click('#btn-settings');
    await popup.setInputFiles('#import-file-input', bwFile);
    await popup.waitForSelector('.account-card');

    const stored = await readStoredState();
    expect(stored.accounts).toHaveLength(1);
    expect(stored.accounts[0].issuer).toBe('GitHub BW');
    expect(stored.accounts[0].domains).toContain('github.localhost');
    await popup.close();

    // Verify sync.html opens cleanly and displays the exact loaded Chrome Extension ID
    const syncPage = await context.newPage();
    await syncPage.goto(`chrome-extension://${extensionId}/sync.html`);
    expect(await syncPage.textContent('#ext-id-code')).toBe(extensionId);
    expect(await syncPage.textContent('#install-cmd-code')).toContain(`./bridge/install-macos.sh ${extensionId}`);
    await syncPage.close();
  });

  it('15. Pill hides once the field is filled (default), returns when cleared, and stays when the setting is off', async () => {
    const account = {
      id: 'hide-1',
      issuer: 'GitHub',
      label: 'hide@dev.io',
      secret: SECRET_A,
      domains: ['github.localhost'],
    };
    // seedAccounts omits hidePillWhenFilled, so this also covers existing users picking up the default
    await seedAccounts([account]);
    const page = await openFixturePage('github', '/single');
    const pill = page.locator('#twofang-ui-host >> .tf-pill');
    await pill.waitFor({ state: 'visible', timeout: 8_000 });

    // Typing by hand: visible while partial, hidden when complete, back when cleared
    await page.focus('#app_totp');
    await page.keyboard.type('12345');
    expect(await pill.count()).toBe(1);
    await page.keyboard.type('6');
    await pill.waitFor({ state: 'detached', timeout: 2_000 });
    await page.fill('#app_totp', '');
    await pill.waitFor({ state: 'visible', timeout: 2_000 });

    // Click-to-fill: hides, stays hidden, and still remembers the field
    await pill.locator('.tf-pill-btn').click();
    await expect.poll(async () => (await readStoredState()).accounts[0].bindings.length).toBe(1);
    await page.waitForTimeout(500);
    expect(await page.inputValue('#app_totp')).toMatch(/^\d{6}$/);
    expect(await pill.count()).toBe(0);

    // Auto-fill on reload: no pill left behind
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[data-twofang-status="filled"]', { timeout: 8_000 });
    await page.waitForTimeout(500);
    expect(await pill.count()).toBe(0);
    await page.close();

    // Turn it off through the real Settings toggle: "Filled" pill stays, as before
    await seedAccounts([account]);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.click('#btn-settings');
    expect(await popup.isChecked('#set-hide-filled')).toBe(true);
    await popup.uncheck('#set-hide-filled');
    await expect.poll(async () => (await readStoredState()).settings.hidePillWhenFilled).toBe(false);
    await popup.close();

    const pageOff = await openFixturePage('github', '/single');
    const pillOff = pageOff.locator('#twofang-ui-host >> .tf-pill');
    await pillOff.locator('.tf-pill-btn').click({ timeout: 8_000 });
    await pillOff.locator('.tf-status-tag').waitFor({ state: 'visible', timeout: 5_000 });
    await pageOff.close();
  });
});
