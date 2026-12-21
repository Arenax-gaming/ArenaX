"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CameraOff,
  RefreshCw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { announce, handleFocusTrap } from "@/lib/accessibility";
import { createQrFrameReader, type QrFrameReader } from "@/lib/qr/scanner";
import { extractStellarAddress } from "@/lib/wallet/qrAddress";

interface StellarQRScannerModalProps {
  open: boolean;
  onClose: () => void;
  /** Receives a validated (canonical uppercase) Stellar public key. */
  onAddress: (address: string) => void;
}

type ScannerPhase =
  | "starting"
  | "scanning"
  | "denied"
  | "unavailable"
  | "failed";

/** Poll cadence for frame decoding — keeps CPU cost predictable on mobile. */
const SCAN_INTERVAL_MS = 250;

const INVALID_SCAN_MESSAGE =
  "That QR code does not contain a valid Stellar wallet address. Scan a wallet address QR code, or close this scanner and type the address manually.";

export function StellarQRScannerModal({
  open,
  onClose,
  onAddress,
}: StellarQRScannerModalProps) {
  const [phase, setPhase] = useState<ScannerPhase>("starting");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [invalidScan, setInvalidScan] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const readerRef = useRef<QrFrameReader | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  /** Stops tracks, timers and readers so the camera light always goes out. */
  const teardown = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    readerRef.current?.close();
    readerRef.current = null;

    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());

    const video = videoRef.current;
    if (video) {
      video.srcObject = null;
      try {
        video.pause();
      } catch {
        /* jsdom / autoplay guards */
      }
    }
  }, []);

  const handleClose = useCallback(() => {
    teardown();
    onClose();
  }, [teardown, onClose]);

  // Camera lifecycle: request the stream on open/retry, always release it.
  useEffect(() => {
    if (!open) return;

    let cancelled = false;

    setPhase("starting");
    setStatusMessage(null);
    setInvalidScan(null);

    const startCamera = async () => {
      const media = navigator.mediaDevices;
      if (
        typeof navigator === "undefined" ||
        !media ||
        typeof media.getUserMedia !== "function"
      ) {
        setPhase("unavailable");
        setStatusMessage(
          "This browser cannot access a camera. Close the scanner and type the destination address manually.",
        );
        return;
      }

      try {
        readerRef.current = createQrFrameReader();

        const stream = await media.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          try {
            await video.play();
          } catch {
            /* autoplay guard — video stays paused-safe */
          }
        }

        setPhase("scanning");
        setStatusMessage(null);
      } catch (err) {
        const name = (err as { name?: string })?.name ?? "";
        if (
          name === "NotAllowedError" ||
          name === "PermissionDeniedError" ||
          name === "SecurityError"
        ) {
          setPhase("denied");
          setStatusMessage(
            "Camera access was blocked. Allow camera permission for this site in your browser settings and try again, or type the destination address manually.",
          );
        } else if (
          name === "NotFoundError" ||
          name === "OverconstrainedError" ||
          name === "NotReadableError" ||
          name === "AbortError"
        ) {
          setPhase("unavailable");
          setStatusMessage(
            "No usable camera was found. Close the scanner and type the destination address manually.",
          );
        } else {
          setPhase("failed");
          setStatusMessage(
            err instanceof Error
              ? `Camera could not be started: ${err.message}`
              : "Camera could not be started. Type the destination address manually.",
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      teardown();
    };
  }, [open, attempt, teardown]);

  // Frame polling: decode until a valid Stellar address QR is found.
  useEffect(() => {
    if (!open || phase !== "scanning") return;

    const handleFrame = async () => {
      const video = videoRef.current;
      const reader = readerRef.current;
      if (!video || !reader) return;

      const raw = await reader.read(video);
      if (!raw) return;

      const address = extractStellarAddress(raw);
      if (!address) {
        setInvalidScan(INVALID_SCAN_MESSAGE);
        announce(INVALID_SCAN_MESSAGE, "assertive");
        return;
      }

      teardown();
      setInvalidScan(null);
      announce("Stellar destination address captured from QR code", "polite");
      onAddress(address);
    };

    scanTimerRef.current = window.setInterval(() => {
      void handleFrame();
    }, SCAN_INTERVAL_MS);

    return () => {
      if (scanTimerRef.current !== null) {
        window.clearInterval(scanTimerRef.current);
        scanTimerRef.current = null;
      }
    };
  }, [open, phase, teardown, onAddress]);

  // Keyboard accessibility: Escape closes, Tab stays trapped in the dialog.
  useEffect(() => {
    if (!open) return;

    const dialog = dialogRef.current;
    dialog?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        handleClose();
      } else if (dialogRef.current) {
        handleFocusTrap(e, dialogRef.current);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, handleClose]);

  if (!open) return null;

  const showError = phase === "denied" || phase === "unavailable" || phase === "failed";
  const ErrorIcon = phase === "failed" ? AlertCircle : CameraOff;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 pb-safe backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stellar-qr-scanner-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="w-full max-w-md overflow-hidden rounded-xl border bg-card shadow-2xl flex flex-col max-h-[calc(100vh-2rem)] focus-visible:outline-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div>
            <h2
              id="stellar-qr-scanner-title"
              className="text-lg font-semibold text-foreground"
            >
              Scan Stellar Address
            </h2>
            <p className="text-xs text-muted-foreground">
              Point your camera at a Stellar wallet address QR code.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-md p-1 text-muted-foreground hover:text-foreground min-h-[32px] min-w-[32px] flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Close QR scanner"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-3 p-5">
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              aria-label="Camera preview, scanning for a Stellar address QR code"
              className={`w-full aspect-video object-cover ${showError ? "opacity-20" : ""}`}
            />
            {!showError && (
              <div
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
                aria-hidden="true"
              >
                <div className="h-40 w-40 rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
              </div>
            )}
            {phase === "starting" && (
              <p
                className="absolute inset-0 flex items-center justify-center text-sm text-white/90"
                role="status"
              >
                Starting camera…
              </p>
            )}
            {phase === "scanning" && (
              <p className="absolute bottom-2 left-0 right-0 text-center text-xs text-white/80" role="status">
                Scanning for QR code…
              </p>
            )}
          </div>

          {invalidScan && (
            <p
              className="flex items-start gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
              role="alert"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {invalidScan}
            </p>
          )}

          {showError && statusMessage && (
            <div
              className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5 text-sm"
              role="alert"
            >
              <ErrorIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
              <p className="text-muted-foreground">{statusMessage}</p>
            </div>
          )}

          {!showError && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Camera className="h-4 w-4" />
              Keep the QR code inside the frame — the address fills in
              automatically once read.
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-3 border-t p-4">
          <Button
            type="button"
            variant="secondary"
            onClick={handleClose}
            className="min-h-[44px] flex-1"
          >
            Cancel
          </Button>
          {showError ? (
            <>
              <Button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="min-h-[44px] flex-1"
              >
                <RefreshCw className="mr-1.5 h-4 w-4" />
                Try camera again
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleClose}
                className="min-h-[44px] flex-1"
              >
                Enter address manually
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={handleClose}
              className="min-h-[44px] flex-1"
            >
              Enter address manually
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
