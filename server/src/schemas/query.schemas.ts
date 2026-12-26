/**
 * Zod schemas for every route that reads `req.query` (#1649).
 *
 * Express delivers query params as strings (or nested objects/arrays), so these
 * schemas also coerce values: pass one to `validate({ query })` and the handler
 * receives real numbers, booleans and dates. An empty value (`?page=`) is
 * treated the same as an absent one.
 */

import {
  Currency,
  KycStatus,
  RefundStatus,
  TournamentFormat,
  TournamentStatus,
} from '@prisma/client';
import { z, ZodTypeAny } from 'zod';
import { ANCHOR_CURRENCIES, AnchorCurrency } from '../services/anchor.service';
import { BASE_CURRENCY, CURRENCY_CATALOGUE, CurrencyCode } from '../services/currency.service';

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Treat an empty query value as if the param had not been sent. */
const param = <T extends ZodTypeAny>(schema: T) => z.preprocess(emptyToUndefined, schema);

const number = () => z.coerce.number({ invalid_type_error: 'Must be a number' });
const positiveInt = () => number().int().min(1);

const text = param(z.string().trim().optional());
const requiredText = param(z.string({ required_error: 'Required' }).trim());
const date = param(z.coerce.date({ errorMap: () => ({ message: 'Must be a valid date' }) }).optional());
const offset = param(number().int().min(0).optional());

/** `z.coerce.boolean()` turns the string "false" into `true`, so map explicitly. */
const boolean = param(
  z
    .enum(['true', 'false', '1', '0'], { errorMap: () => ({ message: 'Must be "true" or "false"' }) })
    .transform((value) => value === 'true' || value === '1')
    .optional(),
);

/** Page size that is capped, rather than rejected, above `max`. */
const cappedInt = (max: number) => positiveInt().transform((value) => Math.min(value, max));

const splitCommaList = (value: unknown): unknown =>
  typeof value === 'string'
    ? value.split(',').map((item) => item.trim()).filter(Boolean)
    : value;

// ---------------------------------------------------------------------------
// Tournaments
// ---------------------------------------------------------------------------

export const listTournamentsQuery = z.object({
  status: param(z.nativeEnum(TournamentStatus).optional()),
  format: param(z.nativeEnum(TournamentFormat).optional()),
  gameId: text,
  page: param(positiveInt().default(1)),
  limit: param(positiveInt().max(100).default(20)),
});

export const publicTournamentsQuery = z.object({
  page: param(positiveInt().optional()),
  limit: param(cappedInt(100).optional()),
});

// ---------------------------------------------------------------------------
// Auth, achievements, notifications, wallet, feature flags
// ---------------------------------------------------------------------------

/** Optional because the token may be sent in the body instead. */
export const verifyEmailQuery = z.object({ token: text });

export const listAchievementsQuery = z.object({ includeHidden: boolean });

export const listNotificationsQuery = z.object({ unreadOnly: boolean });

export const walletTransactionsQuery = z.object({
  currency: param(z.nativeEnum(Currency).optional()),
});

export const evaluateFlagQuery = z.object({
  userId: text,
  role: text,
  email: text,
  ip: text,
  region: text,
  beta: boolean,
  betaOnly: boolean,
  isBeta: boolean,
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const searchEntities = param(
  z.preprocess(
    splitCommaList,
    z.array(z.enum(['user', 'tournament', 'match', 'achievement'])).optional(),
  ),
);

export const searchQuery = z.object({
  q: requiredText,
  entity: searchEntities,
  tags: param(z.preprocess(splitCommaList, z.array(z.string()).optional())),
  page: param(positiveInt().default(1)),
  pageSize: param(cappedInt(100).default(20)),
  highlight: boolean,
});

export const autocompleteQuery = z.object({
  q: requiredText,
  entity: searchEntities,
});

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export const analyticsPeriodQuery = z.object({
  period: param(z.enum(['1h', '24h', '7d', '30d', 'all']).default('24h')),
});

export const cohortsQuery = z.object({
  days: param(positiveInt().default(7)),
});

export const privacyMetricsQuery = z.object({
  metrics: param(
    z.preprocess(
      splitCommaList,
      z.array(z.string()).default(['total_matches', 'unique_players', 'total_volume']),
    ),
  ),
  epsilon: param(number().positive().default(1)),
});

export const slowQueriesQuery = z.object({
  limit: param(cappedInt(200).default(50)),
  offset: param(number().int().min(0).default(0)),
});

// ---------------------------------------------------------------------------
// Currencies & anchors
// ---------------------------------------------------------------------------

const currencyCode = z.enum(Object.keys(CURRENCY_CATALOGUE) as [CurrencyCode, ...CurrencyCode[]]);

export const currencyRatesQuery = z.object({
  base: param(currencyCode.default(BASE_CURRENCY)),
});

export const convertCurrencyQuery = z.object({
  from: param(currencyCode),
  to: param(currencyCode),
  amount: param(number().finite().min(0)),
});

export const anchorQuoteQuery = z.object({
  currency: param(z.enum(ANCHOR_CURRENCIES as [AnchorCurrency, ...AnchorCurrency[]])),
  direction: param(z.enum(['deposit', 'withdrawal'])),
  amount: param(number().finite().positive()),
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export const listUsersQuery = z.object({
  role: text,
  status: param(z.enum(['active', 'banned', 'suspended']).optional()),
  search: text,
  limit: param(positiveInt().optional()),
  offset,
});

export const disputeEvidenceQuery = z.object({ asset: requiredText });

export const listAuditLogsQuery = z.object({
  adminId: text,
  action: text,
  targetType: text,
  targetId: text,
});

const auditFilters = z.object({
  userId: text,
  action: text,
  targetType: text,
  targetId: text,
  from: date,
  to: date,
});

export const searchAuditLogsQuery = auditFilters.extend({
  correlationId: text,
  limit: param(positiveInt().default(50)),
  offset: param(number().int().min(0).default(0)),
});

export const exportAuditLogsQuery = auditFilters.extend({
  format: param(z.enum(['json', 'csv']).default('json')),
});

export const replayAuditEventsQuery = z.object({
  targetType: requiredText,
  targetId: requiredText,
});

export const complianceReportQuery = z.object({ from: date, to: date });

export const listKycReviewsQuery = z.object({
  status: param(z.nativeEnum(KycStatus).optional()),
  limit: param(positiveInt().default(20)),
  offset: param(number().int().min(0).default(0)),
});

/** The parsed value is used as a Prisma `where`, so unknown keys must be stripped. */
export const listRefundsQuery = z.object({
  status: param(z.nativeEnum(RefundStatus).optional()),
  paymentId: text,
  operatorId: text,
});

export const accessControlAuditQuery = z.object({
  actorId: text,
  action: text,
  limit: param(positiveInt().optional()),
});
