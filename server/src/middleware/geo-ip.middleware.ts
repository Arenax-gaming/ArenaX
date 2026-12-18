import fs from 'node:fs';
import path from 'node:path';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../services/logger.service';

export interface GeoIpInfo {
  country: string;
  region: string;
}

const UNKNOWN_GEO: GeoIpInfo = { country: 'unknown', region: 'unknown' };
const WEEKLY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

interface MaxMindReader {
  get(ip: string): {
    country?: { iso_code?: string };
    subdivisions?: Array<{ iso_code?: string; names?: { en?: string } }>;
  } | null;
}

let cachedReader: MaxMindReader | null = null;
let loadedDbPath: string | null = null;
let updateTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Determine whether an IP address is missing, loopback, or in a private/reserved range.
 */
export function isPrivateOrMissingIp(ip?: string | null): boolean {
  if (!ip) return true;
  const cleaned = ip.trim().replace(/^::ffff:/, '');
  if (!cleaned || cleaned === '::1' || cleaned === 'localhost') return true;

  // IPv4 private / loopback / link-local ranges
  if (
    cleaned.startsWith('127.') ||
    cleaned.startsWith('10.') ||
    cleaned.startsWith('192.168.') ||
    cleaned.startsWith('169.254.') ||
    cleaned === '0.0.0.0'
  ) {
    return true;
  }

  const octets = cleaned.split('.');
  if (octets.length === 4) {
    const first = Number(octets[0]);
    const second = Number(octets[1]);
    if (first === 172 && second >= 16 && second <= 31) {
      return true;
    }
  }

  // IPv6 unique local / link-local
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }

  return false;
}

/**
 * Load the local MaxMind GeoLite2 database into memory.
 * Safe to call at startup; gracefully degrades to `unknown` if the file or
 * optional `maxmind` package is unavailable.
 */
export async function initGeoIpDatabase(
  dbPath: string = process.env.MAXMIND_DB_PATH || path.resolve(process.cwd(), 'data/GeoLite2-City.mmdb'),
): Promise<boolean> {
  try {
    if (!fs.existsSync(dbPath)) {
      logger.warn('Local MaxMind database not found; geo-IP lookups will default to unknown', { dbPath });
      return false;
    }

    // Dynamically require maxmind so the server does not crash if the native
    // optional dependency is not installed in a given environment.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const maxmind = require('maxmind');
    cachedReader = await maxmind.open(dbPath);
    loadedDbPath = dbPath;
    logger.info('Local MaxMind GeoIP database loaded into memory', { dbPath });
    return true;
  } catch (error) {
    logger.warn('Failed to load local MaxMind GeoIP database; defaulting to unknown', { dbPath, error });
    cachedReader = null;
    return false;
  }
}

/**
 * Resolve an IP address to `{ country, region }` using the in-memory MaxMind reader.
 * Never throws; returns `{ country: 'unknown', region: 'unknown' }` for private,
 * missing, or unresolvable IPs.
 */
export function resolveGeoIp(ip?: string | null): GeoIpInfo {
  if (isPrivateOrMissingIp(ip)) {
    return { ...UNKNOWN_GEO };
  }

  if (!cachedReader) {
    return { ...UNKNOWN_GEO };
  }

  try {
    const cleaned = (ip as string).trim().replace(/^::ffff:/, '');
    const record = cachedReader.get(cleaned);
    if (!record) {
      return { ...UNKNOWN_GEO };
    }

    const country = record.country?.iso_code || 'unknown';
    const region =
      record.subdivisions?.[0]?.iso_code ||
      record.subdivisions?.[0]?.names?.en ||
      'unknown';

    return { country, region };
  } catch {
    return { ...UNKNOWN_GEO };
  }
}

/**
 * Extract the client IP address from an Express request.
 */
function extractClientIp(req: Request): string | undefined {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].trim();
  }
  return req.ip || req.socket?.remoteAddress;
}

/**
 * Express middleware that resolves the client IP to a country code and region
 * using the in-memory MaxMind database and attaches `country` and `region` to
 * `res.locals` for downstream analytics events.
 */
export function geoIpMiddleware(req: Request, res: Response, next: NextFunction): void {
  const ip = extractClientIp(req);
  const geo = resolveGeoIp(ip);

  res.locals.country = geo.country;
  res.locals.region = geo.region;
  res.locals.geo = geo;

  next();
}

/**
 * Schedule a weekly reload/update of the local MaxMind database.
 * Intended to be invoked once during server startup.
 */
export function scheduleWeeklyMaxMindUpdate(
  dbPath?: string,
  updateFn?: () => Promise<void>,
): ReturnType<typeof setInterval> {
  if (updateTimer) {
    clearInterval(updateTimer);
  }

  const runUpdate = async () => {
    try {
      if (updateFn) {
        await updateFn();
      }
      await initGeoIpDatabase(dbPath || loadedDbPath || undefined);
      logger.info('Weekly MaxMind GeoIP database refresh completed');
    } catch (error) {
      logger.error('Weekly MaxMind GeoIP database refresh failed', { error });
    }
  };

  updateTimer = setInterval(runUpdate, WEEKLY_INTERVAL_MS);
  if (typeof updateTimer.unref === 'function') {
    updateTimer.unref();
  }

  return updateTimer;
}

export function stopWeeklyMaxMindUpdate(): void {
  if (updateTimer) {
    clearInterval(updateTimer);
    updateTimer = null;
  }
}
