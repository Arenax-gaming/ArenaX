"use client";

/**
 * NetworkQualityIndicator (#1702)
 *
 * Signal-bar icon for the match HUD / spectator header. Consumes the rolling
 * WebSocket round-trip latency already measured by `useMatchWebSocket`
 * (timestamped `latency_ping` / `latency_pong`, handled out-of-band from
 * match data) and re-samples it every 5 seconds so the icon updates at a
 * steady cadence.
 */

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type NetworkQuality = "excellent" | "good" | "poor" | "unknown";

/** How often the displayed quality is refreshed (ms). */
export const NETWORK_QUALITY_SAMPLE_MS = 5_000;

export function classifyLatency(latencyMs: number | null | undefined): NetworkQuality {
  if (latencyMs == null || !Number.isFinite(latencyMs)) return "unknown";
  if (latencyMs < 60) return "excellent";
  if (latencyMs <= 120) return "good";
  return "poor";
}

const QUALITY_META: Record<
  NetworkQuality,
  { label: string; bars: number; color: string }
> = {
  excellent: { label: "Excellent", bars: 3, color: "bg-emerald-500" },
  good: { label: "Good", bars: 2, color: "bg-amber-400" },
  poor: { label: "Poor", bars: 1, color: "bg-rose-500" },
  unknown: { label: "Measuring", bars: 0, color: "bg-slate-400" },
};

interface NetworkQualityIndicatorProps {
  latencyMs: number | null | undefined;
  className?: string;
}

export function NetworkQualityIndicator({
  latencyMs,
  className,
}: NetworkQualityIndicatorProps) {
  const latestRef = useRef(latencyMs ?? null);
  latestRef.current = latencyMs ?? null;
  const [sampled, setSampled] = useState<number | null>(latencyMs ?? null);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    // Show the first measurement as soon as it arrives.
    if (sampled === null && latencyMs != null) setSampled(latencyMs);
  }, [latencyMs, sampled]);

  useEffect(() => {
    const id = setInterval(
      () => setSampled(latestRef.current),
      NETWORK_QUALITY_SAMPLE_MS,
    );
    return () => clearInterval(id);
  }, []);

  const quality = classifyLatency(sampled);
  const meta = QUALITY_META[quality];
  const description =
    sampled == null
      ? "Network quality: measuring"
      : `Network quality: ${meta.label}, ${Math.round(sampled)} ms latency`;

  return (
    <div
      className={cn("relative inline-flex items-center", className)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      tabIndex={0}
      role="img"
      aria-label={description}
      title={description}
      data-quality={quality}
    >
      <span className="flex h-4 items-end gap-[2px]" aria-hidden="true">
        {[1, 2, 3].map((bar) => (
          <span
            key={bar}
            className={cn(
              "w-1 rounded-sm transition-colors",
              bar === 1 ? "h-1.5" : bar === 2 ? "h-2.5" : "h-4",
              bar <= meta.bars ? meta.color : "bg-slate-300/50",
            )}
          />
        ))}
      </span>
      {hovered ? (
        <span
          role="tooltip"
          className="absolute right-0 top-full z-50 mt-2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs text-white shadow-lg"
        >
          {meta.label}
          {sampled != null ? ` · ${Math.round(sampled)} ms` : ""}
        </span>
      ) : null}
    </div>
  );
}
