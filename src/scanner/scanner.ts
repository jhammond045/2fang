import { normalizeHost } from '../lib/domain.ts';
import type { ContentRequest } from '../lib/messages.ts';
import { formatCodeForDisplay, generateAccountCode } from '../lib/otp.ts';
import { parseAnyOtpAuthUri } from '../lib/otpauth.ts';
import { scanScreenshotForOtpAuth, scanVideoFrame } from '../lib/qr.ts';
import { addAccount, addAccountsBatch, recordRecentCopy } from '../lib/storage.ts';
import type { Account } from '../lib/types.ts';

const params = new URLSearchParams(location.search);
const originDomain = normalizeHost(params.get('domain') || '');
const originTabIdRaw = params.get('tabId');
const originTabId = originTabIdRaw ? Number.parseInt(originTabIdRaw, 10) : undefined;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const videoEl = $<HTMLVideoElement>('camera-video');
const cameraSelect = $<HTMLSelectElement>('camera-select');
const cameraOverlay = $('camera-overlay');
const cameraStatus = $('camera-status');
const retryBtn = $('btn-retry-camera');
const cameraStage = $('camera-stage');
const scanHint = $('scan-hint');
const resultCard = $('result-card');
const errorToast = $('error-toast');
const linkSiteCheckbox = $<HTMLInputElement>('link-site-checkbox');

const scratchCanvas = document.createElement('canvas');
let activeStream: MediaStream | null = null;
let scanning = false;
let scanLoopTimer: number | null = null;
let lastSavedAccount: Account | null = null;
let codeTickTimer: number | null = null;

if (originDomain) {
  $('site-domain-label').textContent = originDomain;
  $('site-link-row').classList.remove('hidden');
}

function showError(msg: string): void {
  errorToast.textContent = msg;
  errorToast.classList.remove('hidden');
  window.setTimeout(() => errorToast.classList.add('hidden'), 4500);
}

function stopCamera(): void {
  scanning = false;
  if (scanLoopTimer !== null) {
    window.clearTimeout(scanLoopTimer);
    scanLoopTimer = null;
  }
  if (activeStream) {
    for (const track of activeStream.getTracks()) {
      track.stop();
    }
    activeStream = null;
  }
  videoEl.srcObject = null;
}

async function populateCameras(selectedDeviceId?: string): Promise<void> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === 'videoinput');
    if (cameras.length <= 1) {
      cameraSelect.classList.add('hidden');
      return;
    }
    cameraSelect.innerHTML = '';
    cameras.forEach((cam, idx) => {
      const opt = document.createElement('option');
      opt.value = cam.deviceId;
      opt.textContent = cam.label || `Camera ${idx + 1}`;
      if (selectedDeviceId && cam.deviceId === selectedDeviceId) {
        opt.selected = true;
      }
      cameraSelect.appendChild(opt);
    });
    cameraSelect.classList.remove('hidden');
  } catch {
    // Ignore enumerate errors
  }
}

async function startCamera(deviceId?: string): Promise<void> {
  stopCamera();
  cameraStage.classList.remove('hidden');
  scanHint.classList.remove('hidden');
  resultCard.classList.add('hidden');
  cameraOverlay.classList.remove('hidden');
  retryBtn.classList.add('hidden');
  cameraStatus.textContent = 'Requesting camera access...';

  try {
    const constraints: MediaStreamConstraints = {
      audio: false,
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 1280 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
    };

    activeStream = await navigator.mediaDevices.getUserMedia(constraints);
    videoEl.srcObject = activeStream;
    await videoEl.play();

    const currentTrack = activeStream.getVideoTracks()[0];
    const activeDeviceId = currentTrack?.getSettings()?.deviceId;
    await populateCameras(activeDeviceId);

    cameraOverlay.classList.add('hidden');
    scanning = true;
    scheduleNextFrame();
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow camera access or upload a QR image below.'
        : err instanceof Error
          ? err.message
          : 'Unable to access device camera.';
    cameraStatus.textContent = msg;
    retryBtn.classList.remove('hidden');
  }
}

function scheduleNextFrame(): void {
  if (!scanning) return;
  scanLoopTimer = window.setTimeout(async () => {
    if (!scanning) return;
    try {
      const payload = await scanVideoFrame(videoEl, scratchCanvas);
      if (payload) {
        const lower = payload.toLowerCase();
        if (lower.startsWith('otpauth://') || lower.startsWith('otpauth-migration://')) {
          await handleDecodedOtpAuth(payload);
          return;
        }
        showError('Detected a QR code, but it is not a 2FA (otpauth://) code.');
      }
    } catch {
      // Keep scanning
    }
    scheduleNextFrame();
  }, 160);
}

