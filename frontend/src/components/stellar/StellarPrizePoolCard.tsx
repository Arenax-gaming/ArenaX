"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Wallet } from "lucide-react";
import { StellarTransactionList } from "@/components/stellar/StellarTransactionList";
import { useHorizonAccountStream } from "@/hooks/useStellarWallet";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { leaderboardWsUrl } from "@/lib/communityLeaderboard";
import {
  fetchTournamentTransactions,
  formatStroops,
  isPrizeDistribution,
  type StellarTransactionRecord,
} from "@/lib/stellarExplorer";

interface StellarPrizePoolCardProps {
  tournamentId: string;
  /**
   * Stellar account holding the tournament's escrowed entry fees. When set,
   * the card subscribes to Horizon's payment stream for it (#1711). Falls
   * back to `NEXT_PUBLIC_TOURNAMENT_ESCROW_ADDRESS`.
   */
  escrowAddress?: string | null;
}

const COUNT_UP_MS = 800;

/** Animate a number from its previous value to `target` (ease-out). */
function useCountUp(target: number): number {
  const prefersReducedMotion = useReducedMotion();
  const [display, setDisplay] = useState(target);
  const fromRef = useRef(target);

  useEffect(() => {
    if (prefersReducedMotion) {
      fromRef.current = target;
      setDisplay(target);
      return;
    }

    const from = fromRef.current;
    if (from === target || typeof requestAnimationFrame === "undefined") {
      fromRef.current = target;
      setDisplay(target);
      return;
    }
    // Only count *up*; decreases (payouts) snap straight to the new value.
    if (target < from) {
      fromRef.current = target;
      setDisplay(target);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / COUNT_UP_MS);
      const eased = 1 - Math.pow(1 - t, 3);
      const value = Math.round(from + (target - from) * eased);
      fromRef.current = value;
      setDisplay(value);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, prefersReducedMotion]);

  return display;
}

/**
 * Live Stellar prize pool balance for a tournament: entry fee escrows minus
 * prize distributions. Refreshed whenever Horizon streams a payment to the
 * escrow account, or the realtime socket reports a change for this
 * tournament.
 */
export function StellarPrizePoolCard({
  tournamentId,
  escrowAddress,
}: StellarPrizePoolCardProps) {
  const [transactions, setTransactions] = useState<StellarTransactionRecord[]>(
    [],
  );
  const [error, setError] = useState<string | null>(null);
  const [streamBonus, setStreamBonus] = useState(0);

  const load = useCallback(async () => {
    try {
      setTransactions(await fetchTournamentTransactions(tournamentId));
      setStreamBonus(0);
      setError(null);
    } catch {
      setError("Unable to load Stellar prize pool.");
    }
  }, [tournamentId]);

  useEffect(() => {
    load();
  }, [load]);

  const escrow =
    escrowAddress ?? process.env.NEXT_PUBLIC_TOURNAMENT_ESCROW_ADDRESS ?? null;

  const { status, reconnect } = useHorizonAccountStream(escrow, (payment) => {
    // Optimistically apply incoming payments so the balance moves
    // immediately, then reconcile against the backend ledger.
    if (payment.to === escrow && payment.amount) {
      const stroops = Math.round(Number(payment.amount) * 10_000_000);
      if (Number.isFinite(stroops)) setStreamBonus((b) => b + stroops);
    }
    load();
  });

  useEffect(() => {
    const url = leaderboardWsUrl();
    if (!url || typeof WebSocket === "undefined") return;

    const socket = new WebSocket(url);
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data as string);
        const payload = message?.data ?? message;
        if (
          payload?.tournament_id === tournamentId ||
          payload?.tournamentId === tournamentId
        ) {
          load();
        }
      } catch {
        // Ignore non-JSON frames.
      }
    };

    return () => socket.close();
  }, [load, tournamentId]);

  const balance = useMemo(
    () =>
      transactions.reduce(
        (total, tx) =>
          total + (isPrizeDistribution(tx) ? -tx.amount : tx.amount),
        0,
      ),
    [transactions],
  );

  const assetLabel = useMemo(() => {
    const code = transactions.find((tx) => tx.asset_code)?.asset_code;
    return code && code.toUpperCase() === "AX" ? "AX" : "XLM";
  }, [transactions]);

  const displayed = useCountUp(balance + streamBonus);
  const live = status === "live";

  return (
    <div className="rounded-[32px] border border-border bg-white p-6 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Wallet className="h-4 w-4 text-cyan-600" />
          Stellar Prize Pool
        </div>
        {escrow ? (
          live ? (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700"
              aria-label="Prize pool stream connected"
            >
              <span className="h-1.5 w-1.5 motion-safe:animate-pulse rounded-full bg-emerald-500" />
              Live
            </span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                Offline
              </span>
              <button
                type="button"
                onClick={reconnect}
                className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-foreground hover:bg-slate-50"
                aria-label="Reconnect prize pool stream"
              >
                <RefreshCw className="h-3 w-3" />
                Reconnect
              </button>
            </span>
          )
        ) : null}
      </div>
      <p
        className="mt-3 text-2xl font-semibold tabular-nums text-foreground"
        aria-live="polite"
      >
        {formatStroops(displayed, assetLabel)}
      </p>
      {error ? <p className="mt-2 text-sm text-rose-600">{error}</p> : null}
      <div className="mt-5">
        <StellarTransactionList transactions={transactions} />
      </div>
    </div>
  );
}
