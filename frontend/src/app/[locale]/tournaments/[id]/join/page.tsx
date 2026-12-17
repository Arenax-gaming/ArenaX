"use client";

import { useEffect, useState } from "react";
import { OptimisedImage } from "@/components/atoms/OptimisedImage";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { RegistrationForm } from "@/components/tournaments/RegistrationForm";
import { Button } from "@/components/ui/Button";
import { ArrowLeft, AlertCircle } from "lucide-react";
import { api } from "@/lib/api";
import type { Tournament } from "@/types/tournament";
import {
  resolveTournamentBanner,
  TOURNAMENT_JOIN_BANNER_SIZES,
} from "@/lib/tournamentImageSizes";

export default function TournamentJoinPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tournamentId = params.id as string;
  const partyId = searchParams.get("party") ?? undefined;
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const loadTournament = async () => {
      setIsLoading(true);
      setFetchError(null);

      try {
        const data = await api.getTournament(tournamentId);
        if (active) {
          setTournament(data);
        }
      } catch (error) {
        if (active) {
          setFetchError(
            error instanceof Error ? error.message : "Unable to load tournament.",
          );
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };

    loadTournament();

    return () => {
      active = false;
    };
  }, [tournamentId]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="text-center">
          <p className="text-lg font-medium text-foreground">Loading tournament...</p>
        </div>
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="text-center">
          <h1 className="mb-2 text-2xl font-bold text-foreground">Unable to load tournament</h1>
          <p className="mb-6 text-muted-foreground">{fetchError}</p>
          <Button onClick={() => router.push("/tournaments")}>Back to Tournaments</Button>
        </div>
      </div>
    );
  }

  if (!tournament) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="text-center">
          <h1 className="mb-2 text-2xl font-bold text-foreground">Tournament Not Found</h1>
          <Button onClick={() => router.push("/tournaments")}>Back to Tournaments</Button>
        </div>
      </div>
    );
  }

  const canJoin =
    tournament.status === "registration_open" &&
    tournament.currentParticipants < tournament.maxParticipants;

  return (
    <div className="min-h-screen bg-background px-4 py-8">
      <div className="mx-auto max-w-lg">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.back()}
          className="mb-6 gap-2"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </Button>

        <div className="relative mb-6 h-48 w-full overflow-hidden rounded-lg bg-muted">
          <OptimisedImage
            src={resolveTournamentBanner(tournament)}
            alt={`${tournament.name} banner`}
            fill
            sizes={TOURNAMENT_JOIN_BANNER_SIZES}
            className="object-cover"
          />
        </div>

        <div className="mb-6">
          <h1 className="text-2xl font-bold text-foreground">Join Tournament</h1>
          <p className="mt-1 text-muted-foreground">
            Confirm your entry for{" "}
            <span className="font-medium text-foreground">{tournament.name}</span>
          </p>
        </div>

        {!canJoin ? (
          <div className="rounded-lg border border-orange-200 bg-orange-50 p-6 dark:border-orange-900 dark:bg-orange-950/20">
            <div className="flex gap-3">
              <AlertCircle className="h-5 w-5 flex-shrink-0 text-orange-600 dark:text-orange-400" />
              <div>
                <p className="font-semibold text-orange-900 dark:text-orange-100">
                  Joining Unavailable
                </p>
                <p className="mt-1 text-sm text-orange-800 dark:text-orange-200">
                  {tournament.status !== "registration_open"
                    ? `This tournament is currently ${tournament.status.replace(/_/g, " ")}.`
                    : "This tournament is full."}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => router.push(`/tournaments/${tournament.id}`)}
                >
                  View Tournament
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border bg-card p-6 shadow-sm">
            <RegistrationForm
              tournament={tournament}
              partyId={partyId}
              onSuccess={() => router.push(`/tournaments/${tournament.id}`)}
              onCancel={() => router.back()}
            />
          </div>
        )}
      </div>
    </div>
  );
}
