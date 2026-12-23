"use client";

import { Shield, ShieldCheck, ShieldAlert, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import {
  DISPLAY_TIER_CONFIG,
  ReputationDisplayTier,
  ReputationTier,
  TIER_CONFIG,
  usePlayerReputationTier,
} from "@/hooks/useReputation";

interface ReputationBadgeProps {
  tier: ReputationTier;
  score: number;
  /** compact = small inline badge; default = larger card-style badge */
  size?: "sm" | "md";
  className?: string;
}

const TIER_ICONS: Record<ReputationTier, React.ReactNode> = {
  elite: <Star className="h-4 w-4" />,
  good: <ShieldCheck className="h-4 w-4" />,
  average: <Shield className="h-4 w-4" />,
  poor: <ShieldAlert className="h-4 w-4" />,
};

const TIER_ICONS_SM: Record<ReputationTier, React.ReactNode> = {
  elite: <Star className="h-3 w-3" />,
  good: <ShieldCheck className="h-3 w-3" />,
  average: <Shield className="h-3 w-3" />,
  poor: <ShieldAlert className="h-3 w-3" />,
};

export function ReputationBadge({
  tier,
  score,
  size = "md",
  className,
}: ReputationBadgeProps) {
  const config = TIER_CONFIG[tier];

  if (size === "sm") {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border",
          config.bgColor,
          config.color,
          className
        )}
        title={`Reputation: ${config.label} (${score} points)`}
        aria-label={`Reputation tier: ${config.label}`}
      >
        {TIER_ICONS_SM[tier]}
        {config.label}
      </span>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border font-medium text-sm",
        config.bgColor,
        config.color,
        className
      )}
      aria-label={`Reputation tier: ${config.label}`}
    >
      {TIER_ICONS[tier]}
      <span>{config.label}</span>
      <span className="opacity-70 text-xs font-normal">{score} pts</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Player reputation tier badge (Bronze / Silver / Gold / Platinum)
// ---------------------------------------------------------------------------

interface PlayerReputationBadgeProps {
  userId?: string;
  className?: string;
}

/**
 * Self-fetching tier badge shown next to a username on profiles and
 * leaderboard rows. Renders nothing when the player has no reputation data
 * (or the request fails), shows a tooltip with score + tier description on
 * hover/focus, and plays a short glow when the tier goes up.
 */
export function PlayerReputationBadge({ userId, className }: PlayerReputationBadgeProps) {
  const { data } = usePlayerReputationTier(userId);
  const [glowing, setGlowing] = useState(false);
  const prevTier = useRef<ReputationDisplayTier | null>(null);

  useEffect(() => {
    if (!data) return undefined;
    const prev = prevTier.current;
    prevTier.current = data.tier;
    if (
      prev &&
      DISPLAY_TIER_CONFIG[data.tier].minScore > DISPLAY_TIER_CONFIG[prev].minScore
    ) {
      setGlowing(true);
      const t = setTimeout(() => setGlowing(false), 1500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [data]);

  if (!data) return null;
  const config = DISPLAY_TIER_CONFIG[data.tier];

  return (
    <span className={cn("relative inline-flex group", className)}>
      <span
        tabIndex={0}
        data-testid="reputation-tier-badge"
        aria-label={`Reputation tier: ${config.label}, score ${data.score}`}
        className={cn(
          "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border transition-shadow duration-500 outline-none focus-visible:ring-2 focus-visible:ring-primary",
          config.className,
          glowing && "motion-safe:animate-pulse"
        )}
        style={glowing ? { boxShadow: `0 0 12px 3px ${config.glow}` } : undefined}
      >
        <ShieldCheck className="h-3 w-3" aria-hidden="true" />
        {config.label}
      </span>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-1/2 top-full z-20 mt-1 w-52 -translate-x-1/2 rounded-md border border-gray-200 bg-white p-2 text-xs text-gray-800 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
      >
        <span className="block font-semibold">
          {config.label} &middot; {data.score} pts
        </span>
        <span className="block opacity-80">{config.description}</span>
      </span>
    </span>
  );
}