async function handleDecodedOtpAuth(uri: string): Promise<void> {
  try {
    const items = parseAnyOtpAuthUri(uri);
    const domain = originDomain && linkSiteCheckbox.checked ? originDomain : undefined;

    if (items.length > 1) {
      const { imported, skippedDuplicates } = await addAccountsBatch(
        items.map((item) => ({ ...item, domain })),
      );
      lastSavedAccount = imported[0] ?? null;

      stopCamera();
      cameraStage.classList.add('hidden');
      scanHint.classList.add('hidden');
      resultCard.classList.remove('hidden');

      const badge = resultCard.querySelector<HTMLElement>('.result-badge');
      if (badge) badge.textContent = 'Google Authenticator Import';
      $('result-issuer').textContent = `Imported ${imported.length} account${imported.length === 1 ? '' : 's'}`;
      $('result-label').textContent = skippedDuplicates
        ? `${skippedDuplicates} duplicate${skippedDuplicates === 1 ? '' : 's'} skipped`
        : 'All accounts ready in 2fang';
      $('result-code').textContent = `${imported.length} ✓`;

      if (originTabId && Number.isFinite(originTabId)) {
        chrome.tabs
          .sendMessage(originTabId, { type: 'REFRESH_PAGE_BINDINGS' } satisfies ContentRequest)
          .catch(() => {});
      }
      return;
    }

    const { account, duplicate } = await addAccount({ ...items[0], domain });
    lastSavedAccount = account;

    stopCamera();
    cameraStage.classList.add('hidden');
    scanHint.classList.add('hidden');
    resultCard.classList.remove('hidden');

    const badge = resultCard.querySelector<HTMLElement>('.result-badge');
    if (badge) {
      badge.textContent = duplicate ? 'Already in 2fang' : 'Added to 2fang';
    }
    $('result-issuer').textContent = account.issuer || account.label;
    $('result-label').textContent =
      account.issuer && account.issuer !== account.label ? account.label : domain || '';

    const updateLiveCode = async () => {
      if (!lastSavedAccount) return;
      const { code } = await generateAccountCode(lastSavedAccount);
      $('result-code').textContent = formatCodeForDisplay(code);
    };

    await updateLiveCode();
    if (codeTickTimer !== null) window.clearInterval(codeTickTimer);
    codeTickTimer = window.setInterval(() => void updateLiveCode(), 1000);

    // Notify originating tab to refresh its bindings & show pill right away!
    if (originTabId && Number.isFinite(originTabId)) {
      chrome.tabs
        .sendMessage(originTabId, { type: 'REFRESH_PAGE_BINDINGS' } satisfies ContentRequest)
        .catch(() => {});
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Invalid 2FA QR code');
    scheduleNextFrame();
  }
}

// Upload QR image fallback
const imageInput = $<HTMLInputElement>('qr-image-input');
$('btn-upload-image').addEventListener('click', () => imageInput.click());
imageInput.addEventListener('change', async () => {
  const file = imageInput.files?.[0];
  if (!file) return;
  imageInput.value = '';

  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = typeof reader.result === 'string' ? reader.result : '';
    if (!dataUrl) return;
    try {
      const scan = await scanScreenshotForOtpAuth(dataUrl);
      if (scan.otpauthUri) {
        await handleDecodedOtpAuth(scan.otpauthUri);
      } else {
        showError(
          scan.nonOtpQr
            ? 'Found a QR code in that image, but it is not an otpauth:// 2FA code.'
            : 'No QR code detected in that image.',
        );
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not decode image');
    }
  };
  reader.readAsDataURL(file);
});

cameraSelect.addEventListener('change', () => {
  void startCamera(cameraSelect.value);
});

retryBtn.addEventListener('click', () => void startCamera());

$('btn-copy-close').addEventListener('click', async () => {
  if (lastSavedAccount) {
    const { code } = await generateAccountCode(lastSavedAccount);
    await navigator.clipboard.writeText(code);
    await recordRecentCopy(lastSavedAccount.id, code);
  }
  window.close();
});

$('btn-scan-another').addEventListener('click', () => {
  lastSavedAccount = null;
  if (codeTickTimer !== null) {
    window.clearInterval(codeTickTimer);
    codeTickTimer = null;
  }
  void startCamera(cameraSelect.value || undefined);
});

window.addEventListener('beforeunload', () => {
  stopCamera();
  if (codeTickTimer !== null) window.clearInterval(codeTickTimer);
});

void startCamera();
