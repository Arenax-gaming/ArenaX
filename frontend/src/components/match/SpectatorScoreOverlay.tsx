"use client";

/**
 * SpectatorScoreOverlay — Issue #1493
 *
 * Floating, dismissible live scoreboard for spectators. Stays visible while the
 * spectator scrolls the match view, highlights the leading player, and shows an
 * animated indicator whenever the score gap changes.
 *
 * Dismissal is remembered per match in localStorage.
 */

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SpectatorScoreOverlayProps {
  matchId: string;
  player1Name: string;
  player2Name: string;
  score1: number;
  score2: number;
  className?: string;
}

function storageKey(matchId: string) {
  return `arenax:spectator-score-overlay-dismissed:${matchId}`;
}

interface GapDelta {
  value: number;
  key: number;
}

export function SpectatorScoreOverlay({
  matchId,
  player1Name,
  player2Name,
  score1,
  score2,
  className,
}: SpectatorScoreOverlayProps) {
  const [dismissed, setDismissed] = useState(false);
  const [delta, setDelta] = useState<GapDelta | null>(null);
  const prevGapRef = useRef<number | null>(null);
  const deltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reduceMotion = useReducedMotion();

  // Read persisted dismissal after mount to avoid an SSR hydration mismatch.
  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(storageKey(matchId)) === "1");
    } catch {
      // localStorage unavailable (private mode / blocked) — stay visible.
    }
  }, [matchId]);

  const gap = score1 - score2;

  // Animate only when the gap actually changes; first score is the baseline.
  useEffect(() => {
    const previous = prevGapRef.current;
    prevGapRef.current = gap;
    if (previous === null || previous === gap) return;

    setDelta({ value: gap - previous, key: Date.now() });
    if (deltaTimerRef.current) clearTimeout(deltaTimerRef.current);
    deltaTimerRef.current = setTimeout(() => setDelta(null), 1800);
  }, [gap]);

  useEffect(
    () => () => {
      if (deltaTimerRef.current) clearTimeout(deltaTimerRef.current);
    },
    [],
  );

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(storageKey(matchId), "1");
    } catch {
      // Ignore storage failures; dismissal still applies for this session.
    }
  };

  const show = () => {
    setDismissed(false);
    try {
      window.localStorage.removeItem(storageKey(matchId));
    } catch {
      // Ignore storage failures.
    }
  };

  if (dismissed) {
    return (
      <button
        type="button"
        onClick={show}
        data-testid="spectator-score-overlay-show"
        className={cn(
          "fixed right-4 top-4 z-50 flex items-center gap-2 rounded-full border border-white/15 bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-white/80 shadow-lg backdrop-blur transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400",
          className,
        )}
        aria-label="Show live score overlay"
      >
        <Trophy className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
        Show score
      </button>
    );
  }

  const leader1 = score1 > score2;
  const leader2 = score2 > score1;

  return (
    <div
      role="region"
      aria-label="Live score overlay"
      data-testid="spectator-score-overlay"
      className={cn(
        "fixed left-1/2 top-4 z-50 flex -translate-x-1/2 items-center gap-3 rounded-2xl border border-white/15 bg-slate-900/90 px-4 py-2.5 text-white shadow-[0_12px_40px_-12px_rgba(6,182,212,0.6)] backdrop-blur",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <span
          data-testid="score-player-1"
          data-leading={leader1 ? "true" : "false"}
          className={cn(
            "min-w-[2ch] text-right text-2xl tabular-nums transition-colors",
            leader1 ? "font-extrabold text-emerald-300" : "font-semibold text-white/60",
          )}
          aria-label={`${player1Name} score`}
        >
          {score1}
        </span>
        <span className="text-xs font-semibold uppercase tracking-wider text-white/35">vs</span>
        <span
          data-testid="score-player-2"
          data-leading={leader2 ? "true" : "false"}
          className={cn(
            "min-w-[2ch] text-left text-2xl tabular-nums transition-colors",
            leader2 ? "font-extrabold text-emerald-300" : "font-semibold text-white/60",
          )}
          aria-label={`${player2Name} score`}
        >
          {score2}
        </span>
      </div>

      <div className="flex flex-col leading-tight">
        <span
          className={cn(
            "max-w-[9rem] truncate text-[11px]",
            leader1 ? "font-semibold text-emerald-200" : "text-white/50",
          )}
        >
          {player1Name}
        </span>
        <span
          className={cn(
            "max-w-[9rem] truncate text-[11px]",
            leader2 ? "font-semibold text-emerald-200" : "text-white/50",
          )}
        >
          {player2Name}
        </span>
      </div>

      <AnimatePresence>
        {delta && (
          <motion.span
            key={delta.key}
            data-testid="score-delta"
            initial={reduceMotion ? false : { opacity: 0, scale: 0.6, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.8 }}
            transition={{ duration: 0.2 }}
            className={cn(
              "rounded-full px-2 py-0.5 text-xs font-bold tabular-nums",
              delta.value > 0
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-rose-500/20 text-rose-300",
            )}
            aria-label={`Score gap ${delta.value > 0 ? "increased" : "decreased"} by ${Math.abs(delta.value)}`}
          >
            {delta.value > 0 ? `+${delta.value}` : `${delta.value}`}
          </motion.span>
        )}
      </AnimatePresence>

      <button
        type="button"
        onClick={dismiss}
        data-testid="spectator-score-overlay-dismiss"
        aria-label="Hide live score overlay"
        className="rounded-full p-1 text-white/50 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
