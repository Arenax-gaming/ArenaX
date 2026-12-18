"use client";

import React, { useMemo } from "react";
import { AlertCircle, Wallet } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useCurrencyPreference, useExchangeRates } from "@/hooks/useCurrency";
import { convert, formatCurrency } from "@/lib/currency";

export const WALLET_INSUFFICIENT_FUNDS = "WALLET_INSUFFICIENT_FUNDS";

/** USD value of 1 AX token, used when the server does not send a fiat quote. */
const AX_USD_RATE = Number(process.env.NEXT_PUBLIC_AX_USD_RATE ?? "0.1") || 0.1;

export interface InsufficientFundsDetails {
  /** Amount (in AX tokens) the user is short by. */
  shortfall: number;
  required?: number;
  available?: number;
}

/**
 * Pulls the shortfall out of a `WALLET_INSUFFICIENT_FUNDS` API error.
 * Returns null for any other error.
 */
export function parseInsufficientFundsError(
  error: unknown,
  fallbackRequired?: number,
): InsufficientFundsDetails | null {
  if (!error || typeof error !== "object") return null;
  const e = error as { code?: string; message?: string; details?: Record<string, unknown> };
  const isMatch =
    e.code === WALLET_INSUFFICIENT_FUNDS ||
    (typeof e.message === "string" && e.message.includes(WALLET_INSUFFICIENT_FUNDS));
  if (!isMatch) return null;

  const d = e.details ?? {};
  const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
  const required = num(d.required ?? d.requiredAmount) ?? fallbackRequired;
  const available = num(d.available ?? d.balance);
  let shortfall = num(d.shortfall);
  if (shortfall === undefined && required !== undefined && available !== undefined) {
    shortfall = required - available;
  }
  if (shortfall === undefined || !isFinite(shortfall)) shortfall = required ?? 0;

  return { shortfall: Math.max(0, Number(shortfall.toFixed(7))), required, available };
}

/** Wallet deposit URL with the shortfall pre-filled and a return link for auto-retry. */
export function buildTopUpUrl(shortfall: number, returnTo: string): string {
  const params = new URLSearchParams({
    deposit: "1",
    asset: "ARENAX",
    amount: String(shortfall),
    returnTo,
  });
  return `/wallet?${params.toString()}`;
}

interface InsufficientFundsErrorProps {
  details: InsufficientFundsDetails;
  onTopUp: () => void;
}

/** Inline error shown in place of the generic toast for insufficient wallet funds (#1703). */
export function InsufficientFundsError({ details, onTopUp }: InsufficientFundsErrorProps) {
  const { currency } = useCurrencyPreference();
  const { data: rates } = useExchangeRates("USD");

  const fiat = useMemo(() => {
    const usd = details.shortfall * AX_USD_RATE;
    try {
      const value = rates ? convert(usd, "USD", currency, rates.rates).converted : usd;
      return formatCurrency(value, rates ? currency : "USD");
    } catch {
      return formatCurrency(usd, "USD");
    }
  }, [details.shortfall, rates, currency]);

  const ax = details.shortfall.toLocaleString(undefined, { maximumFractionDigits: 7 });

  return (
    <div
      className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm space-y-3"
      role="alert"
      data-testid="insufficient-funds-error"
    >
      <p className="font-semibold flex items-center gap-1.5 text-destructive">
        <AlertCircle className="h-4 w-4" />
        Insufficient wallet balance
      </p>
      <p className="text-xs text-muted-foreground">
        You need <strong className="text-foreground">{ax} AX</strong>{" "}
        <span>(≈ {fiat})</span> more to register for this tournament.
      </p>
      <Button onClick={onTopUp} className="w-full min-h-[44px] gap-2">
        <Wallet className="h-4 w-4" />
        Top Up Wallet
      </Button>
    </div>
  );
}
