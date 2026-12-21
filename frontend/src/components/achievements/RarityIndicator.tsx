import { cn } from '@/lib/utils';
import { AchievementRarity, RARITY_CONFIG } from '@/data/achievements';

/** Confetti particle count and palette per rarity (achievement unlock bursts). */
export const RARITY_CONFETTI: Record<
  AchievementRarity,
  { count: number; spread: number; colors: string[]; glow: string }
> = {
  common: { count: 12, spread: 80, colors: ['#94a3b8', '#cbd5e1', '#e2e8f0'], glow: 'rgba(148,163,184,0.7)' },
  rare: { count: 36, spread: 160, colors: ['#3b82f6', '#60a5fa', '#22d3ee', '#a5f3fc'], glow: 'rgba(59,130,246,0.75)' },
  epic: { count: 60, spread: 220, colors: ['#a855f7', '#c084fc', '#ec4899', '#f0abfc'], glow: 'rgba(168,85,247,0.8)' },
  legendary: { count: 100, spread: 300, colors: ['#facc15', '#fde047', '#f97316', '#ef4444', '#a855f7', '#22d3ee'], glow: 'rgba(250,204,21,0.85)' },
};

interface RarityIndicatorProps {
  rarity: AchievementRarity;
  showLabel?: boolean;
  className?: string;
}

export function RarityIndicator({ rarity, showLabel = true, className }: RarityIndicatorProps) {
  const config = RARITY_CONFIG[rarity];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
        config.bg,
        config.color,
        className
      )}
    >
      {rarity === 'legendary' && <span>✦</span>}
      {showLabel && config.label}
    </span>
  );
}
