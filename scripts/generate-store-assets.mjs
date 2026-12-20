import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'release', 'cws-assets');

const FANG_MARK = `
  <rect x="0" y="0" width="64" height="64" rx="15" fill="#161b24" stroke="#2d3446" stroke-width="2"/>
  <path d="M15 15C15 13.9 15.9 13 17 13H29V32L21.5 51C21.05 52.1 19.45 52.1 19 51L15 39V15Z" fill="#FFFFFF"/>
  <path d="M35 13H47C48.1 13 49 13.9 49 15V39L45 51C44.55 52.1 42.95 52.1 42.5 51L35 32V13Z" fill="#34D399"/>
`;

// Pure-Node CRC32 + 24-bit RGB PNG encoder (Chrome Web Store requires screenshots/promos WITHOUT alpha channel)
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodeRgb24Png(rgbaPixels, width, height) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * stride;
    raw[rowOut] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      const dst = rowOut + 1 + x * 3;
      raw[dst] = rgbaPixels[src];
      raw[dst + 1] = rgbaPixels[src + 1];
      raw[dst + 2] = rgbaPixels[src + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type 2 = Truecolor RGB (no alpha)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderSvgToRgb24Png(svg, width) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    background: '#0b0e14',
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Helvetica Neue',
    },
  });
  const rendered = resvg.render();
  return encodeRgb24Png(rendered.pixels, rendered.width, rendered.height);
}

