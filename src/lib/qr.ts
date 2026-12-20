import jsQR from 'jsqr';
import type { CropRect, PageQrCandidate } from './types.ts';

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats: string[] }) => BarcodeDetectorLike;
  }
}

let cachedDetector: BarcodeDetectorLike | null | undefined;

function getBarcodeDetector(): BarcodeDetectorLike | null {
  if (cachedDetector !== undefined) return cachedDetector;
  try {
    const Ctor = (globalThis as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike })
      .BarcodeDetector;
    if (typeof Ctor === 'function') {
      cachedDetector = new Ctor({ formats: ['qr_code'] });
      return cachedDetector;
    }
  } catch {
    // BarcodeDetector unavailable or unsupported format
  }
  cachedDetector = null;
  return null;
}

/**
 * Decode a QR payload directly from raw RGBA ImageData using jsQR.
 */
export function decodeQrFromImageData(imageData: ImageData): string | null {
  const result = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return result?.data?.trim() || null;
}

/**
 * Create a 2D canvas surface that works in both DOM (popup/scanner) and Service Worker (OffscreenCanvas).
 */
function createCanvasSurface(
  width: number,
  height: number,
): {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not acquire 2D OffscreenCanvas context');
    return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not acquire 2D canvas context');
  return { canvas, ctx };
}

async function dataUrlToBitmap(dataUrl: string): Promise<ImageBitmap> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  return createImageBitmap(blob);
}

/**
 * Try BarcodeDetector first, then jsQR on a canvas/bitmap region.
 */
async function scanSource(
  bitmap: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetMaxDim?: number,
): Promise<string[]> {
  const clampedX = Math.max(0, Math.floor(sx));
  const clampedY = Math.max(0, Math.floor(sy));
  const clampedW = Math.min(bitmap.width - clampedX, Math.ceil(sw));
  const clampedH = Math.min(bitmap.height - clampedY, Math.ceil(sh));
  if (clampedW < 16 || clampedH < 16) return [];

  let outW = clampedW;
  let outH = clampedH;
  if (targetMaxDim && Math.max(clampedW, clampedH) > targetMaxDim) {
    const scale = targetMaxDim / Math.max(clampedW, clampedH);
    outW = Math.max(16, Math.round(clampedW * scale));
    outH = Math.max(16, Math.round(clampedH * scale));
  }

  const { canvas, ctx } = createCanvasSurface(outW, outH);
  ctx.drawImage(bitmap, clampedX, clampedY, clampedW, clampedH, 0, 0, outW, outH);

  const found: string[] = [];

  // 1. Native BarcodeDetector (can find multiple QRs in one frame)
  const detector = getBarcodeDetector();
  if (detector) {
    try {
      const codes = await detector.detect(canvas as ImageBitmapSource);
      for (const c of codes) {
        if (c.rawValue) found.push(c.rawValue.trim());
      }
    } catch {
      // Fall through to jsQR
    }
  }

  // If we already found an otpauth:// or otpauth-migration:// URI, return immediately!
  if (found.some((v) => isSupportedOtpPayload(v))) {
    return found;
  }

  // 2. Pure-JS jsQR fallback (works on every OS & supports inverted dark-mode QR codes)
  const imageData = ctx.getImageData(0, 0, outW, outH);
  const decoded = decodeQrFromImageData(imageData);
  if (decoded && !found.includes(decoded)) {
    found.push(decoded);
  }

  return found;
}

function isSupportedOtpPayload(value: string): boolean {
  const lower = value.toLowerCase();
  return lower.startsWith('otpauth://') || lower.startsWith('otpauth-migration://');
}

function pickBestQrPayload(payloads: string[]): { otpauth: string | null; other: string | null } {
  const otpauth = payloads.find((p) => isSupportedOtpPayload(p)) ?? null;
  const other = payloads.find((p) => !isSupportedOtpPayload(p)) ?? null;
  return { otpauth, other };
}

export interface PageQrScanResult {
  otpauthUri: string | null;
  nonOtpQr: string | null;
}

/**
 * Scan a captured tab screenshot (data URL) for an otpauth:// QR code.
 * Supports optional explicit crop rect (drag-to-scan) and DOM element candidates for tiny QRs.
 */
export async function scanScreenshotForOtpAuth(
  dataUrl: string,
  options: {
    cropRect?: CropRect;
    candidates?: PageQrCandidate[];
  } = {},
): Promise<PageQrScanResult> {
  const bitmap = await dataUrlToBitmap(dataUrl);
  const allPayloads: string[] = [];

  try {
    // Mode A: Explicit user drag-selected region
    if (options.cropRect) {
      const { x, y, width, height, dpr } = options.cropRect;
      const scale = dpr || 1;
      const pad = 20 * scale;
      const hits = await scanSource(
        bitmap,
        x * scale - pad,
        y * scale - pad,
        width * scale + pad * 2,
        height * scale + pad * 2,
      );
      allPayloads.push(...hits);
      const best = pickBestQrPayload(allPayloads);
      return { otpauthUri: best.otpauth, nonOtpQr: best.other };
    }

    // Mode B: Automatic full-page scan
    // 1. Try DOM candidates first (fast & catches tiny QRs on 4K displays!)
    if (options.candidates && options.candidates.length > 0) {
      for (const cand of options.candidates.slice(0, 14)) {
        const scale = cand.dpr || 1;
        const pad = 24 * scale;
        const hits = await scanSource(
          bitmap,
          cand.x * scale - pad,
          cand.y * scale - pad,
          cand.width * scale + pad * 2,
          cand.height * scale + pad * 2,
        );
        allPayloads.push(...hits);
        const best = pickBestQrPayload(allPayloads);
        if (best.otpauth) {
          return { otpauthUri: best.otpauth, nonOtpQr: best.other };
        }
      }
    }

    // 2. Full screenshot at native resolution
    const nativeHits = await scanSource(bitmap, 0, 0, bitmap.width, bitmap.height);
    allPayloads.push(...nativeHits);
    let best = pickBestQrPayload(allPayloads);
    if (best.otpauth) {
      return { otpauthUri: best.otpauth, nonOtpQr: best.other };
    }

    // 3. Downscaled pass (helps jsQR on huge Retina screenshots)
    if (Math.max(bitmap.width, bitmap.height) > 1400) {
      const downscaledHits = await scanSource(bitmap, 0, 0, bitmap.width, bitmap.height, 1280);
      allPayloads.push(...downscaledHits);
      best = pickBestQrPayload(allPayloads);
      if (best.otpauth) {
        return { otpauthUri: best.otpauth, nonOtpQr: best.other };
      }
    }

    return { otpauthUri: best.otpauth, nonOtpQr: best.other };
  } finally {
    bitmap.close();
  }
}

/**
 * Decode a QR code from a live HTMLVideoElement frame (used in camera scanner).
 */
export async function scanVideoFrame(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
): Promise<string | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }

  // Try BarcodeDetector directly on video frame first for ultra-low latency
  const detector = getBarcodeDetector();
  if (detector) {
    try {
      const codes = await detector.detect(video);
      const otp = codes.find((c) => c.rawValue && isSupportedOtpPayload(c.rawValue));
      if (otp?.rawValue) return otp.rawValue.trim();
      if (codes[0]?.rawValue) return codes[0].rawValue.trim();
    } catch {
      // Fallback to canvas + jsQR
    }
  }

  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * scale);
  const h = Math.round(video.videoHeight * scale);

  if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
    scratchCanvas.width = w;
    scratchCanvas.height = h;
  }

  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  return decodeQrFromImageData(imageData);
}
