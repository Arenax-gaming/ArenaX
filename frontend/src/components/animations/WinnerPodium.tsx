"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Crown, Medal } from "lucide-react";
import { useReducedMotion } from "@/hooks/useReducedMotion";

export interface PodiumEntry {
  position: 1 | 2 | 3;
  playerId: string;
  username: string;
  avatar?: string;
  prizeAmount?: number;
}

interface WinnerPodiumProps {
  entries: PodiumEntry[];
  /** Called after `autoAdvanceMs` or when the user clicks the podium. */
  onComplete: () => void;
  autoAdvanceMs?: number;
  /** Delay between each tier rising into place. */
  stepDelayMs?: number;
  formatPrize?: (amount: number) => string;
}

/** Reveal order: 3rd, 2nd, then 1st. */
const REVEAL_ORDER: Array<1 | 2 | 3> = [3, 2, 1];
/** Visual order left-to-right: 2nd, 1st, 3rd. */
const LAYOUT_ORDER: Array<1 | 2 | 3> = [2, 1, 3];

const TIER_STYLE: Record<1 | 2 | 3, { height: string; color: string; label: string }> = {
  1: { height: "h-40", color: "from-amber-400 to-amber-600", label: "1st" },
  2: { height: "h-28", color: "from-slate-300 to-slate-500", label: "2nd" },
  3: { height: "h-20", color: "from-orange-400 to-orange-700", label: "3rd" },
};

const CONFETTI_COLORS = ["#f59e0b", "#ef4444", "#3b82f6", "#10b981", "#a855f7", "#eab308"];

function ConfettiBurst() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 60 }, (_, i) => ({
        id: i,
        x: (Math.random() - 0.5) * 520,
        y: -(120 + Math.random() * 220),
        rotate: Math.random() * 720 - 360,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        size: 6 + Math.random() * 6,
        delay: Math.random() * 0.15,
      })),
    [],
  );

  return (
    <div className="pointer-events-none absolute inset-x-0 top-1/3 flex justify-center" aria-hidden="true">
      {pieces.map((p) => (
        <motion.span
          key={p.id}
          className="absolute rounded-sm"
          style={{ width: p.size, height: p.size * 0.6, backgroundColor: p.color }}
          initial={{ x: 0, y: 0, opacity: 1, rotate: 0 }}
          animate={{ x: p.x, y: [0, p.y, p.y + 320], opacity: [1, 1, 0], rotate: p.rotate }}
          transition={{ duration: 1.8, delay: p.delay, ease: "easeOut" }}
        />
      ))}
    </div>
  );
}

/**
 * Animated top-3 podium for completed tournaments (#1701). Tiers rise in
 * reverse order (3rd → 2nd → 1st) with confetti on the champion. Honors the
 * reduced-motion preference by rendering everything statically.
 */
export function WinnerPodium({
  entries,
  onComplete,
  autoAdvanceMs = 5000,
  stepDelayMs = 400,
  formatPrize = (amount) => `${amount.toLocaleString()} AX`,
}: WinnerPodiumProps) {
  const reduceMotion = useReducedMotion();
  const present = useMemo(
    () => REVEAL_ORDER.filter((pos) => entries.some((e) => e.position === pos)),
    [entries],
  );
  const [revealed, setRevealed] = useState<number>(reduceMotion ? present.length : 0);

  useEffect(() => {
    if (reduceMotion) {
      setRevealed(present.length);
      return;
    }
    setRevealed(0);
    const timers = present.map((_, i) =>
      setTimeout(() => setRevealed(i + 1), stepDelayMs * (i + 1)),
    );
    return () => timers.forEach(clearTimeout);
  }, [present, stepDelayMs, reduceMotion]);

  useEffect(() => {
    const t = setTimeout(onComplete, autoAdvanceMs);
    return () => clearTimeout(t);
  }, [onComplete, autoAdvanceMs]);

  const isRevealed = (pos: 1 | 2 | 3) => present.indexOf(pos) !== -1 && present.indexOf(pos) < revealed;
  const championShown = isRevealed(1);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Tournament podium. Click to view full results."
      onClick={onComplete}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onComplete();
        }
      }}
      className="relative cursor-pointer overflow-hidden rounded-xl border bg-card px-4 pb-6 pt-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      data-testid="winner-podium"
    >
      {championShown && !reduceMotion && <ConfettiBurst />}

      <div className="flex items-end justify-center gap-3 sm:gap-6">
        {LAYOUT_ORDER.map((pos) => {
          const entry = entries.find((e) => e.position === pos);
          if (!entry) return <div key={pos} className="w-24 sm:w-32" />;
          const style = TIER_STYLE[pos];
          const shown = isRevealed(pos);

          return (
            <div key={pos} className="flex w-24 flex-col items-center sm:w-32" data-testid={`podium-tier-${pos}`}>
              <AnimatePresence>
                {shown && (
                  <motion.div
                    className="flex w-full flex-col items-center"
                    initial={reduceMotion ? false : { y: 120, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 140, damping: 18 }}
                  >
                    <div className="relative mb-2">
                      {pos === 1 ? (
                        <Crown className="absolute -top-6 left-1/2 h-6 w-6 -translate-x-1/2 text-amber-400" aria-hidden="true" />
                      ) : (
                        <Medal className="absolute -top-5 left-1/2 h-5 w-5 -translate-x-1/2 text-muted-foreground" aria-hidden="true" />
                      )}
                      {entry.avatar ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={entry.avatar}
                          alt=""
                          className="h-14 w-14 rounded-full border-2 border-background object-cover shadow"
                        />
                      ) : (
                        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-lg font-bold text-foreground">
                          {entry.username.charAt(0).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <p className="max-w-full truncate text-sm font-semibold text-foreground">{entry.username}</p>
                    {entry.prizeAmount !== undefined && (
                      <p className="text-xs font-medium text-success">{formatPrize(entry.prizeAmount)}</p>
                    )}
                    <div
                      className={`mt-2 flex w-full items-start justify-center rounded-t-lg bg-gradient-to-b ${style.color} ${style.height}`}
                    >
                      <span className="mt-2 text-xl font-black text-white drop-shadow">{style.label}</span>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      <p className="mt-4 text-center text-xs text-muted-foreground">Click anywhere to see full results</p>
      <span className="sr-only" aria-live="polite">
        {entries
          .slice()
          .sort((a, b) => a.position - b.position)
          .map((e) => `${e.position}: ${e.username}`)
          .join(", ")}
      </span>
    </div>
  );
}