const SCREENSHOT_1_AUTOFILL = `
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <defs>
    <radialGradient id="glow1" cx="24%" cy="22%" r="55%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0b0e14" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="cardBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#151b26"/>
      <stop offset="100%" stop-color="#10151e"/>
    </linearGradient>
  </defs>
  <rect width="1280" height="800" fill="#0b0e14"/>
  <rect width="1280" height="800" fill="url(#glow1)"/>

  <!-- Left Copy Column -->
  <g transform="translate(82, 118)">
    <g transform="scale(0.88)">${FANG_MARK}</g>
    <text x="76" y="42" fill="#f3f5f8" font-family="Helvetica Neue, Arial, sans-serif" font-size="34" font-weight="700">2fang</text>
    <rect x="190" y="16" width="122" height="30" rx="15" fill="#10b981" fill-opacity="0.16" stroke="#34d399" stroke-opacity="0.4"/>
    <text x="251" y="36" text-anchor="middle" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">ZERO FRICTION</text>

    <text x="0" y="142" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="54" font-weight="700">Remembered fields.</text>
    <text x="0" y="206" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="54" font-weight="700">Instant 2FA fill.</text>

    <text x="0" y="264" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="19.5">2fang remembers your site and exact DOM input —</text>
    <text x="0" y="294" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="19.5">single box or 6-box segmented — and fills it next time.</text>

    <!-- Feature Pills -->
    <g transform="translate(0, 354)">
      <rect x="0" y="0" width="440" height="54" rx="12" fill="#141923" stroke="#ffffff" stroke-opacity="0.09"/>
      <text x="22" y="33" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="700">✓</text>
      <text x="50" y="33" fill="#e2e8f0" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="600">Vertical multi-account picker for same site</text>

      <rect x="0" y="68" width="440" height="54" rx="12" fill="#141923" stroke="#ffffff" stroke-opacity="0.09"/>
      <text x="22" y="101" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="700">✓</text>
      <text x="50" y="101" fill="#e2e8f0" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="600">Fires keyup, change &amp; blur for any JS form</text>

      <rect x="0" y="136" width="440" height="54" rx="12" fill="#141923" stroke="#ffffff" stroke-opacity="0.09"/>
      <text x="22" y="169" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="700">✓</text>
      <text x="50" y="169" fill="#e2e8f0" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="600">1-click "Not 2FA" field exclusions</text>
    </g>
  </g>

  <!-- Right Browser + Vertical Multi-Account Mockup -->
  <g transform="translate(620, 108)">
    <rect x="0" y="0" width="580" height="584" rx="20" fill="url(#cardBg)" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1.5"/>
    <!-- Chrome bar -->
    <rect x="0" y="0" width="580" height="48" rx="20" fill="#0e121a"/>
    <rect x="0" y="28" width="580" height="20" fill="#0e121a"/>
    <circle cx="24" cy="24" r="6" fill="#ef4444"/>
    <circle cx="44" cy="24" r="6" fill="#f59e0b"/>
    <circle cx="64" cy="24" r="6" fill="#10b981"/>
    <rect x="92" y="10" width="380" height="28" rx="8" fill="#161c28"/>
    <text x="110" y="29" fill="#94a0b3" font-family="Menlo, monospace" font-size="13">github.com/sessions/two-factor/app</text>

    <!-- Form area -->
    <text x="64" y="114" fill="#f8fafc" font-family="Helvetica Neue, Arial, sans-serif" font-size="24" font-weight="700">Two-factor authentication</text>
    <text x="64" y="144" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="15">Enter the 6-digit code from your authenticator app.</text>

    <!-- Active OTP Input -->
    <rect x="64" y="168" width="452" height="64" rx="12" fill="#0b0e14" stroke="#3b82f6" stroke-width="2.5"/>
    <text x="290" y="210" text-anchor="middle" fill="#64748b" font-family="Menlo, monospace" font-size="28" letter-spacing="6">XXXXXX</text>

    <!-- 2fang Vertical Multi-Account Floating Pill -->
    <g transform="translate(64, 246)">
      <rect x="0" y="0" width="452" height="222" rx="16" fill="#111318" stroke="#ffffff" stroke-opacity="0.15" stroke-width="1.5"/>
      <!-- Pill header -->
      <g transform="translate(16, 14) scale(0.36)">${FANG_MARK}</g>
      <text x="48" y="31" fill="#9ca3af" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">GitHub · 2 accounts</text>
      <rect x="334" y="13" width="76" height="26" rx="7" fill="#ef4444" fill-opacity="0.14"/>
      <text x="372" y="30" text-anchor="middle" fill="#fca5a5" font-family="Helvetica Neue, Arial, sans-serif" font-size="12" font-weight="700">Not 2FA</text>
      <text x="426" y="31" fill="#9ca3af" font-family="Helvetica Neue, Arial, sans-serif" font-size="15">✕</text>

      <!-- Account Row 1 -->
      <rect x="14" y="52" width="424" height="70" rx="11" fill="#065f46" fill-opacity="0.45" stroke="#34d399" stroke-width="1.5"/>
      <text x="32" y="95" fill="#34d399" font-family="Menlo, monospace" font-size="24" font-weight="700">640 562</text>
      <text x="166" y="88" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="700">jhammond045</text>
      <text x="166" y="108" fill="#a7f3d0" font-family="Helvetica Neue, Arial, sans-serif" font-size="12">Personal · click to fill</text>
      <text x="418" y="94" text-anchor="end" fill="#a7f3d0" font-family="Menlo, monospace" font-size="15" font-weight="700">18s</text>

      <!-- Account Row 2 -->
      <rect x="14" y="134" width="424" height="70" rx="11" fill="#1a202c" stroke="#34d399" stroke-opacity="0.32" stroke-width="1"/>
      <text x="32" y="177" fill="#34d399" font-family="Menlo, monospace" font-size="24" font-weight="700">650 419</text>
      <text x="166" y="170" fill="#e5e7eb" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="600">work-admin</text>
      <text x="166" y="190" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="12">GitHub Enterprise</text>
      <text x="418" y="176" text-anchor="end" fill="#9ca3af" font-family="Menlo, monospace" font-size="15" font-weight="700">18s</text>
    </g>

    <!-- Verify button below -->
    <rect x="64" y="492" width="452" height="50" rx="10" fill="#10b981"/>
    <text x="290" y="523" text-anchor="middle" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="700">Verify</text>
  </g>
</svg>`;

