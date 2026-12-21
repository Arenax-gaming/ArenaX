"use client";

import React, { useState } from "react";
import { OptimisedImage } from "@/components/atoms/OptimisedImage";
import Link from "next/link";
import { Tournament, TournamentStatus } from "@/types/tournament";
import { getTournamentBannerUrl } from "@/lib/tournamentImageSizes";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { useTournamentPrefetch } from "@/hooks/useTournamentPrefetch";
import { QuickJoinModal } from "./QuickJoinModal";
import { Users, Trophy, Clock, Zap } from "lucide-react";

interface TournamentCardProps {
  tournament: Tournament;
  isJoined?: boolean;
  onJoinSuccess?: (tournamentId: string) => void;
  bannerSizes: string;
}

const statusConfig: Record<
  TournamentStatus,
  { label: string; color: string; bgColor: string }
> = {
  draft: {
    label: "Draft",
    color: "text-gray-600",
    bgColor: "bg-muted dark:bg-surface",
  },
  registration_open: {
    label: "Registration Open",
    color: "text-success",
    bgColor: "bg-success-muted dark:bg-success-muted",
  },
  registration_closed: {
    label: "Registration Closed",
    color: "text-orange-600",
    bgColor: "bg-orange-100 dark:bg-orange-900",
  },
  in_progress: {
    label: "Ongoing",
    color: "text-primary",
    bgColor: "bg-blue-100 dark:bg-info-muted",
  },
  completed: {
    label: "Completed",
    color: "text-purple-600",
    bgColor: "bg-purple-100 dark:bg-purple-900",
  },
  cancelled: {
    label: "Cancelled",
    color: "text-destructive",
    bgColor: "bg-destructive/10 dark:bg-destructive/20",
  },
};

export function TournamentCardWithQuickJoin({
  tournament,
  isJoined = false,
  onJoinSuccess,
  bannerSizes,
}: TournamentCardProps) {
  const [showQuickJoin, setShowQuickJoin] = useState(false);
  const { schedule, cancelScheduled } = useTournamentPrefetch();

  const status = statusConfig[tournament.status];
  const participantPercentage = Math.round(
    (tournament.currentParticipants / tournament.maxParticipants) * 100,
  );
  const isFull = tournament.currentParticipants >= tournament.maxParticipants;
  const canJoin =
    tournament.status === "registration_open" && !isFull && !isJoined;

  const handleJoinClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setShowQuickJoin(true);
  };

  const handleJoinSuccess = (tournamentId: string) => {
    onJoinSuccess?.(tournamentId);
  };

  const cardHref =
    tournament.status === "completed"
      ? `/tournaments/${tournament.id}/results`
      : `/tournaments/${tournament.id}`;

  return (
    <>
      <Link
        href={cardHref}
        className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-lg"
        onMouseEnter={() => schedule(tournament.id)}
        onMouseLeave={cancelScheduled}
        onFocus={() => schedule(tournament.id)}
        onBlur={cancelScheduled}
        onTouchStart={() => schedule(tournament.id)}
      >
      <Card className="flex flex-col overflow-hidden transition-shadow hover:shadow-lg">
        <div className="relative h-36 w-full shrink-0 bg-muted">
          <OptimisedImage
            src={getTournamentBannerUrl(tournament.id)}
            alt={`${tournament.name} banner`}
            fill
            sizes={bannerSizes}
            className="object-cover"
          />
        </div>
        {/* Header with Status */}
        <div className="flex items-start justify-between border-b p-4">
          <div className="flex-1">
            <h3 className="text-lg font-semibold line-clamp-2 text-foreground">
              {tournament.name}
            </h3>
            <p className="text-sm text-muted-foreground mt-1">
              {tournament.gameType}
            </p>
          </div>
          <span
            className={`ml-2 inline-flex items-center rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap ${status.bgColor} ${status.color}`}
          >
            {status.label}
          </span>
        </div>

        {/* Details */}
        <div className="flex-1 p-4 space-y-3">
          {/* Description */}
          {tournament.description && (
            <p className="text-sm text-muted-foreground line-clamp-2">
              {tournament.description}
            </p>
          )}

          {/* Stats Grid */}
          <div className="grid grid-cols-2 gap-3 pt-2">
            {/* Entry Fee */}
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Entry Fee</p>
                <p className="text-sm font-semibold text-foreground">
                  {tournament.entryFee === 0 ? "Free" : `$${tournament.entryFee}`}
                </p>
              </div>
            </div>

            {/* Prize Pool */}
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Prize Pool</p>
                <p className="text-sm font-semibold text-foreground">
                  ${tournament.prizePool.toLocaleString()}
                </p>
              </div>
            </div>

            {/* Start Time */}
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Starts</p>
                <p className="text-sm font-semibold text-foreground">
                  {new Date(tournament.startTime).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}
                </p>
              </div>
            </div>

            {/* Participants */}
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-muted-foreground" />
              <div>
                <p className="text-xs text-muted-foreground">Players</p>
                <p className="text-sm font-semibold text-foreground">
                  {tournament.currentParticipants}/{tournament.maxParticipants}
                </p>
              </div>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="pt-2">
            <div className="flex justify-between items-center mb-1">
              <p className="text-xs text-muted-foreground">Filled</p>
              <p className="text-xs font-medium text-foreground">
                {participantPercentage}%
              </p>
            </div>
            <div className="h-2 w-full bg-muted rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  isFull ? "bg-orange-500" : "bg-primary"
                }`}
                style={{ width: `${participantPercentage}%` }}
              />
            </div>
          </div>

          {/* Joined Badge */}
          {isJoined && (
            <div className="bg-success-muted dark:bg-success-muted/20 border border-success/30 dark:border-success/30 rounded-lg p-2 text-center">
              <p className="text-xs font-medium text-green-700 dark:text-green-300">
                ✓ You have joined this tournament
              </p>
            </div>
          )}
        </div>

        {/* Footer with Button */}
        <div className="border-t p-4">
          {canJoin ? (
            <Button
              onClick={handleJoinClick}
              variant="primary"
              size="md"
              className="w-full"
            >
              Quick Join
            </Button>
          ) : (
            <Button
              variant={isJoined ? "secondary" : "outline"}
              size="md"
              className="w-full"
              disabled={!isJoined && tournament.status !== "registration_open"}
              tabIndex={-1}
            >
              {isJoined
                ? "View Details"
                : isFull
                  ? "Tournament Full"
                  : tournament.status === "in_progress"
                    ? "View Bracket"
                    : tournament.status === "completed"
                      ? "View Results"
                      : "View Details"}
            </Button>
          )}
        </div>
      </Card>
      </Link>

      {/* Quick Join Modal */}
      <QuickJoinModal
        tournament={tournament}
        isOpen={showQuickJoin}
        onClose={() => setShowQuickJoin(false)}
        onJoinSuccess={handleJoinSuccess}
      />
    </>
  );
}
