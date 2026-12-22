import { Request, Response, NextFunction } from 'express';
import { z, ZodType, ZodError } from 'zod';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ValidationTarget = 'body' | 'query' | 'params' | 'headers';

export interface ValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
  headers?: ZodType;
}

export interface ValidationOptions {
  /** When true, strips unknown keys from input before passing to handler. */
  stripUnknown?: boolean;
  /** Custom error message prefix. */
  message?: string;
}

// ---------------------------------------------------------------------------
// Validation Result interface
// ---------------------------------------------------------------------------

export interface ValidationResult<T = unknown> {
  valid: boolean;
  parsed?: T;
  errors?: ValidationError[];
}

interface ValidationError {
  field: string;
  message: string;
  code: string;
}

// ---------------------------------------------------------------------------
// Timezone validation & UTC conversion helpers
// ---------------------------------------------------------------------------

const HAS_EXPLICIT_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Validate whether a string is a recognised IANA timezone identifier
 * (e.g. `UTC`, `Africa/Lagos`, `America/New_York`).
 */
export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert a date/datetime string interpreted in the given IANA `timezone`
 * (defaulting to `UTC`) into a UTC `Date` instance.
 *
 * - If `dateStr` already carries an explicit offset (`Z` or `±HH:MM`), it is
 *   parsed directly.
 * - Otherwise it is treated as wall-clock time in `timezone` and shifted to UTC.
 */