const SCREENSHOT_2_QR = `
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <defs>
    <radialGradient id="glow2" cx="72%" cy="30%" r="55%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0b0e14" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="800" fill="#0b0e14"/>
  <rect width="1280" height="800" fill="url(#glow2)"/>

  <g transform="translate(82, 126)">
    <g transform="scale(0.88)">${FANG_MARK}</g>
    <text x="76" y="42" fill="#f3f5f8" font-family="Helvetica Neue, Arial, sans-serif" font-size="34" font-weight="700">2fang</text>

    <text x="0" y="142" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="52" font-weight="700">Scan QR codes</text>
    <text x="0" y="204" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="52" font-weight="700">in a single click.</text>

    <text x="0" y="266" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="22">Scan directly off any webpage — img, canvas, or SVG —</text>
    <text x="0" y="298" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="22">or open the dedicated device camera scanner.</text>

    <g transform="translate(0, 356)">
      <rect x="0" y="0" width="460" height="72" rx="14" fill="#141923" stroke="#34d399" stroke-opacity="0.35"/>
      <text x="24" y="32" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="700">Page QR Scan (Alt+Shift+Q)</text>
      <text x="24" y="55" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="15">Auto-detects QRs &amp; links them to the current site</text>

      <rect x="0" y="90" width="460" height="72" rx="14" fill="#141923" stroke="#ffffff" stroke-opacity="0.1"/>
      <text x="24" y="122" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="18" font-weight="700">Device Camera + Image Upload</text>
      <text x="24" y="145" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="15">Scan off another monitor or phone without closing</text>
    </g>
  </g>

  <!-- Right QR Reticle Visual -->
  <g transform="translate(650, 118)">
    <rect x="0" y="0" width="540" height="564" rx="22" fill="#141923" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1.5"/>
    <text x="270" y="54" text-anchor="middle" fill="#f8fafc" font-family="Helvetica Neue, Arial, sans-serif" font-size="20" font-weight="700">Scan 2FA QR Code</text>
    <text x="270" y="80" text-anchor="middle" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="14">Linked automatically to github.com</text>

    <!-- Viewfinder box -->
    <rect x="70" y="106" width="400" height="330" rx="18" fill="#090c12" stroke="#ffffff" stroke-opacity="0.1"/>
    <!-- Stylized QR graphic inside viewfinder -->
    <g transform="translate(175, 166)" fill="#e2e8f0">
      <rect x="0" y="0" width="56" height="56" rx="6" fill="none" stroke="#f8fafc" stroke-width="8"/>
      <rect x="16" y="16" width="24" height="24" rx="3"/>
      <rect x="134" y="0" width="56" height="56" rx="6" fill="none" stroke="#f8fafc" stroke-width="8"/>
      <rect x="150" y="16" width="24" height="24" rx="3"/>
      <rect x="0" y="134" width="56" height="56" rx="6" fill="none" stroke="#f8fafc" stroke-width="8"/>
      <rect x="16" y="150" width="24" height="24" rx="3"/>
      <!-- Data modules -->
      <rect x="76" y="10" width="14" height="14" rx="2"/>
      <rect x="98" y="10" width="14" height="14" rx="2"/>
      <rect x="76" y="34" width="14" height="14" rx="2"/>
      <rect x="98" y="56" width="14" height="14" rx="2"/>
      <rect x="10" y="76" width="14" height="14" rx="2"/>
      <rect x="34" y="98" width="14" height="14" rx="2"/>
      <rect x="76" y="78" width="36" height="36" rx="5" fill="#34d399"/>
      <rect x="134" y="80" width="16" height="16" rx="2"/>
      <rect x="162" y="80" width="28" height="16" rx="2"/>
      <rect x="134" y="110" width="28" height="16" rx="2"/>
      <rect x="80" y="138" width="24" height="16" rx="2"/>
      <rect x="116" y="138" width="16" height="48" rx="2"/>
      <rect x="148" y="148" width="42" height="16" rx="2"/>
      <rect x="148" y="174" width="24" height="16" rx="2"/>
    </g>
    <!-- Reticle corners -->
    <path d="M128 164 V134 H158" fill="none" stroke="#34d399" stroke-width="5" stroke-linecap="round"/>
    <path d="M412 164 V134 H382" fill="none" stroke="#34d399" stroke-width="5" stroke-linecap="round"/>
    <path d="M128 378 V408 H158" fill="none" stroke="#34d399" stroke-width="5" stroke-linecap="round"/>
    <path d="M412 378 V408 H382" fill="none" stroke="#34d399" stroke-width="5" stroke-linecap="round"/>
    <!-- Laser scan line -->
    <rect x="128" y="268" width="284" height="3" rx="1.5" fill="#34d399"/>

    <!-- Toast banner at bottom -->
    <rect x="70" y="464" width="400" height="62" rx="12" fill="#10b981" fill-opacity="0.16" stroke="#34d399" stroke-opacity="0.45"/>
    <text x="270" y="492" text-anchor="middle" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="16" font-weight="700">✓ Added GitHub (jhammond045)</text>
    <text x="270" y="514" text-anchor="middle" fill="#a7f3d0" font-family="Menlo, monospace" font-size="14">Live code: 482 913 · ready to auto-fill</text>
  </g>
</svg>`;

