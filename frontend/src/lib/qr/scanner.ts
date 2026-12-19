/**
 * QR frame scanning orchestrator (#1670 – Stellar address QR scanning).
 *
 * Primary path: the browser-native `BarcodeDetector` API (Chromium-based
 * browsers, Android WebViews) which performs full Reed–Solomon error
 * correction. Fallback path: an offscreen canvas snapshot piped through the
 * dependency-free decoder in `lib/qr/decode.ts`.
 */

import { decodeQrImage } from "./decode";

export interface QrFrameReader {
  /** Returns the decoded QR payload of the current frame, or null. */
  read(video: HTMLVideoElement): Promise<string | null>;
  /** Releases any resources held by the reader. */
  close(): void;
}

interface DetectedCode {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: unknown): Promise<DetectedCode[]>;
}

type BarcodeDetectorCtor = new (options?: {
  formats?: string[];
}) => BarcodeDetectorLike;

function getNativeBarcodeDetector(): BarcodeDetectorLike | null {
  const scope = globalThis as unknown as {
    BarcodeDetector?: BarcodeDetectorCtor;
  };
  if (typeof scope.BarcodeDetector !== "function") return null;
  try {
    return new scope.BarcodeDetector({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

/** Maximum edge length of the canvas snapshot fed to the fallback decoder. */
const FALLBACK_MAX_DIMENSION = 480;

export function createQrFrameReader(): QrFrameReader {
  const native = getNativeBarcodeDetector();
  let canvas: HTMLCanvasElement | null = null;

  const readFromCanvas = (video: HTMLVideoElement): string | null => {
    if (typeof document === "undefined") return null;
    if (video.readyState < 2) return null;
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (!sourceWidth || !sourceHeight) return null;

    const scale = Math.min(1, FALLBACK_MAX_DIMENSION / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));

    if (!canvas) canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    try {
      ctx.drawImage(video, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      return decodeQrImage({
        data: imageData.data,
        width,
        height,
      });
    } catch {
      return null;
    }
  };

  return {
    async read(video) {
      if (native) {
        try {
          const codes = await native.detect(video);
          const hit = codes.find(
            (code) => typeof code?.rawValue === "string" && code.rawValue.length > 0,
          );
          if (hit?.rawValue) return hit.rawValue;
        } catch {
          // Native detection failed for this frame/permission state — fall
          // through to the canvas-based decoder.
        }
      }
      return readFromCanvas(video);
    },
    close() {
      canvas = null;
    },
  };
}