export function convertDateToUtc(dateStr: string, timezone: string = 'UTC'): Date {
  if (!isValidTimezone(timezone)) {
    throw new Error(`Unrecognised timezone "${timezone}". Provide a valid IANA timezone (e.g. "UTC", "Africa/Lagos").`);
  }

  if (HAS_EXPLICIT_OFFSET.test(dateStr)) {
    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid date value "${dateStr}"`);
    }
    return parsed;
  }

  // Parse naive ISO-like date: YYYY-MM-DD or YYYY-MM-DDTHH:mm[:ss[.sss]]
  const match = dateStr.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/
  );
  if (!match) {
    const fallback = new Date(dateStr);
    if (Number.isNaN(fallback.getTime())) {
      throw new Error(`Invalid date value "${dateStr}"`);
    }
    return fallback;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const ms = match[7] !== undefined ? Number(match[7].padEnd(3, '0')) : 0;

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second, ms);

  if (timezone === 'UTC' || timezone === 'Etc/UTC') {
    return new Date(utcGuess);
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date(utcGuess));
  const getPart = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');

  const tzHour = getPart('hour') === 24 ? 0 : getPart('hour');
  const tzAsUtc = Date.UTC(
    getPart('year'),
    getPart('month') - 1,
    getPart('day'),
    tzHour,
    getPart('minute'),
    getPart('second'),
    ms
  );

  const offsetMs = tzAsUtc - utcGuess;
  return new Date(utcGuess - offsetMs);
}

/**
 * Express middleware that validates an optional `timezone` query parameter
 * (defaulting to `UTC`) and converts `from`, `to`, `startDate`, and `endDate`
 * query parameters to UTC ISO strings before passing control to route handlers.
 */
export function validateDateRangeTimezone(req: Request, res: Response, next: NextFunction): void {
  const rawTimezone = req.query.timezone;
  const timezone = typeof rawTimezone === 'string' && rawTimezone.trim() !== ''
    ? rawTimezone.trim()
    : 'UTC';

  if (!isValidTimezone(timezone)) {
    res.status(400).json({
      error: 'Invalid timezone',
      code: 'INVALID_TIMEZONE',
      message: `Unrecognised timezone "${timezone}". Please provide a valid IANA timezone (e.g. "UTC", "Africa/Lagos").`,
    });
    return;
  }

  const dateFields = ['from', 'to', 'startDate', 'endDate'] as const;
  for (const field of dateFields) {
    const raw = req.query[field];
    if (typeof raw === 'string' && raw.trim() !== '') {
      try {
        (req.query as Record<string, unknown>)[field] = convertDateToUtc(raw.trim(), timezone).toISOString();
      } catch (err: any) {
        res.status(400).json({
          error: 'Invalid date parameter',
          code: 'INVALID_DATE',
          message: err?.message ?? `Invalid date value for "${field}"`,
        });
        return;
      }
    }
  }

  (req.query as Record<string, unknown>).timezone = timezone;
  next();
}

// ---------------------------------------------------------------------------
// Middleware factory
// ---------------------------------------------------------------------------

/**
 * Express middleware that validates request body, query, params, and/or headers
 * against Zod schemas.
 *
 * Query params are replaced with their parsed values, so string input is
 * coerced to the types declared in the `query` schema.
 *
 * Usage:
 * ```ts
 * router.post('/users', validate({ body: createUserSchema }), handler);
 * router.get('/users/:id', validate({ params: idParamSchema }), handler);
 * ```
 */
export function validate(schemas: ValidationSchemas, options: ValidationOptions = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const errors: { target: ValidationTarget; errors: ValidationError[] }[] = [];

    for (const [target, schema] of Object.entries(schemas) as [ValidationTarget, ZodType][]) {
      const input = req[target as keyof Request] as Record<string, unknown>;
      const result = schema.safeParse(input);

      if (!result.success) {
        const fieldErrors = formatZodErrors(result.error, target);
        errors.push({ target, errors: fieldErrors });
      } else if (options.stripUnknown) {
        // Replace request data with parsed data (strips unknown keys)
        (req[target as keyof Request] as Record<string, unknown>) = result.data;
      } else if (target === 'query') {
        // Query params always arrive as strings, so hand the coerced values and
        // defaults to the handler while keeping keys the schema doesn't know.
        (req as { query: unknown }).query = { ...input, ...result.data };
      }
    }

    if (errors.length > 0) {
      const prefix = options.message ?? 'Validation failed';
      res.status(400).json({
        error: prefix,
        code: 'VALIDATION_ERROR',
        details: errors,
      });
      return;
    }

    next();
  };
}

// ---------------------------------------------------------------------------
// Validation helper (for non-middleware usage, e.g. service layer)
// ---------------------------------------------------------------------------

/**
 * Validate data directly against a Zod schema, returning a typed result.
 */
export function validateData<T>(schema: ZodType<T>, data: unknown): ValidationResult<T> {
  const result = schema.safeParse(data);

  if (result.success) {
    return { valid: true, parsed: result.data };
  }

  return {
    valid: false,
    errors: formatZodErrors(result.error, 'data'),
  };
}

// ---------------------------------------------------------------------------
// Utility: parse Zod errors into field-level error array
// ---------------------------------------------------------------------------

function formatZodErrors(error: ZodError, _target: string): ValidationError[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : _target,
    message: issue.message,
    code: issue.code,
  }));
}

// ---------------------------------------------------------------------------
// Common reusable schemas
// ---------------------------------------------------------------------------

export const commonSchemas = {
  /** UUID v4 validation */
  uuid: z.string().uuid('Invalid UUID format'),

  /** Pagination query params */
  pagination: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }),

  /** Sort direction */
  sortOrder: z.enum(['asc', 'desc']).default('desc'),

  /** Date range filter with optional IANA timezone support (defaults to UTC) */
  dateRange: z
    .object({
      from: z.string().optional(),
      to: z.string().optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      timezone: z
        .string()
        .default('UTC')
        .refine((tz) => isValidTimezone(tz), {
          message: 'Unrecognised timezone. Provide a valid IANA timezone (e.g. "UTC", "Africa/Lagos").',
        }),
    })
    .transform((data) => {
      const tz = data.timezone || 'UTC';
      return {
        ...data,
        timezone: tz,
        ...(data.from ? { from: convertDateToUtc(data.from, tz).toISOString() } : {}),
        ...(data.to ? { to: convertDateToUtc(data.to, tz).toISOString() } : {}),
        ...(data.startDate ? { startDate: convertDateToUtc(data.startDate, tz).toISOString() } : {}),
        ...(data.endDate ? { endDate: convertDateToUtc(data.endDate, tz).toISOString() } : {}),
      };
    }),

  /** Wallet address (alphanumeric, 56 chars typical of Stellar) */
  walletAddress: z.string().regex(/^[A-Z0-9]{56}$/, 'Invalid wallet address format'),

  /** Match status */
  matchStatus: z.enum(['CREATED', 'STARTED', 'COMPLETED', 'DISPUTED', 'FINALIZED']).optional(),

  /** Tournament status */
  tournamentStatus: z.enum([
    'PENDING',
    'REGISTRATION_OPEN',
    'REGISTRATION_CLOSED',
    'IN_PROGRESS',
    'COMPLETED',
    'CANCELLED',
  ]).optional(),

  /** Email */
  email: z.string().email('Invalid email format'),

  /** Username (3-30 chars, alphanumeric and underscores) */
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .max(30, 'Username must be at most 30 characters')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username can only contain letters, numbers, and underscores'),
};

// ---------------------------------------------------------------------------
// Pre-built schemas for common endpoints
// ---------------------------------------------------------------------------

/** Create tournament schema */
export const createTournamentSchema = z.object({
  name: z.string().min(3).max(100),
  description: z.string().max(2000).optional(),
  format: z.enum(['SINGLE_ELIMINATION', 'DOUBLE_ELIMINATION', 'ROUND_ROBIN', 'SWISS']),
  gameId: z.string(),
  gameModeId: z.string(),
  maxPlayers: z.number().int().min(2).max(512),
  minPlayers: z.number().int().min(2).optional().default(2),
  entryFee: z.string().optional(),
  prizeDistribution: z.record(z.any()).optional(),
  registrationStart: z.string().datetime(),
  registrationEnd: z.string().datetime(),
  startDate: z.string().datetime(),
  settings: z.record(z.any()).optional(),
});

/** Update tournament schema */
export const updateTournamentSchema = z.object({
  name: z.string().min(3).max(100).optional(),
  description: z.string().max(2000).optional(),
  status: z.enum(['PENDING', 'REGISTRATION_OPEN', 'REGISTRATION_CLOSED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
  maxPlayers: z.number().int().min(2).max(512).optional(),
  prizePool: z.string().optional(),
  prizeDistribution: z.record(z.any()).optional(),
  settings: z.record(z.any()).optional(),
});

/** Create match schema */
export const createMatchSchema = z.object({
  playerAId: z.string(),
  playerBId: z.string(),
  metadata: z.record(z.any()).optional(),
});

/** Register user schema */
export const registerUserSchema = z.object({
  email: commonSchemas.email,
  username: commonSchemas.username,
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

/** Login schema */
export const loginSchema = z.object({
  email: z.string().email().optional(),
  username: z.string().optional(),
  password: z.string(),
}).refine((data) => data.email || data.username, {
  message: 'Email or username is required',
});

/** Create wallet transaction schema */
export const walletTransactionSchema = z.object({
  currency: z.enum(['XLM', 'USDC', 'AX']),
  amount: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid amount format'),
  type: z.enum(['CREDIT', 'DEBIT', 'ESCROW_LOCK', 'ESCROW_RELEASE', 'ESCROW_SLASH', 'PLATFORM_FEE', 'PRIZE_POOL_FUND']),
  matchId: z.string().optional(),
  note: z.string().max(500).optional(),
});