const SCREENSHOT_3_VAULT = `
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <defs>
    <radialGradient id="glow3" cx="50%" cy="15%" r="60%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.2"/>
      <stop offset="100%" stop-color="#0b0e14" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="800" fill="#0b0e14"/>
  <rect width="1280" height="800" fill="url(#glow3)"/>

  <g transform="translate(82, 86)">
    <g transform="scale(0.8)">${FANG_MARK}</g>
    <text x="68" y="38" fill="#f3f5f8" font-family="Helvetica Neue, Arial, sans-serif" font-size="30" font-weight="700">2fang</text>
    <text x="0" y="114" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="48" font-weight="700">100% local security &amp; portable backups.</text>
    <text x="0" y="152" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="21">Zero servers. Zero tracking. Optional AES-256-GCM encryption + plain-text .txt import/export.</text>
  </g>

  <!-- Left Card: AES-256-GCM Vault -->
  <g transform="translate(82, 290)">
    <rect x="0" y="0" width="535" height="420" rx="20" fill="#141923" stroke="#34d399" stroke-opacity="0.35" stroke-width="1.5"/>
    <rect x="30" y="28" width="150" height="28" rx="14" fill="#10b981" fill-opacity="0.16"/>
    <text x="105" y="47" text-anchor="middle" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="13" font-weight="700">AES-256-GCM VAULT</text>

    <text x="30" y="96" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="28" font-weight="700">Passcode + Recovery Key</text>
    <text x="30" y="128" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="16">Encrypt all 2FA secrets on disk with PBKDF2-SHA256</text>
    <text x="30" y="152" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="16">(600,000 iterations) and RAM-only session unlock.</text>

    <rect x="30" y="188" width="475" height="94" rx="12" fill="#0b0e14" stroke="#34d399" stroke-opacity="0.35"/>
    <text x="48" y="218" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="13" font-weight="700">ONE-TIME RECOVERY KEY</text>
    <text x="48" y="254" fill="#34d399" font-family="Menlo, monospace" font-size="17" font-weight="700">2FANG-K7QP-9M2X-V4RT-N8WC-B3YJ</text>

    <rect x="30" y="308" width="228" height="46" rx="10" fill="#1b2230" stroke="#ffffff" stroke-opacity="0.12"/>
    <text x="144" y="337" text-anchor="middle" fill="#e2e8f0" font-family="Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="600">Auto-lock: 1 hour</text>

    <rect x="276" y="308" width="229" height="46" rx="10" fill="#10b981"/>
    <text x="390" y="337" text-anchor="middle" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="700">Lock Vault Now</text>
  </g>

  <!-- Right Card: Plain-text .txt Import/Export -->
  <g transform="translate(658, 290)">
    <rect x="0" y="0" width="540" height="420" rx="20" fill="#141923" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1.5"/>
    <rect x="30" y="28" width="166" height="28" rx="14" fill="#3b82f6" fill-opacity="0.16"/>
    <text x="113" y="47" text-anchor="middle" fill="#60a5fa" font-family="Helvetica Neue, Arial, sans-serif" font-size="13" font-weight="700">PORTABLE .TXT BACKUP</text>

    <text x="30" y="96" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="28" font-weight="700">Standard otpauth:// URIs</text>
    <text x="30" y="128" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="16">One URI per line. Drag-and-drop import with smart</text>
    <text x="30" y="152" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="16">deduplication, and 1-click export anytime.</text>

    <rect x="30" y="188" width="480" height="118" rx="12" fill="#090c12" stroke="#ffffff" stroke-opacity="0.1"/>
    <text x="48" y="220" fill="#a7f3d0" font-family="Menlo, monospace" font-size="13">otpauth://totp/GitHub:jhammond045?secret=JBSW...</text>
    <text x="48" y="248" fill="#a7f3d0" font-family="Menlo, monospace" font-size="13">otpauth://totp/AWS:prod-admin?secret=MFRGGZ...</text>
    <text x="48" y="276" fill="#a7f3d0" font-family="Menlo, monospace" font-size="13">otpauth://totp/Oracle:cloud?secret=KRSXG5CT...</text>

    <rect x="30" y="330" width="230" height="48" rx="10" fill="#1b2230" stroke="#ffffff" stroke-opacity="0.14"/>
    <text x="145" y="360" text-anchor="middle" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="600">Import .txt</text>

    <rect x="280" y="330" width="230" height="48" rx="10" fill="#10b981"/>
    <text x="395" y="360" text-anchor="middle" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="15" font-weight="700">Export .txt</text>
  </g>
</svg>`;

