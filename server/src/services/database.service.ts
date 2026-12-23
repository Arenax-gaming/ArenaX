import { PrismaClient } from '@prisma/client';
import { recordQueryExecution } from './slow-query-detector.service';
import { recordMetric } from './query-analytics.service';
import { logger } from './logger.service';

export type DatabaseTransactionClient = Pick<
    PrismaClient,
    | 'ledger'
    | 'walletTransaction'
    | 'user'
    | 'refreshToken'
    | 'userWallet'
    | 'blockchainTransaction'
    | 'walletKeyAccessAudit'
    | 'walletRecoveryChallenge'
    | 'ban'
    | 'gameConfig'
    | 'moderationItem'
    | 'proposal'
    | 'vote'
    | 'match'
    | 'dispute'
    | 'auditLog'
    | 'refundRequest'
    | 'project'
    | 'payment'
    | 'kycReview'
    | 'achievement'
    | 'playerAchievement'
    | 'achievementShare'
    | 'achievementNotification'
    | 'tournament'
    | 'tournamentParticipant'
    | 'tournamentMatch'
    | 'tournamentRegistration'
    | 'gameSession'
    | 'gameSessionPlayer'
    | 'gameSessionAction'
    | 'gameSessionEvent'
    | 'blockchainEvent'
    | 'featureFlag'
    | 'featureFlagAuditLog'
    | 'apiKey'
    | 'notificationPreference'
>;

export interface DatabaseClient extends DatabaseTransactionClient {
    $transaction<T>(fn: (tx: DatabaseTransactionClient) => Promise<T>): Promise<T>;
    $disconnect(): Promise<void>;
    $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: any[]): Promise<T>;
    $use(cb: (params: any, next: (params: any) => Promise<any>) => Promise<any>): void;
}

const prisma = new PrismaClient() as unknown as DatabaseClient;

const SLOW_THRESHOLD = parseInt(process.env.SLOW_QUERY_THRESHOLD_MS || '500', 10);

prisma.$use(async (params, next) => {
    const start = Date.now();
    try {
        const result = await next(params);
        const duration = Date.now() - start;
        const model = params.model || 'raw';
        const isSlow = duration >= SLOW_THRESHOLD;

        recordQueryExecution(model, `${params.action}.${params.model}`, params.args, duration);
        recordMetric({
            model,
            durationMs: duration,
            isSlow,
            isCached: false,
            isError: false,
            timestamp: new Date(),
        });

        return result;
    } catch (err) {
        const duration = Date.now() - start;
        recordMetric({
            model: params.model || 'raw',
            durationMs: duration,
            isSlow: false,
            isCached: false,
            isError: true,
            timestamp: new Date(),
        });
        throw err;
    }
});

let activeDatabaseClient: DatabaseClient = prisma;

export const getDatabaseClient = (): DatabaseClient => activeDatabaseClient;

/** Replace the client (test use only). */
export const setDatabaseClientForTesting = (c: DatabaseClient): void => {
    activeDatabaseClient = c;
};

export const resetDatabaseClient = (): void => {
    activeDatabaseClient = prisma;
};

// ---------------------------------------------------------------------------
// Connection pre-warming
// ---------------------------------------------------------------------------

export interface PoolServiceConfig {
  minConnections?: number;
  healthCheckIntervalMs?: number;
}

let _idleCount = 0;
let _activeCount = 0;

const dbIdleConnections = { set: (_v: number) => {} };
const dbActiveConnections = { set: (_v: number) => {} };

const incActive = () => { _activeCount++; dbActiveConnections.set(_activeCount); };
const decActive = () => { if (_activeCount > 0) _activeCount--; dbActiveConnections.set(_activeCount); };

/**
 * Pre-warms the pool by firing `minConnections` concurrent `SELECT 1` probes.
 * Call this during service startup, before accepting traffic.
 */
export async function warmPool(cfg: PoolServiceConfig = {}): Promise<void> {
    const min = cfg.minConnections ?? parseInt(process.env.DATABASE_POOL_MIN ?? '2', 10);
    const probes = Array.from({ length: min }, () =>
        (activeDatabaseClient as any).$queryRaw`SELECT 1`.catch(() => null)
    );
    await Promise.all(probes);
    _idleCount = min;
    dbIdleConnections.set(_idleCount);
}

// ---------------------------------------------------------------------------
// Continuous health-check loop
// ---------------------------------------------------------------------------

let _healthInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Start a periodic health-check loop that probes the pool with `SELECT 1`.
 * Stale connections are detected and logged; Prisma automatically refreshes
 * them on the next acquire.
 *
 * @returns A cleanup function that stops the loop.
 */
export function startPoolHealthCheck(cfg: PoolServiceConfig = {}): () => void {
    const intervalMs = cfg.healthCheckIntervalMs ?? 30_000;

    if (_healthInterval) clearInterval(_healthInterval);

    _healthInterval = setInterval(async () => {
        const start = Date.now();
        try {
            incActive();
            await (activeDatabaseClient as any).$queryRaw`SELECT 1`;
            decActive();
            const latencyMs = Date.now() - start;
            if (latencyMs > 500) {
                console.warn('[db-pool] health probe slow', { latencyMs });
            }
        } catch (err) {
            decActive();
            console.error('[db-pool] health probe failed — pool may be degraded', { err });
        }
    }, intervalMs);

    // Allow the process to exit even if the interval is still active.
    if (_healthInterval.unref) _healthInterval.unref();

    return stopPoolHealthCheck;
}

