import fs from 'node:fs';
import path from 'node:path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { getCorrelationId } from './correlation.service';

// Logger is initialised before initEnv() runs (it is imported by env.ts
// indirectly), so we fall back to process.env directly here. All other
// services should use getEnv() instead.
const logDirectory =
    process.env.LOG_DIR ?? path.resolve(process.cwd(), 'logs');
const logLevel = process.env.LOG_LEVEL ?? 'info';
const maxSize = process.env.LOG_MAX_SIZE ?? '20m';
const maxFiles = process.env.LOG_MAX_FILES ?? '14d';

if (!fs.existsSync(logDirectory)) {
    fs.mkdirSync(logDirectory, { recursive: true });
}

/**
 * Winston format that injects the active `correlation_id` from the
 * AsyncLocalStorage context into every structured log entry.
 * Falls back gracefully when called outside a request context.
 */
const correlationFormat = winston.format((info) => {
    const id = getCorrelationId();
    if (id) info.correlation_id = id;
    return info;
});

const baseFormat = winston.format.combine(
    correlationFormat(),
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
);

const transports: winston.transport[] = [
    new winston.transports.Console({
        level: logLevel,
        format: winston.format.combine(
            correlationFormat(),
            winston.format.colorize(),
            winston.format.timestamp(),
            winston.format.printf(({ level, message, timestamp, correlation_id, ...metadata }) => {
                const cid = correlation_id ? ` [${correlation_id}]` : '';
                const metadataPayload =
                    Object.keys(metadata).length > 0
                        ? ` ${JSON.stringify(metadata)}`
                        : '';
                return `${timestamp} ${level}${cid}: ${message}${metadataPayload}`;
            })
        )
    }),
    new DailyRotateFile({
        dirname: logDirectory,
        filename: 'application-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize,
        maxFiles,
        level: 'info',
        format: baseFormat
    }),
    new DailyRotateFile({
        dirname: logDirectory,
        filename: 'error-%DATE%.log',
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize,
        maxFiles,
        level: 'error',
        format: baseFormat
    })
];

export const logger = winston.createLogger({
    level: logLevel,
    format: baseFormat,
    defaultMeta: {
        service: 'arenax-server',
        environment: process.env.NODE_ENV ?? 'development'
    },
    transports
});

export const SLOW_QUERY_WARN_MS = 100;
export const SLOW_QUERY_ERROR_MS = 500;

/**
 * Logs a Prisma query whose duration exceeded the slow-query threshold.
 * Queries over 500ms are logged at `error`; queries over 100ms at `warn`.
 * The correlation_id is injected automatically by `correlationFormat`.
 */
export function logSlowQuery(params: {
    model: string;
    operation: string;
    durationMs: number;
}): void {
    const level = params.durationMs > SLOW_QUERY_ERROR_MS ? 'error' : 'warn';
    logger.log(level, 'Slow query detected', {
        model: params.model,
        operation: params.operation,
        duration_ms: params.durationMs
    });
}

// ---------------------------------------------------------------------------
// Sentry integration (#1691)
// ---------------------------------------------------------------------------

let sentrySdk: any = null;
let sentryInitialized = false;

export interface SentryErrorContext {
    statusCode: number;
    userId?: string;
    correlationId?: string;
    path?: string;
    method?: string;
    errorCode?: string;
}

/**
 * Initialise the Sentry Node SDK when `SENTRY_DSN` is configured.
 * Silently disabled when `SENTRY_DSN` is unset so missing config never crashes.
 */
export function initSentry(): boolean {
    const dsn = process.env.SENTRY_DSN?.trim();
    if (!dsn) {
        sentryInitialized = false;
        return false;
    }

    if (sentryInitialized) {
        return true;
    }

    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const Sentry = require('@sentry/node');
        Sentry.init({
            dsn,
            environment: process.env.NODE_ENV ?? 'development',
            tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
        });
        sentrySdk = Sentry;
        sentryInitialized = true;
        logger.info('Sentry SDK initialised');
        return true;
    } catch (error) {
        logger.warn('Sentry SDK unavailable; error reporting to Sentry is disabled', { error });
        sentrySdk = null;
        sentryInitialized = false;
        return false;
    }
}

export function isSentryEnabled(): boolean {
    return sentryInitialized && sentrySdk !== null;
}

/**
 * Capture a 5xx error in Sentry with user ID, correlation ID, request path,
 * and HTTP method context tags. 4xx client errors are filtered out.
 */
export function captureSentryException(err: unknown, context: SentryErrorContext): void {
    // Filter out 4xx errors to reduce noise
    if (context.statusCode >= 400 && context.statusCode < 500) {
        return;
    }

    if (!isSentryEnabled()) {
        return;
    }

    try {
        sentrySdk.withScope((scope: any) => {
            if (context.userId) {
                scope.setUser({ id: context.userId });
                scope.setTag('user_id', context.userId);
            }
            if (context.correlationId) {
                scope.setTag('correlation_id', context.correlationId);
            }
            if (context.path) {
                scope.setTag('request_path', context.path);
            }
            if (context.method) {
                scope.setTag('http_method', context.method);
            }
            if (context.errorCode) {
                scope.setTag('error_code', context.errorCode);
            }
            scope.setTag('status_code', String(context.statusCode));
            sentrySdk.captureException(err instanceof Error ? err : new Error(String(err)));
        });
    } catch (captureErr) {
        logger.warn('Failed to send exception to Sentry', { captureErr });
    }
}

/**
 * Sentry request handler middleware — should be registered before all routes.
 */
export function sentryRequestHandler() {
    if (isSentryEnabled() && sentrySdk?.Handlers?.requestHandler) {
        return sentrySdk.Handlers.requestHandler();
    }
    return (_req: any, _res: any, next: any) => next();
}

/**
 * Sentry error handler middleware — should be registered after all routes.
 * Filters out 4xx errors and forwards all errors to the next error handler.
 */
export function sentryErrorHandler() {
    return (err: any, req: any, _res: any, next: any) => {
        const statusCode =
            typeof err?.statusCode === 'number'
                ? err.statusCode
                : typeof err?.status === 'number'
                    ? err.status
                    : 500;

        captureSentryException(err, {
            statusCode,
            userId: req?.user?.id,
            correlationId: req?.correlationId ?? req?.requestId ?? getCorrelationId(),
            path: req?.originalUrl ?? req?.path,
            method: req?.method,
            errorCode: err?.code,
        });

        next(err);
    };
}
