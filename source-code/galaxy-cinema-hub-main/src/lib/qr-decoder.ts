import { BrowserQRCodeReader } from "@zxing/browser";
import { DecodeHintType } from "@zxing/library";
import jsQR from "jsqr";

export type BarcodeDetectorInstance = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

export type WindowWithBarcodeDetector = Window & {
  BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorInstance;
};

export interface QrDecodeResult {
  code: string;
  engine: "BarcodeDetector" | "ZXing" | "jsQR";
  pass: string;
}

let zxingReader: BrowserQRCodeReader | null = null;

function getZxingReader(): BrowserQRCodeReader {
  if (!zxingReader) {
    const hints = new Map<DecodeHintType, unknown>();
    hints.set(DecodeHintType.TRY_HARDER, true);
    zxingReader = new BrowserQRCodeReader(hints);
  }
  return zxingReader;
}

function decodeCanvasWithZxing(canvas: HTMLCanvasElement): string | null {
  try {
    const result = getZxingReader().decodeFromCanvas(canvas);
    const text = result?.getText()?.trim();
    return text || null;
  } catch {
    return null;
  }
}

function decodeCanvasWithJsQr(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): string | null {
  try {
    const imageData = ctx.getImageData(0, 0, width, height);
    const qr = jsQR(imageData.data, width, height, {
      inversionAttempts: "attemptBoth",
    });
    const text = qr?.data?.trim();
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Enhances contrast and suppresses phone-screen white bloom/glare in-place on a canvas.
 * Uses percentile contrast stretching + gamma curve (>1 darkens washed-out dark modules).
 */
function enhanceCanvasContrast(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  gamma = 1.8,
): void {
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const pixelCount = width * height;
  if (pixelCount === 0) return;

  const histogram = new Uint32Array(256);
  const gray = new Uint8Array(pixelCount);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    gray[p] = lum;
    histogram[lum]++;
  }

  const lowTarget = Math.floor(pixelCount * 0.03);
  const highTarget = Math.floor(pixelCount * 0.97);

  let acc = 0;
  let low = 0;
  for (let i = 0; i < 256; i++) {
    acc += histogram[i];
    if (acc >= lowTarget) {
      low = i;
      break;
    }
  }

  acc = 0;
  let high = 255;
  for (let i = 0; i < 256; i++) {
    acc += histogram[i];
    if (acc >= highTarget) {
      high = i;
      break;
    }
  }

  const range = Math.max(16, high - low);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    const normalized = Math.min(1, Math.max(0, (v - low) / range));
    lut[v] = Math.round(Math.pow(normalized, gamma) * 255);
  }

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const val = lut[gray[p]];
    data[i] = val;
    data[i + 1] = val;
    data[i + 2] = val;
    data[i + 3] = 255;
  }

  ctx.putImageData(imageData, 0, 0);
}

function drawRegionToCanvas(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  cropRatio: number,
  maxDim: number,
  mirror = false,
  square = false,
): { width: number; height: number } {
  const baseSide = Math.min(srcW, srcH);
  const cropW = Math.max(1, Math.round((square ? baseSide : srcW) * cropRatio));
  const cropH = Math.max(1, Math.round((square ? baseSide : srcH) * cropRatio));
  const sx = Math.floor((srcW - cropW) / 2);
  const sy = Math.floor((srcH - cropH) / 2);

  const scale = Math.min(1, maxDim / Math.max(cropW, cropH));
  const targetW = Math.max(1, Math.round(cropW * scale));
  const targetH = Math.max(1, Math.round(cropH * scale));

  canvas.width = targetW;
  canvas.height = targetH;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if (mirror) {
    ctx.translate(targetW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, sx, sy, cropW, cropH, 0, 0, targetW, targetH);
  ctx.restore();

  return { width: targetW, height: targetH };
}

function tryDecodeCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pass: string,
): QrDecodeResult | null {
  const zxingCode = decodeCanvasWithZxing(canvas);
  if (zxingCode) {
    return { code: zxingCode, engine: "ZXing", pass };
  }

  const jsqrCode = decodeCanvasWithJsQr(ctx, width, height);
  if (jsqrCode) {
    return { code: jsqrCode, engine: "jsQR", pass };
  }

  return null;
}

/**
 * Multi-engine, multi-region QR decoder tuned for live laptop/mobile webcams
 * (handles overexposed phone screens, glare, soft focus, multiple QR codes, and mirrored feeds).
 */
