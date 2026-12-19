import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "@/lib/api";
import { pinnedFetch } from "@/api/certificatePinning";
import { Tournament, TournamentFilters, TournamentTeamSize } from "@/types/tournament";

/**
 * Builds a flat params object from TournamentFilters, stripping undefined
 * values so URLSearchParams doesn't produce stray `key=undefined` entries.
 */
function filtersToParams(
  filters: TournamentFilters,
): Record<string, string> {
  const p: Record<string, string> = {};
  if (filters.search)          p.search          = filters.search;
  if (filters.status)          p.status          = filters.status;
  if (filters.pageStatus)      p.pageStatus      = filters.pageStatus;
  if (filters.gameType)        p.gameType        = filters.gameType;
  if (filters.tournamentType)  p.tournamentType  = filters.tournamentType;
  if (filters.visibility)      p.visibility      = filters.visibility;
  if (filters.sortBy)          p.sortBy          = filters.sortBy;
  if (filters.sortOrder)       p.sortOrder       = filters.sortOrder;
  if (filters.page !== undefined)         p.page          = String(filters.page);
  if (filters.limit !== undefined)        p.limit         = String(filters.limit);
  if (filters.minEntryFee !== undefined)  p.minEntryFee   = String(filters.minEntryFee);
  if (filters.maxEntryFee !== undefined)  p.maxEntryFee   = String(filters.maxEntryFee);
  if (filters.minPrizePool !== undefined) p.minPrizePool  = String(filters.minPrizePool);
  if (filters.maxPrizePool !== undefined) p.maxPrizePool  = String(filters.maxPrizePool);
  return p;
}

/**
 * Fetches tournaments from the API with optional filters.
 * Every filter change produces a new API call — no client-side filtering.
 * Previous page results stay visible (`isPlaceholderData`) while the next
 * page is fetching, so the list can render skeletons below existing cards.
 */
