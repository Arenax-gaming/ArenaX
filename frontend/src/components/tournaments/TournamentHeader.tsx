"use client";

import React from "react";
import { Tournament, TournamentStatus } from "@/types/tournament";
import { getTournamentBannerUrl } from "@/lib/tournamentImageSizes";
import { Card } from "@/components/ui/Card";
import { Trophy, Users, Calendar, Zap } from "lucide-react";
import { TournamentShareButton } from "@/components/tournaments/TournamentShareButton";
import { getPrimarySponsor } from "@/components/sponsors/TournamentSponsorBadges";
import { OptimisedImage } from "@/components/atoms/OptimisedImage";

interface TournamentHeaderProps {
  tournament: Tournament;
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

export function TournamentHeader({ tournament, bannerSizes }: TournamentHeaderProps) {
  const status = statusConfig[tournament.status];
  const primarySponsor = getPrimarySponsor(tournament);
  const sponsorColor = primarySponsor?.brandColor || primarySponsor?.color;
  const sponsorLogo = primarySponsor?.logoUrl || primarySponsor?.logo_url;
  const startDate = new Date(tournament.startTime);
  const participantPercentage = Math.round(
    (tournament.currentParticipants / tournament.maxParticipants) * 100,
  );
  const isFull = tournament.currentParticipants >= tournament.maxParticipants;

  const formattedDate = startDate.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const formattedTime = startDate.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  return (
    <Card className="border-0 shadow-none p-0 overflow-hidden">
      <div className="relative h-44 w-full md:h-56 bg-muted">
        <OptimisedImage
          src={getTournamentBannerUrl(tournament.id)}
          alt={`${tournament.name} banner`}
          fill
          sizes={bannerSizes}
          className="object-cover"
          priority
        />
        <div className="absolute inset-0 bg-gradient-to-t from-background/90 via-background/40 to-transparent" />
      </div>
      {/* Header Background */}
      <div className="border-b p-6 md:p-8">
        <div className="space-y-4">
          {/* Status Badge */}
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`inline-flex items-center rounded-full px-4 py-2 text-sm font-medium ${status.bgColor} ${status.color}`}
            >
              {status.label}
            </span>
            {primarySponsor && (
              <div
                className="inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 border shadow-sm bg-background/90"
                style={{
                  borderColor: sponsorColor ? `${sponsorColor}80` : undefined,
                  boxShadow: sponsorColor ? `0 0 10px ${sponsorColor}25` : undefined,
                }}
              >
                {sponsorLogo && (
                  <OptimisedImage
                    src={sponsorLogo}
                    alt={primarySponsor.name}
                    width={20}
                    height={20}
                    className="h-5 w-5 rounded object-contain"
                  />
                )}
                <span
                  className="text-xs font-semibold"
                  style={{ color: sponsorColor || "inherit" }}
                >
                  Presented by {primarySponsor.name}
                </span>
              </div>
            )}
            {/* Share win button — only shown for completed tournaments (#897) */}
            {tournament.status === "completed" && (
              <TournamentShareButton
                tournament={tournament}
                variant="icon"
              />
            )}
          </div>

          {/* Title and Game Type */}
          <div>
            <h1 className="text-3xl md:text-4xl font-bold text-foreground mb-2">
              {tournament.name}
            </h1>
            <p className="text-lg text-muted-foreground">
              {tournament.gameType}
            </p>
          </div>

          {/* Description */}
          {tournament.description && (
            <p className="text-muted-foreground max-w-2xl">
              {tournament.description}
            </p>
          )}
        </div>
      </div>

      {/* Info Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-6 bg-card border-t">
        {/* Prize Pool */}
        <div className="flex items-start gap-3">
          <Trophy className="h-5 w-5 text-amber-500 flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">
              Prize Pool
            </p>
            <p className="text-lg font-bold text-foreground">
              ${tournament.prizePool.toLocaleString()}
            </p>
          </div>
        </div>

        {/* Entry Fee */}
        <div className="flex items-start gap-3">
          <Zap className="h-5 w-5 text-yellow-500 flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">
              Entry Fee
            </p>
            <p className="text-lg font-bold text-foreground">
              {tournament.entryFee === 0 ? "Free" : `$${tournament.entryFee}`}
            </p>
          </div>
        </div>

        {/* Start Date */}
        <div className="flex items-start gap-3">
          <Calendar className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">
              Start Date
            </p>
            <p className="text-sm font-semibold text-foreground">
              {formattedDate}
            </p>
            <p className="text-xs text-muted-foreground">{formattedTime}</p>
          </div>
        </div>

        {/* Participants */}
        <div className="flex items-start gap-3">
          <Users className="h-5 w-5 text-success flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-wide">
              Participants
            </p>
            <p className="text-lg font-bold text-foreground">
              {tournament.currentParticipants}/{tournament.maxParticipants}
            </p>
            <div className="w-full bg-muted dark:bg-surface-raised rounded-full h-1.5 mt-1">
              <div
                className={`h-1.5 rounded-full transition-all ${
                  isFull ? "bg-destructive" : "bg-success"
                }`}
                style={{ width: `${participantPercentage}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}
