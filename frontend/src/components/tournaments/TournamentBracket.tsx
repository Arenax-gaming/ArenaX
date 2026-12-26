"use client";

import React, { useCallback, useMemo, useState } from "react";
import { BracketData, BracketMatch, BracketPlayer } from "@/types/bracket";
import { BracketView } from "./BracketView";
import { RadioTower, Trophy } from "lucide-react";
import { WinnerPodium, PodiumEntry } from "@/components/animations/WinnerPodium";

interface TournamentBracketProps {
  bracketData: BracketData;
  currentUserId?: string;
  /** Tournament lifecycle status; when `completed` the winner podium is shown (#1701). */
  tournamentStatus?: string;
}

export interface FinalStanding {
  rank: number;
  player: BracketPlayer;
  prizeAmount?: number;
}

function allMatches(data: BracketData): BracketMatch[] {
  const fromSections = data.sections.flatMap((s) => s.rounds.flatMap((r) => r.matches));
  return fromSections.length > 0 ? fromSections : (data.rounds ?? []).flatMap((r) => r.matches);
}

function loserOf(match: BracketMatch): BracketPlayer | null {
  if (!match.winnerId || !match.player1 || !match.player2) return null;
  return match.winnerId === match.player1.id ? match.player2 : match.player1;
}

function winnerOf(match: BracketMatch): BracketPlayer | null {
  if (!match.winnerId) return null;
  if (match.player1?.id === match.winnerId) return match.player1;
  if (match.player2?.id === match.winnerId) return match.player2;
  return null;
}

/**
 * Derives the final ranking from a completed bracket. The grand-final winner
 * is 1st and its loser 2nd; a dedicated third-place match decides 3rd when
 * present. Everyone else is ranked by the round they were eliminated in
 * (later = better), ties broken by ELO.
 */
export function computeFinalStandings(data: BracketData): FinalStanding[] {
  const matches = allMatches(data).filter((m) => m.status === "completed" && !m.isBye);
  if (matches.length === 0) return [];

  const finalsMatches = data.sections
    .filter((s) => s.type === "finals")
    .flatMap((s) => s.rounds.flatMap((r) => r.matches))
    .filter((m) => m.status === "completed");
  const isThirdPlace = (m: BracketMatch) => /3rd|third/i.test(`${m.label ?? ""} ${m.roundLabel ?? ""}`);

  const maxRound = Math.max(...matches.map((m) => m.round));
  const grandFinal =
    finalsMatches.filter((m) => !isThirdPlace(m)).sort((a, b) => b.round - a.round)[0] ??
    matches.filter((m) => m.round === maxRound && !isThirdPlace(m))[0];
  if (!grandFinal) return [];

  const ordered: BracketPlayer[] = [];
  const push = (p: BracketPlayer | null) => {
    if (p && !ordered.some((o) => o.id === p.id)) ordered.push(p);
  };
  push(winnerOf(grandFinal));
  push(loserOf(grandFinal));

  const thirdMatch = matches.find(isThirdPlace);
  if (thirdMatch) {
    push(winnerOf(thirdMatch));
    push(loserOf(thirdMatch));
  }

  // Remaining players by elimination round (desc), then ELO (desc).
  const eliminatedAt = new Map<string, { player: BracketPlayer; round: number }>();
  for (const m of matches) {
    const loser = loserOf(m);
    if (!loser) continue;
    const prev = eliminatedAt.get(loser.id);
    if (!prev || m.round > prev.round) eliminatedAt.set(loser.id, { player: loser, round: m.round });
  }
  Array.from(eliminatedAt.values())
    .sort((a, b) => b.round - a.round || (b.player.elo ?? 0) - (a.player.elo ?? 0))
    .forEach((e) => push(e.player));

  return ordered.map((player, i) => ({
    rank: i + 1,
    player,
    prizeAmount: data.prizeDistribution.find((p) => p.position === i + 1)?.amount,
  }));
}

const formatPrize = (amount: number) =>
  `${amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} AX`;

function ResultsList({ standings, currentUserId }: { standings: FinalStanding[]; currentUserId?: string }) {
  return (
    <section aria-labelledby="final-results-heading" className="rounded-xl border bg-card">
      <h2 id="final-results-heading" className="flex items-center gap-2 border-b px-4 py-3 text-base font-semibold text-foreground">
        <Trophy className="h-4 w-4 text-amber-400" />
        Final Results
      </h2>
      <ol className="divide-y" data-testid="final-results-list">
        {standings.map(({ rank, player, prizeAmount }) => (
          <li
            key={player.id}
            className={`flex items-center gap-3 px-4 py-2.5 text-sm ${
              player.id === currentUserId ? "bg-primary/5" : ""
            }`}
          >
            <span className="w-6 text-right font-bold text-muted-foreground">{rank}</span>
            {player.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={player.avatar} alt="" className="h-7 w-7 rounded-full object-cover" />
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-xs font-semibold">
                {player.username.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="flex-1 truncate font-medium text-foreground">{player.username}</span>
            {prizeAmount !== undefined && (
              <span className="font-semibold text-success">{formatPrize(prizeAmount)}</span>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function TournamentBracket({ bracketData, currentUserId, tournamentStatus }: TournamentBracketProps) {
  const liveMatchCount = bracketData.activeMatchIds?.length ?? 0;
  const isCompleted = tournamentStatus === "completed";

  const standings = useMemo(
    () => (isCompleted ? computeFinalStandings(bracketData) : []),
    [isCompleted, bracketData],
  );
  const podiumEntries: PodiumEntry[] = useMemo(
    () =>
      standings.slice(0, 3).map((s) => ({
        position: s.rank as 1 | 2 | 3,
        playerId: s.player.id,
        username: s.player.username,
        avatar: s.player.avatar,
        prizeAmount: s.prizeAmount,
      })),
    [standings],
  );

  const [showPodium, setShowPodium] = useState(true);
  const handlePodiumDone = useCallback(() => setShowPodium(false), []);

  return (
    <div className="space-y-6">
      {/* Winner podium → full results (#1701) */}
      {isCompleted && standings.length > 0 &&
        (showPodium ? (
          <WinnerPodium entries={podiumEntries} onComplete={handlePodiumDone} formatPrize={formatPrize} />
        ) : (
          <ResultsList standings={standings} currentUserId={currentUserId} />
        ))}

      {/* Live indicator */}
      {liveMatchCount > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-success/30 bg-success-muted px-4 py-2 dark:border-success/30 dark:bg-success-muted/20">
          <RadioTower className="h-4 w-4 motion-safe:animate-pulse text-success" />
          <span className="text-sm font-medium text-green-700 dark:text-green-300">
            {liveMatchCount} match{liveMatchCount > 1 ? "es" : ""} live
          </span>
        </div>
      )}

      {/* Bracket View - Tree-based layout */}
      <BracketView bracketData={bracketData} currentUserId={currentUserId} />
    </div>
  );
}
