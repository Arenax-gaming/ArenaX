"use client";

import { useMemo } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import type { AchievementRarity } from "@/data/achievements";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { RARITY_CONFETTI } from "./RarityIndicator";

export interface ConfettiOrigin {
  x: number;
  y: number;
}

interface ConfettiBurstProps {
  rarity: AchievementRarity;
  /** Viewport coordinates the particles emit from (e.g. the toast centre). */
  origin: ConfettiOrigin;
  /** Total animation duration in seconds. */
  duration?: number;
}

/**
 * Rarity-scaled confetti burst. Particles shoot up/out from `origin` and then
 * fall toward the bottom of the viewport. The component suppresses itself
 * when the user prefers reduced motion.
 */
export function ConfettiBurst({ rarity, origin, duration = 2.2 }: ConfettiBurstProps) {
  const prefersReducedMotion = useReducedMotion();
  const config = RARITY_CONFETTI[rarity];

  const particles = useMemo(
    () =>
      Array.from({ length: config.count }, (_, i) => {
        const angle = Math.random() * Math.PI * 2;
        const distance = config.spread * (0.4 + Math.random() * 0.6);
        return {
          id: i,
          color: config.colors[i % config.colors.length],
          dx: Math.cos(angle) * distance,
          // Initial upward kick, then gravity toward the bottom of the screen.
          peakY: -Math.abs(Math.sin(angle)) * distance * 0.6,
          size: 5 + Math.random() * 5,
          rotate: (Math.random() - 0.5) * 720,
          delay: Math.random() * 0.15,
          round: Math.random() > 0.5,
        };
      }),
    [config],
  );

  if (typeof document === "undefined") return null;
  if (prefersReducedMotion) return null;

  const fallDistance =
    (typeof window !== "undefined" ? window.innerHeight : 800) - origin.y + 40;

  return createPortal(
    <div
      className="pointer-events-none fixed inset-0 z-[110] overflow-hidden"
      aria-hidden="true"
      data-testid="confetti-burst"
      data-rarity={rarity}
    >
      {particles.map((p) => (
        <motion.span
          key={p.id}
          className="absolute block"
          style={{
            left: origin.x,
            top: origin.y,
            width: p.size,
            height: p.size * (p.round ? 1 : 0.5),
            backgroundColor: p.color,
            borderRadius: p.round ? "9999px" : "1px",
          }}
          initial={{ x: 0, y: 0, opacity: 1, rotate: 0 }}
          animate={{
            x: [0, p.dx, p.dx * 1.15],
            y: [0, p.peakY, fallDistance],
            opacity: [1, 1, 0],
            rotate: p.rotate,
          }}
          transition={{
            duration,
            delay: p.delay,
            times: [0, 0.25, 1],
            ease: ["easeOut", "easeIn"],
          }}
        />
      ))}
    </div>,
    document.body,
  );
}
