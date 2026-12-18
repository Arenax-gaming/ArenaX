import { Request, Response, NextFunction } from 'express';
import Redis from 'ioredis';
import { getRateLimitRedisClient } from './rate-limit.middleware';
import { logger } from '../services/logger.service';

export const DEDUP_TTL_SECONDS = 24 * 60 * 60; // 24 hours
export const DEDUP_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const KEY_PREFIX = 'dedup:req:';

export interface CachedDedupResponse {
  statusCode: number;
  body: unknown;
  contentType?: string;
}

interface MemoryEntry {
  value: CachedDedupResponse;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryEntry>();
const inFlightRequests = new Map<string, Promise<CachedDedupResponse | null>>();

function getMemoryCached(key: string): CachedDedupResponse | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value;
}

function setMemoryCached(key: string, value: CachedDedupResponse, ttlSeconds: number): void {
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

async function readCachedResponse(
  redis: Redis | null,
  key: string,
): Promise<CachedDedupResponse | null> {
  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) {
        return JSON.parse(raw) as CachedDedupResponse;
      }
    } catch (err) {
      logger.warn('Dedup Redis read failed; falling back to memory cache', { key, err });
    }
  }
  return getMemoryCached(key);
}

async function writeCachedResponse(
  redis: Redis | null,
  key: string,
  response: CachedDedupResponse,
  ttlSeconds: number,
): Promise<void> {
  setMemoryCached(key, response, ttlSeconds);
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(response), 'EX', ttlSeconds);
    } catch (err) {
      logger.warn('Dedup Redis write failed; response cached in memory only', { key, err });
    }
  }
}

function sendCachedResponse(res: Response, cached: CachedDedupResponse): void {
  res.setHeader('X-Dedup-Replayed', 'true');
  if (cached.contentType) {
    res.setHeader('Content-Type', cached.contentType);
  }
  res.status(cached.statusCode);
  if (typeof cached.body === 'object' && cached.body !== null) {
    res.json(cached.body);
  } else {
    res.send(cached.body);
  }
}

export interface DedupMiddlewareOptions {
  redisClient?: Redis | null;
  ttlSeconds?: number;
}

/**
 * Express middleware that deduplicates `POST`, `PUT`, and `PATCH` requests
 * carrying an `X-Request-ID` header.
 *
 * - Requests without `X-Request-ID` pass straight through (backward-compatible).
 * - Duplicate requests return the cached response without re-executing the handler.
 * - Concurrent requests with the same `X-Request-ID` are serialized so only one
 *   executes the handler and waiters receive the resulting cached response.
 * - Cached entries expire after 24 hours (`DEDUP_TTL_SECONDS`).
 */
export function createDedupMiddleware(options: DedupMiddlewareOptions = {}) {
  const ttlSeconds = options.ttlSeconds ?? DEDUP_TTL_SECONDS;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!DEDUP_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const requestId = req.header('X-Request-ID')?.trim();
    if (!requestId) {
      next();
      return;
    }

    const redis = options.redisClient !== undefined ? options.redisClient : getRateLimitRedisClient();
    const cacheKey = `${KEY_PREFIX}${requestId}`;

    // 1. Check if a completed response is already cached
    const existing = await readCachedResponse(redis, cacheKey);
    if (existing) {
      sendCachedResponse(res, existing);
      return;
    }

    // 2. Serialize concurrent requests with the same X-Request-ID
    const pending = inFlightRequests.get(cacheKey);
    if (pending) {
      const resolved = await pending;
      if (resolved) {
        sendCachedResponse(res, resolved);
        return;
      }
      // If the in-flight request failed without caching, fall through and execute
    }

    // 3. Register this request as in-flight and intercept the response
    let resolveInFlight!: (value: CachedDedupResponse | null) => void;
    const inFlightPromise = new Promise<CachedDedupResponse | null>((resolve) => {
      resolveInFlight = resolve;
    });
    inFlightRequests.set(cacheKey, inFlightPromise);

    let captured = false;
    const finalize = (body: unknown) => {
      if (captured) return;
      captured = true;
      const entry: CachedDedupResponse = {
        statusCode: res.statusCode,
        body,
        contentType: res.getHeader('Content-Type')?.toString(),
      };
      void writeCachedResponse(redis, cacheKey, entry, ttlSeconds).finally(() => {
        resolveInFlight(entry);
        inFlightRequests.delete(cacheKey);
      });
    };

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      finalize(body);
      return originalJson(body);
    }) as Response['json'];

    const originalSend = res.send.bind(res);
    res.send = ((body?: unknown) => {
      finalize(body);
      return originalSend(body);
    }) as Response['send'];

    res.on('close', () => {
      if (!captured) {
        captured = true;
        resolveInFlight(null);
        inFlightRequests.delete(cacheKey);
      }
    });

    next();
  };
}

export const dedupMiddleware = createDedupMiddleware();