const PROMO_SMALL = `
<svg xmlns="http://www.w3.org/2000/svg" width="440" height="280" viewBox="0 0 440 280">
  <defs>
    <radialGradient id="pg1" cx="25%" cy="20%" r="75%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#0b0e14" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="440" height="280" fill="#0b0e14"/>
  <rect width="440" height="280" fill="url(#pg1)"/>
  <g transform="translate(36, 44)">
    <g transform="scale(0.95)">${FANG_MARK}</g>
    <text x="76" y="42" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="36" font-weight="700">2fang</text>
    <text x="0" y="114" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="28" font-weight="700">Zero-friction 2FA</text>
    <text x="0" y="148" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="24" font-weight="700">QR scan · Auto-fill · Local</text>
    <text x="0" y="190" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="15">100% open source &amp; public domain</text>
  </g>
</svg>`;

const PROMO_MARQUEE = `
<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="560" viewBox="0 0 1400 560">
  <defs>
    <radialGradient id="mg1" cx="20%" cy="20%" r="65%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.26"/>
      <stop offset="100%" stop-color="#0b0e14" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1400" height="560" fill="#0b0e14"/>
  <rect width="1400" height="560" fill="url(#mg1)"/>
  <g transform="translate(100, 108)">
    <g transform="scale(1.15)">${FANG_MARK}</g>
    <text x="94" y="54" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="48" font-weight="700">2fang</text>
    <text x="0" y="168" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="60" font-weight="700">Preeminent simple 2FA</text>
    <text x="0" y="238" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="60" font-weight="700">right inside Chrome.</text>
    <text x="0" y="302" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="22">Page &amp; Camera QR · Remembers Sites &amp; Inputs</text>
    <text x="0" y="336" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="22">Optional AES-256-GCM Vault · 100% Public Domain</text>
  </g>
  <g transform="translate(940, 130)">
    <rect x="0" y="0" width="368" height="296" rx="20" fill="#141923" stroke="#34d399" stroke-opacity="0.4" stroke-width="1.5"/>
    <text x="26" y="42" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="13" font-weight="700">THIS SITE · GITHUB.COM</text>
    <rect x="22" y="60" width="324" height="96" rx="12" fill="#1b2230" stroke="#34d399" stroke-opacity="0.4"/>
    <text x="38" y="92" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="700">GitHub</text>
    <text x="114" y="91" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="14">jhammond045</text>
    <text x="38" y="136" fill="#34d399" font-family="Menlo, monospace" font-size="30" font-weight="700">640 562</text>
    <rect x="256" y="110" width="72" height="32" rx="8" fill="#10b981"/>
    <text x="292" y="131" text-anchor="middle" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">Fill</text>

    <rect x="22" y="172" width="324" height="96" rx="12" fill="#1b2230" stroke="#ffffff" stroke-opacity="0.09"/>
    <text x="38" y="204" fill="#ffffff" font-family="Helvetica Neue, Arial, sans-serif" font-size="17" font-weight="700">GitHub</text>
    <text x="114" y="203" fill="#94a0b3" font-family="Helvetica Neue, Arial, sans-serif" font-size="14">work-admin</text>
    <text x="38" y="248" fill="#34d399" font-family="Menlo, monospace" font-size="30" font-weight="700">650 419</text>
    <rect x="256" y="222" width="72" height="32" rx="8" fill="#10b981" fill-opacity="0.18" stroke="#34d399" stroke-opacity="0.4"/>
    <text x="292" y="243" text-anchor="middle" fill="#34d399" font-family="Helvetica Neue, Arial, sans-serif" font-size="14" font-weight="700">Fill</text>
  </g>
</svg>`;

async function main() {
  await fs.mkdir(outDir, { recursive: true });

  // Copy 128x128 store icon
  await fs.copyFile(
    path.join(rootDir, 'dist', 'icons', 'icon128.png'),
    path.join(outDir, 'icon-128x128.png'),
  );

  const outputs = [
    ['screenshot-1-autofill-1280x800.png', SCREENSHOT_1_AUTOFILL, 1280],
    ['screenshot-2-qr-scan-1280x800.png', SCREENSHOT_2_QR, 1280],
    ['screenshot-3-vault-backup-1280x800.png', SCREENSHOT_3_VAULT, 1280],
    ['promo-small-440x280.png', PROMO_SMALL, 440],
    ['promo-marquee-1400x560.png', PROMO_MARQUEE, 1400],
  ];

  for (const [name, svg, width] of outputs) {
    const png = renderSvgToRgb24Png(svg, width);
    await fs.writeFile(path.join(outDir, name), png);
  }

  console.log(`Generated ${outputs.length + 1} Chrome Web Store assets in release/cws-assets/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