export function useTournaments(filters: TournamentFilters = {}) {
  return useQuery<Tournament[]>({
    queryKey: ["tournaments", filters],
    queryFn: async () => {
      const params = filtersToParams(filters);
      const data = await api.getTournaments(
        Object.keys(params).length > 0 ? params : undefined,
      );
      // api.getTournaments returns unknown — coerce to Tournament[]
      return (data ?? []) as Tournament[];
    },
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

/**
 * Fetches the list of tournament IDs the authenticated user has joined.
 * Stores a plain string[] in the cache (Sets aren't JSON-serialisable) and
 * converts to a Set at call sites via the `joinedSet` helper below.
 */
export function useJoinedTournaments(userId: string | undefined) {
  return useQuery<string[]>({
    queryKey: ["joinedTournaments", userId],
    queryFn: async () => {
      const data = await api.getJoinedTournaments();
      return (data ?? []).map((t) => t.id);
    },
    enabled: !!userId,
    staleTime: 60_000,
    retry: 1,
  });
}

// ─── Team roster helpers (issue #1565) ──────────────────────────────────────

/** Default team-size config for tournaments that don't specify one (solo). */
const SOLO_TEAM_SIZE: TournamentTeamSize = { min: 1, max: 1 };

/**
 * Resolves the effective team-size config for a tournament, defaulting to a
 * solo (1/1) roster when the tournament doesn't define one.
 */
export function getTournamentTeamSize(
  tournament: Pick<Tournament, "teamSize">,
): TournamentTeamSize {
  const size = tournament.teamSize;
  if (!size || size.max < 1) return SOLO_TEAM_SIZE;
  return {
    min: Math.max(1, Math.min(size.min, size.max)),
    max: size.max,
  };
}

/** True when a tournament requires a multi-player roster (not solo entry). */
export function isTeamTournament(tournament: Pick<Tournament, "teamSize">): boolean {
  return getTournamentTeamSize(tournament).max > 1;
}

export interface RosterValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates a drag-and-drop team roster against the tournament's team-size
 * config. Catches: too few players, too many players, and duplicate players
 * occupying more than one slot.
 */
export function validateRoster(
  roster: Array<string | null>,
  teamSize: TournamentTeamSize,
): RosterValidationResult {
  const errors: string[] = [];
  const filled = roster.filter((id): id is string => !!id);

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of filled) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    errors.push("Duplicate players are not allowed on the roster.");
  }

  const uniqueCount = seen.size;
  if (uniqueCount < teamSize.min) {
    errors.push(
      `This tournament requires at least ${teamSize.min} player${teamSize.min === 1 ? "" : "s"} (${uniqueCount} selected).`,
    );
  }
  if (uniqueCount > teamSize.max) {
    errors.push(
      `This tournament allows at most ${teamSize.max} player${teamSize.max === 1 ? "" : "s"} (${uniqueCount} selected).`,
    );
  }

  return { valid: errors.length === 0, errors };
}

// ─── Co-organisers (issue #1709) ────────────────────────────────────────────

export interface CoOrganiser {
  userId: string;
  username: string;
  avatar?: string;
  /** "pending" until the invitee accepts the in-app invite. */
  status: "pending" | "accepted";
  invitedAt: string;
}

export interface UserSearchResult {
  id: string;
  username: string;
  avatar?: string;
}

async function jsonRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await pinnedFetch(url, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message ?? `HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const coOrganisersUrl = (tournamentId: string) =>
  `/api/v1/tournaments/${encodeURIComponent(tournamentId)}/co-organisers`;

export const coOrganisersKey = (tournamentId: string) =>
  ["tournamentCoOrganisers", tournamentId] as const;

/** Lists a tournament's co-organisers (accepted and pending invites). */
export function useCoOrganisers(tournamentId: string, enabled = true) {
  return useQuery<CoOrganiser[]>({
    queryKey: coOrganisersKey(tournamentId),
    queryFn: () => jsonRequest<CoOrganiser[]>(coOrganisersUrl(tournamentId)),
    enabled: enabled && !!tournamentId,
    staleTime: 15_000,
  });
}

/** Username search used by the co-organiser invite box. */
export function useUserSearch(query: string) {
  const q = query.trim();
  return useQuery<UserSearchResult[]>({
    queryKey: ["userSearch", q],
    queryFn: () =>
      jsonRequest<UserSearchResult[]>(
        `/api/v1/users/search?${new URLSearchParams({ q, limit: "8" })}`,
      ),
    enabled: q.length >= 2,
    staleTime: 30_000,
  });
}

/**
 * Invites a user as co-organiser. The backend creates the invitee's in-app
 * notification (with Accept/Decline actions) as part of this call.
 */
export function useInviteCoOrganiser(tournamentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (user: UserSearchResult) =>
      jsonRequest<CoOrganiser>(coOrganisersUrl(tournamentId), {
        method: "POST",
        body: JSON.stringify({ userId: user.id }),
      }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: coOrganisersKey(tournamentId) }),
  });
}

/**
 * Removes a co-organiser (or cancels a pending invite). Edit access is revoked
 * server-side; we optimistically drop them from the list and invalidate the
 * tournament queries so any permission-gated UI refreshes immediately.
 */
export function useRemoveCoOrganiser(tournamentId: string) {
  const qc = useQueryClient();
  const key = coOrganisersKey(tournamentId);
  return useMutation({
    mutationFn: (userId: string) =>
      jsonRequest<void>(
        `${coOrganisersUrl(tournamentId)}/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),
    onMutate: async (userId) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<CoOrganiser[]>(key);
      qc.setQueryData<CoOrganiser[]>(key, (list) =>
        (list ?? []).filter((c) => c.userId !== userId),
      );
      return { previous };
    },
    onError: (_err, _userId, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["tournament", tournamentId] });
      qc.invalidateQueries({ queryKey: ["tournaments"] });
    },
  });
}

/** Invitee side: accept or decline a co-organiser invite from a notification. */
export function useRespondToCoOrganiserInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      tournamentId,
      accept,
    }: {
      tournamentId: string;
      accept: boolean;
    }) =>
      jsonRequest<void>(
        `${coOrganisersUrl(tournamentId)}/invite/${accept ? "accept" : "decline"}`,
        { method: "POST" },
      ),
    onSuccess: (_data, { tournamentId }) => {
      qc.invalidateQueries({ queryKey: coOrganisersKey(tournamentId) });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["tournaments"] });
    },
  });
}
