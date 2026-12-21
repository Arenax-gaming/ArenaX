/**
 * Stellar QR payload normalisation (#1670).
 *
 * Wallet apps emit several QR payload shapes for a Stellar address:
 *  – the bare 56-character public key,
 *  – a lowercase variant,
 *  – a payment URI such as `web+stellar:pay?destination=G…&amount=10`,
 *  – a JSON envelope carrying the address under a conventional key.
 *
 * `extractStellarAddress` returns the canonical (uppercase) Stellar public key
 * when the payload contains exactly one, or null when it does not — the caller
 * uses that null to surface an "invalid QR code" message.
 */

import { isValidStellarAddress } from "@/utils/validation";

/** Bare or embedded 56-character Stellar key, optionally lowercase. */
const EMBEDDED_ADDRESS_PATTERN = /[Gg][A-Za-z2-7]{55}/g;

/** Query-string keys that may carry the destination address. */
const URI_ADDRESS_KEYS = [
  "destination",
  "address",
  "recipient",
  "account",
  "to",
] as const;

/** JSON envelope keys that may carry the destination address. */
const JSON_ADDRESS_KEYS = [
  "address",
  "destination",
  "stellar_address",
  "account",
  "publicKey",
  "public_key",
] as const;

function normalizeAddress(candidate: string): string | null {
  const normalized = candidate.trim().toUpperCase();
  return isValidStellarAddress(normalized) ? normalized : null;
}

function extractFromUri(raw: string): string | null {
  const queryIndex = raw.indexOf("?");
  if (queryIndex < 0) return null;
  try {
    const params = new URLSearchParams(raw.slice(queryIndex + 1));
    for (const key of URI_ADDRESS_KEYS) {
      const value = params.get(key);
      if (!value) continue;
      const hit = normalizeAddress(value);
      if (hit) return hit;
    }
  } catch {
    return null;
  }
  return null;
}

function extractFromJson(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const key of JSON_ADDRESS_KEYS) {
      const value = parsed[key];
      if (typeof value !== "string") continue;
      const hit = normalizeAddress(value);
      if (hit) return hit;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts a validated Stellar public key from a decoded QR payload.
 * Returns the canonical uppercase address, or null when the payload does not
 * contain a valid Stellar address.
 */
export function extractStellarAddress(payload: string): string | null {
  if (typeof payload !== "string") return null;
  const raw = payload.trim();
  if (raw.length === 0) return null;

  const direct = normalizeAddress(raw);
  if (direct) return direct;

  const fromUri = extractFromUri(raw);
  if (fromUri) return fromUri;

  const fromJson = extractFromJson(raw);
  if (fromJson) return fromJson;

  const embedded = raw.match(EMBEDDED_ADDRESS_PATTERN);
  if (embedded) {
    for (const candidate of embedded) {
      const hit = normalizeAddress(candidate);
      if (hit) return hit;
    }
  }

  return null;
}
