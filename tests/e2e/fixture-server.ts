import http from 'node:http';
import QRCode from 'qrcode';

export interface FixtureServer {
  port: number;
  qrOtpAuthUri: string;
  close: () => Promise<void>;
}

const SHARED_STYLE = `
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0f131a; color: #f3f5f8; padding: 48px; }
  .box { max-width: 460px; margin: 0 auto; background: #161c28; border: 1px solid #2b3446; border-radius: 12px; padding: 24px; }
  input { font-size: 18px; padding: 10px 12px; border-radius: 8px; border: 1px solid #3c4860; background: #0b0e14; color: #fff; width: 100%; box-sizing: border-box; }
  button { margin-top: 14px; padding: 10px 16px; border-radius: 8px; border: none; background: #10b981; color: #fff; font-weight: 700; cursor: pointer; }
  button:disabled { opacity: 0.4; cursor: not-allowed; }
  .seg { display: flex; gap: 8px; }
  .seg input { width: 46px; height: 52px; text-align: center; font-size: 22px; }
`;

export async function startFixtureServer(): Promise<FixtureServer> {
  const qrOtpAuthUri =
    'otpauth://totp/QRDemo:scanner%402fang.dev?secret=JBSWY3DPEHPK3PXP&issuer=QRDemo';
  const qrDataUrl = await QRCode.toDataURL(qrOtpAuthUri, {
    width: 260,
    margin: 2,
    errorCorrectionLevel: 'M',
  });

  const server = http.createServer((req, res) => {
    const path = (req.url || '/').split('?')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

    if (path === '/single') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>GitHub-Style 2FA</h1>
          <label for="app_totp">Authentication code</label>
          <input id="app_totp" name="app_otp" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="XXXXXX" />
          <button id="verify-btn" disabled>Verify</button>
          <pre id="event-log"></pre>
        </div>
        <script>
          const input = document.getElementById('app_totp');
          const btn = document.getElementById('verify-btn');
          const log = document.getElementById('event-log');
          window.__events = [];
          for (const evt of ['keydown', 'beforeinput', 'input', 'keyup', 'change', 'focusout', 'blur']) {
            input.addEventListener(evt, () => {
              window.__events.push(evt);
              log.textContent = window.__events.join(',');
              const hasKeyup = window.__events.includes('keyup');
              const hasChange = window.__events.includes('change');
              const hasBlur = window.__events.includes('blur');
              btn.disabled = !(input.value.length === 6 && hasKeyup && hasChange && hasBlur);
            });
          }
        </script>
      </body></html>`);
      return;
    }

    if (path === '/multi') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Multi-Account Site 2FA</h1>
          <input id="multi-otp" name="otp" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="Enter 6-digit code" />
          <div id="multi-val"></div>
        </div>
        <script>
          const el = document.getElementById('multi-otp');
          el.addEventListener('input', () => {
            document.getElementById('multi-val').textContent = el.value;
          });
        </script>
      </body></html>`);
      return;
    }

    if (path === '/oracle') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Oracle IDCS / JET Pipe-ID 2FA</h1>
          <div class="oj-text-field-container">
            <input id="idcs-mfa-mfa-auth-passcode-input|input" name="passcode" type="text" inputmode="numeric" placeholder="Passcode" />
          </div>
          <button id="oracle-verify" disabled>Verify</button>
        </div>
        <script>
          const el = document.getElementById('idcs-mfa-mfa-auth-passcode-input|input');
          const btn = document.getElementById('oracle-verify');
          let sawKeyup = false;
          let sawBlur = false;
          el.addEventListener('keyup', () => { sawKeyup = true; check(); });
          el.addEventListener('blur', () => { sawBlur = true; check(); });
          el.addEventListener('change', () => { check(); });
          function check() {
            btn.disabled = !(/^[0-9]{6}$/.test(el.value) && sawKeyup && sawBlur);
          }
        </script>
      </body></html>`);
      return;
    }

    if (path === '/segmented') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>6-Box Segmented OTP</h1>
          <div class="seg" data-testid="otp-boxes">
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 1" />
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 2" />
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 3" />
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 4" />
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 5" />
            <input type="text" maxlength="1" inputmode="numeric" aria-label="Digit 6" />
          </div>
          <div id="seg-combined"></div>
          <button id="seg-submit" disabled>Continue</button>
        </div>
        <script>
          const boxes = Array.from(document.querySelectorAll('.seg input'));
          const combined = document.getElementById('seg-combined');
          const submit = document.getElementById('seg-submit');
          window.__segEvents = 0;
          boxes.forEach((box, idx) => {
            box.addEventListener('input', () => {
              window.__segEvents += 1;
              const code = boxes.map((b) => b.value).join('');
              combined.textContent = code;
              submit.disabled = code.length !== 6;
              if (box.value && boxes[idx + 1]) boxes[idx + 1].focus();
            });
          });
        </script>
      </body></html>`);
      return;
    }

    if (path === '/spa') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Dynamic SPA Login</h1>
          <button id="trigger-2fa" type="button">Sign In → Show 2FA Modal</button>
          <div id="modal-root" style="margin-top: 16px"></div>
        </div>
        <script>
          document.getElementById('trigger-2fa').addEventListener('click', () => {
            setTimeout(() => {
              document.getElementById('modal-root').innerHTML =
                '<div class="modal"><input id="spa-totp" name="spa_otp" type="text" autocomplete="one-time-code" inputmode="numeric" maxlength="6" placeholder="Modal 2FA code" /></div>';
            }, 300);
          });
        </script>
      </body></html>`);
      return;
    }

    if (path === '/react') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>React Controlled Input Simulation</h1>
          <input id="react-otp" name="two_factor_code" type="text" autocomplete="one-time-code" maxlength="6" />
          <div id="react-state"></div>
        </div>
        <script>
          // Simulate React's instance-level value tracker: direct input.value = x is ignored unless native setter + input event fire!
          const input = document.getElementById('react-otp');
          const stateEl = document.getElementById('react-state');
          const nativeDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
          let trackedValue = '';
          Object.defineProperty(input, 'value', {
            configurable: true,
            get() { return nativeDescriptor.get.call(this); },
            set(v) {
              trackedValue = v; // React's tracker updates on direct assignment so change looks like a no-op!
              nativeDescriptor.set.call(this, v);
            },
          });
          input.addEventListener('input', () => {
            const current = nativeDescriptor.get.call(input);
            if (current !== trackedValue) {
              trackedValue = current;
              stateEl.textContent = 'REACT_STATE:' + current;
            }
          });
        </script>
      </body></html>`);
      return;
    }

    if (path === '/exclude') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Wrong Input / Exclusion Test</h1>
          <input id="not-2fa-box" name="verification_code" type="text" inputmode="numeric" maxlength="6" placeholder="Not actually a 2FA code" />
        </div>
      </body></html>`);
      return;
    }

    if (path === '/paste') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Paste-to-Learn Custom Input</h1>
          <input id="custom-bank-box" name="xyz_field" type="text" placeholder="Enter value" />
        </div>
      </body></html>`);
      return;
    }

    if (path === '/iframe-host') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box">
          <h1>Embedded Iframe 2FA Host</h1>
          <iframe id="mfa-frame" src="/single" style="width:100%;height:340px;border:1px solid #334155;border-radius:10px"></iframe>
        </div>
      </body></html>`);
      return;
    }

    if (path === '/qr-page') {
      res.end(`<!doctype html><html><head><style>${SHARED_STYLE}</style></head><body>
        <div class="box" style="text-align:center">
          <h1>Setup 2FA via QR Code</h1>
          <p>Scan this QR code with 2fang:</p>
          <img id="qr-img" src="${qrDataUrl}" alt="2FA QR Code" width="260" height="260" style="background:#fff;border-radius:10px;padding:8px" />
        </div>
      </body></html>`);
      return;
    }

    res.end('<!doctype html><html><body>OK</body></html>');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind fixture server');
  }

  return {
    port: address.port,
    qrOtpAuthUri,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