export async function decodeQrFromVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  detector: BarcodeDetectorInstance | null,
  tick: number,
): Promise<QrDecodeResult | null> {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (srcW <= 0 || srcH <= 0) return null;

  // 1. Native BarcodeDetector (if available on browser/OS)
  if (detector) {
    try {
      const results = await detector.detect(video);
      const raw = results?.[0]?.rawValue?.trim();
      if (raw) {
        return { code: raw, engine: "BarcodeDetector", pass: "native" };
      }
    } catch {
      // Fall through to ZXing/jsQR passes
    }
  }

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  // 2. Square center ROI at native resolution (matches the visible orange guide box under object-cover)
  const roiSq = drawRegionToCanvas(video, srcW, srcH, canvas, ctx, 0.78, 800, false, true);
  const resSq = tryDecodeCanvas(canvas, ctx, roiSq.width, roiSq.height, "roi-square-78");
  if (resSq) return resSq;

  // 3. Tighter square center ROI (isolates QR on phone screen from surrounding UI/second QR)
  const roi55 = drawRegionToCanvas(video, srcW, srcH, canvas, ctx, 0.56, 720, false, true);
  const res55 = tryDecodeCanvas(canvas, ctx, roi55.width, roi55.height, "roi-square-56");
  if (res55) return res55;

  // Alternate heavier passes across ticks to keep scanning responsive (~5fps)
  const phase = tick % 3;

  if (phase === 0) {
    // 4a. Contrast + glare/bloom suppression on tight square ROI (crucial for bright phone screens)
    enhanceCanvasContrast(ctx, roi55.width, roi55.height, 1.8);
    const res55Enh = tryDecodeCanvas(canvas, ctx, roi55.width, roi55.height, "roi-square-56-enhanced");
    if (res55Enh) return res55Enh;

    // 4b. Stronger bloom suppression on 78% square ROI
    const roiSqEnh = drawRegionToCanvas(video, srcW, srcH, canvas, ctx, 0.78, 800, false, true);
    enhanceCanvasContrast(ctx, roiSqEnh.width, roiSqEnh.height, 2.2);
    const resSqEnh = tryDecodeCanvas(canvas, ctx, roiSqEnh.width, roiSqEnh.height, "roi-square-78-enhanced");
    if (resSqEnh) return resSqEnh;
  } else if (phase === 1) {
    // 5. Full frame preserving exact aspect ratio (when QR is held off-center)
    const full = drawRegionToCanvas(video, srcW, srcH, canvas, ctx, 1.0, 960);
    const resFull = tryDecodeCanvas(canvas, ctx, full.width, full.height, "full");
    if (resFull) return resFull;

    enhanceCanvasContrast(ctx, full.width, full.height, 1.8);
    const resFullEnh = tryDecodeCanvas(canvas, ctx, full.width, full.height, "full-enhanced");
    if (resFullEnh) return resFullEnh;
  } else {
    // 6. Horizontally mirrored center ROI (handles mirrored laptop/virtual webcams)
    const mirrored = drawRegionToCanvas(video, srcW, srcH, canvas, ctx, 0.8, 800, true, true);
    const resMirror = tryDecodeCanvas(canvas, ctx, mirrored.width, mirrored.height, "roi-mirrored");
    if (resMirror) return resMirror;

    enhanceCanvasContrast(ctx, mirrored.width, mirrored.height, 1.9);
    const resMirrorEnh = tryDecodeCanvas(canvas, ctx, mirrored.width, mirrored.height, "roi-mirrored-enhanced");
    if (resMirrorEnh) return resMirrorEnh;
  }

  return null;
}

/**
 * Multi-engine, multi-scale QR decoder for uploaded image files / screenshots.
 */
export async function decodeQrFromImageSource(
  source: ImageBitmap,
  canvas: HTMLCanvasElement,
  detector: BarcodeDetectorInstance | null,
): Promise<QrDecodeResult | null> {
  if (detector) {
    try {
      const results = await detector.detect(source);
      const raw = results?.[0]?.rawValue?.trim();
      if (raw) {
        return { code: raw, engine: "BarcodeDetector", pass: "file-native" };
      }
    } catch {
      // Fall through
    }
  }

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const srcW = source.width;
  const srcH = source.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const attempts: Array<{ crop: number; maxDim: number; gamma?: number; mirror?: boolean; label: string }> = [
    { crop: 1.0, maxDim: 1600, label: "file-full-hd" },
    { crop: 1.0, maxDim: 900, label: "file-full-md" },
    { crop: 0.72, maxDim: 1000, label: "file-roi-72" },
    { crop: 0.5, maxDim: 900, label: "file-roi-50" },
    { crop: 1.0, maxDim: 1200, gamma: 1.8, label: "file-full-enhanced" },
    { crop: 0.72, maxDim: 1000, gamma: 2.0, label: "file-roi-72-enhanced" },
    { crop: 0.5, maxDim: 900, gamma: 2.3, label: "file-roi-50-enhanced" },
    { crop: 1.0, maxDim: 1200, mirror: true, label: "file-full-mirrored" },
  ];

  for (const attempt of attempts) {
    const dim = drawRegionToCanvas(
      source,
      srcW,
      srcH,
      canvas,
      ctx,
      attempt.crop,
      attempt.maxDim,
      Boolean(attempt.mirror),
    );
    if (attempt.gamma) {
      enhanceCanvasContrast(ctx, dim.width, dim.height, attempt.gamma);
    }
    const result = tryDecodeCanvas(canvas, ctx, dim.width, dim.height, attempt.label);
    if (result) return result;
  }

  return null;
}
