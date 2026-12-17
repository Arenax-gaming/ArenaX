/**
 * Hook for fetching player reputation data from the backend.
 *
 * Backend endpoints (reputation_handler.rs):
 *   GET /api/v1/reputation/player/:userId  — public reputation for any user
 *   GET /api/v1/reputation/me              — authenticated user's own reputation
 *   GET /api/v1/reputation/history/:userId — paginated reputation event history
 */
import { useQuery } from "@tanstack/react-query";
import { Horizon } from "@stellar/stellar-sdk";
import { API_BASE } from "@/lib/constants";
import { walletConfig } from "@/lib/wallet/config";

/** Asset code of the on-chain Reputation Token. */
const REPUTATION_ASSET_CODE =
  process.env.NEXT_PUBLIC_REPUTATION_ASSET_CODE ?? "REP";
const REPUTATION_ASSET_ISSUER = process.env.NEXT_PUBLIC_REPUTATION_ASSET_ISSUER;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ReputationTier = "elite" | "good" | "average" | "poor";

export interface ReputationData {
  user_id: string;
  skill_score: number;
  fair_play_score: number;
  is_bad_actor: boolean;
  tier: ReputationTier;
  last_updated: string | null;
}

export interface ReputationEvent {
  id: string;
  user_id: string;
  event_type: string;
  skill_delta: number;
  fair_play_delta: number;
  match_id: string | null;
  transaction_hash: string | null;
  created_at: string;
}

export interface ReputationHistoryResponse {
  data: ReputationEvent[];
  total: number;
  page: number;
  per_page: number;
}

// ---------------------------------------------------------------------------
// Tier helpers
// ---------------------------------------------------------------------------

export const TIER_CONFIG: Record<
  ReputationTier,
  { label: string; color: string; bgColor: string; description: string }
> = {
  elite: {
    label: "Elite",
    color: "text-yellow-500",
    bgColor: "bg-yellow-500/10 border-yellow-500/30",
    description: "Outstanding fair play and performance",
  },
  good: {
    label: "Good",
    color: "text-green-500",
    bgColor: "bg-green-500/10 border-green-500/30",
    description: "Consistent fair play record",
  },
  average: {
    label: "Average",
    color: "text-blue-500",
    bgColor: "bg-blue-500/10 border-blue-500/30",
    description: "Standard fair play standing",
  },
  poor: {
    label: "Poor",
    color: "text-red-500",
    bgColor: "bg-red-500/10 border-red-500/30",
    description: "Fair play issues detected",
  },
};

// ---------------------------------------------------------------------------
// Query keys
// ---------------------------------------------------------------------------