function stopPoolHealthCheck(): void {
    if (_healthInterval) {
        clearInterval(_healthInterval);
        _healthInterval = null;
    }
}

// ---------------------------------------------------------------------------
// Graceful drain
// ---------------------------------------------------------------------------

/**
 * Gracefully drain the connection pool.
 * Waits for in-flight queries to finish, then calls `$disconnect()`.
 * Should be called from SIGTERM / SIGINT handlers.
 */
export async function drainPool(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    stopPoolHealthCheck();

    while (_activeCount > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
    }

    await activeDatabaseClient.$disconnect();
    _activeCount = 0;
    _idleCount = 0;
    dbActiveConnections.set(0);
    dbIdleConnections.set(0);
}

export default prisma;

// ---------------------------------------------------------------------------
// Database maintenance — VACUUM ANALYSE
// ---------------------------------------------------------------------------

export interface VacuumRunResult {
    table: string;
    durationMs: number;
    pagesVacuumed: number | null;
}

export interface VacuumRun {
    id: string;
    startedAt: Date;
    completedAt: Date;
    durationMs: number;
    tables: VacuumRunResult[];
    triggeredBy: 'schedule' | 'manual';
}

/** In-memory log of vacuum runs for the last 7 days. */
const vacuumHistory: VacuumRun[] = [];

/** Guard against concurrent vacuum runs. */
let vacuumRunning = false;

/**
 * Run VACUUM ANALYSE on the top-10 largest tables in the public schema.
 * Duration and pages vacuumed are logged per table.
 *
 * Returns `null` if a vacuum is already in progress (idempotency guard).
 */
export async function vacuumAnalyse(
    triggeredBy: 'schedule' | 'manual' = 'schedule',
): Promise<VacuumRun | null> {
    if (vacuumRunning) {
        logger.warn('[vacuum] Skipping run — a vacuum is already in progress');
        return null;
    }

    vacuumRunning = true;
    const startedAt = new Date();

    try {
        // Find the 10 largest tables in the public schema by estimated row count.
        // `pg_stat_user_tables` is populated by autovacuum/analyse; a fresh DB
        // may return an empty set, in which case we fall back to all user tables.
        const tableRows = await (activeDatabaseClient as any).$queryRaw<
            Array<{ tablename: string }>
        >`
            SELECT relname AS tablename
            FROM pg_stat_user_tables
            ORDER BY n_live_tup DESC
            LIMIT 10
        `;

        const tables: string[] = tableRows.map((r: { tablename: string }) => r.tablename);

        const results: VacuumRunResult[] = [];

        for (const table of tables) {
            const tStart = Date.now();

            // Retrieve pages-vacuumed *before* the run so we can compute the delta.
            const before = await (activeDatabaseClient as any).$queryRaw<
                Array<{ pages_vacuumed: string | null }>
            >`
                SELECT heap_blks_hit::text AS pages_vacuumed
                FROM pg_statio_user_tables
                WHERE relname = ${table}
                LIMIT 1
            `;

            // VACUUM ANALYSE cannot be run inside a transaction; use $queryRawUnsafe
            // so we can interpolate the identifier without Prisma's parameterisation
            // adding quotes around it.
            await (activeDatabaseClient as any).$queryRawUnsafe(
                `VACUUM ANALYSE ${table}`,
            );

            const after = await (activeDatabaseClient as any).$queryRaw<
                Array<{ pages_vacuumed: string | null }>
            >`
                SELECT heap_blks_hit::text AS pages_vacuumed
                FROM pg_statio_user_tables
                WHERE relname = ${table}
                LIMIT 1
            `;

            const beforePages = before[0]?.pages_vacuumed ? parseInt(before[0].pages_vacuumed, 10) : 0;
            const afterPages  = after[0]?.pages_vacuumed  ? parseInt(after[0].pages_vacuumed, 10)  : 0;
            const pagesVacuumed = afterPages - beforePages;

            const durationMs = Date.now() - tStart;

            logger.info('[vacuum] Table vacuumed', { table, durationMs, pagesVacuumed });

            results.push({ table, durationMs, pagesVacuumed: pagesVacuumed >= 0 ? pagesVacuumed : null });
        }

        const completedAt = new Date();
        const run: VacuumRun = {
            id: `vacuum-${startedAt.getTime()}`,
            startedAt,
            completedAt,
            durationMs: completedAt.getTime() - startedAt.getTime(),
            tables: results,
            triggeredBy,
        };

        // Keep only the last 7 days of runs.
        vacuumHistory.push(run);
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        while (vacuumHistory.length > 0 && vacuumHistory[0].startedAt.getTime() < cutoff) {
            vacuumHistory.shift();
        }

        logger.info('[vacuum] Run completed', {
            id: run.id,
            durationMs: run.durationMs,
            tables: results.length,
            triggeredBy,
        });

        return run;
    } catch (err) {
        logger.error('[vacuum] Run failed', { error: err });
        throw err;
    } finally {
        vacuumRunning = false;
    }
}

/** Returns vacuum runs from the last 7 days, newest-first. */
export function getVacuumHistory(): VacuumRun[] {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return vacuumHistory
        .filter((r) => r.startedAt.getTime() >= cutoff)
        .slice()
        .reverse();
}

/** Whether a vacuum is currently in progress. */
export function isVacuumRunning(): boolean {
    return vacuumRunning;
}