export const REPUTATION_KEYS = {
  all: ["reputation"] as const,
  player: (userId: string) => ["reputation", "player", userId] as const,
  me: () => ["reputation", "me"] as const,
  balance: (publicKey: string) => ["reputation", "balance", publicKey] as const,
  history: (userId: string, page?: number) =>
    ["reputation", "history", userId, page] as const,
};

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Fetch reputation for any public user by ID */
export function useReputation(userId: string) {
  return useQuery<ReputationData>({
    queryKey: REPUTATION_KEYS.player(userId),
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/reputation/player/${userId}`);
      if (!res.ok) throw new Error("Failed to fetch reputation");
      const json = await res.json();
      // Backend wraps response in { success, data }
      return (json.data ?? json) as ReputationData;
    },
    enabled: !!userId,
    staleTime: 60_000,
  });
}

/** Fetch the authenticated user's own reputation */
export function useMyReputation() {
  return useQuery<ReputationData>({
    queryKey: REPUTATION_KEYS.me(),
    queryFn: async () => {
      const token =
        localStorage.getItem("auth_token") ??
        sessionStorage.getItem("auth_token");
      const res = await fetch(`${API_BASE}/reputation/me`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to fetch reputation");
      const json = await res.json();
      return (json.data ?? json) as ReputationData;
    },
    staleTime: 60_000,
  });
}

/** Fetch paginated reputation event history for a user */
export function useReputationHistory(userId: string, page = 1, perPage = 20) {
  return useQuery<ReputationHistoryResponse>({
    queryKey: REPUTATION_KEYS.history(userId, page),
    queryFn: async () => {
      const params = new URLSearchParams({
        page: String(page),
        per_page: String(perPage),
      });
      const res = await fetch(
        `${API_BASE}/reputation/history/${userId}?${params}`
      );
      if (!res.ok) throw new Error("Failed to fetch reputation history");
      return res.json() as Promise<ReputationHistoryResponse>;
    },
    enabled: !!userId,
    staleTime: 60_000,
  });
}

/** Fetch the Reputation Token balance held by a Stellar account. */
export function useReputationBalance(publicKey?: string) {
  return useQuery<number>({
    queryKey: REPUTATION_KEYS.balance(publicKey ?? ""),
    queryFn: async () => {
      const server = new Horizon.Server(walletConfig.horizonUrl);
      const account = await server.loadAccount(publicKey!);
      const balance = account.balances.find(
        (b) =>
          "asset_code" in b &&
          b.asset_code === REPUTATION_ASSET_CODE &&
          (!REPUTATION_ASSET_ISSUER || b.asset_issuer === REPUTATION_ASSET_ISSUER),
      );
      return balance ? Number(balance.balance) : 0;
    },
    enabled: !!publicKey,
    staleTime: 60_000,
  });
}

// ---------------------------------------------------------------------------
// Display tiers (Bronze / Silver / Gold / Platinum) for profile + leaderboard
// ---------------------------------------------------------------------------

export type ReputationDisplayTier = "bronze" | "silver" | "gold" | "platinum";

export const DISPLAY_TIER_CONFIG: Record<
  ReputationDisplayTier,
  { label: string; minScore: number; description: string; className: string; glow: string }
> = {
  bronze: {
    label: "Bronze",
    minScore: 0,
    description: "New or recovering standing. Keep playing fair to climb.",
    className:
      "text-orange-700 bg-orange-100 border-orange-300 dark:text-orange-300 dark:bg-orange-500/10 dark:border-orange-500/30",
    glow: "rgba(234, 88, 12, 0.6)",
  },
  silver: {
    label: "Silver",
    minScore: 250,
    description: "Solid fair-play record.",
    className:
      "text-slate-700 bg-slate-100 border-slate-300 dark:text-slate-200 dark:bg-slate-400/10 dark:border-slate-400/30",
    glow: "rgba(148, 163, 184, 0.7)",
  },
  gold: {
    label: "Gold",
    minScore: 500,
    description: "Consistently trusted player in good standing.",
    className:
      "text-yellow-700 bg-yellow-100 border-yellow-300 dark:text-yellow-300 dark:bg-yellow-500/10 dark:border-yellow-500/30",
    glow: "rgba(234, 179, 8, 0.7)",
  },
  platinum: {
    label: "Platinum",
    minScore: 800,
    description: "Top-tier reputation: exemplary fair play and performance.",
    className:
      "text-cyan-700 bg-cyan-100 border-cyan-300 dark:text-cyan-200 dark:bg-cyan-400/10 dark:border-cyan-400/30",
    glow: "rgba(34, 211, 238, 0.7)",
  },
};

const DISPLAY_TIER_ORDER: ReputationDisplayTier[] = ["platinum", "gold", "silver", "bronze"];

/** Map a numeric reputation score to its display tier. */
export function getDisplayTier(score: number): ReputationDisplayTier {
  return (
    DISPLAY_TIER_ORDER.find((t) => score >= DISPLAY_TIER_CONFIG[t].minScore) ?? "bronze"
  );
}

export interface PlayerReputationTier {
  tier: ReputationDisplayTier;
  score: number;
}

/**
 * Reputation tier for a player. Resolves to `null` (not an error) when the
 * player has no reputation data yet (404 / empty body).
 */
export function usePlayerReputationTier(userId?: string) {
  return useQuery<PlayerReputationTier | null>({
    queryKey: [...REPUTATION_KEYS.player(userId ?? ""), "tier"],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/reputation/player/${userId}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("Failed to fetch reputation");
      const json = await res.json();
      const data = (json?.data ?? json) as Partial<ReputationData> | null;
      if (!data || typeof data.fair_play_score !== "number") return null;
      const score = Math.round(data.fair_play_score);
      return { tier: getDisplayTier(score), score };
    },
    enabled: !!userId,
    staleTime: 60_000,
    retry: false,
  });
}
