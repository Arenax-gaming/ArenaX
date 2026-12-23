import { getDatabaseClient } from './database.service';
import { logger } from './logger.service';

// ─── Schemas ─────────────────────────────────────────────────────────────────

/**
 * Supported game types with their required stat fields.
 * Each game type declares the fields that MUST be present on a stat object.
 */
const GAME_STAT_SCHEMAS: Record<string, string[]> = {
  fps: ['kills', 'deaths', 'assists', 'accuracy', 'headshots'],
  moba: ['kills', 'deaths', 'assists', 'cs', 'gold'],
  battle_royale: ['kills', 'placement', 'damageDealt', 'survivalTime'],
  default: ['kills', 'deaths', 'assists'],
};

export interface PlayerStatInput {
  playerId: string;
  matchId: string;
  gameType?: string;
  stats: Record<string, unknown>;
}

export interface PlayerStatResult {
  playerId: string;
  status: 'ok' | 'error';
  errors?: string[];
}

// ─── Validation ───────────────────────────────────────────────────────────────

function validateStat(input: PlayerStatInput): string[] {
  const errors: string[] = [];

  if (!input.playerId || typeof input.playerId !== 'string') {
    errors.push('playerId is required and must be a string');
  }
  if (!input.matchId || typeof input.matchId !== 'string') {
    errors.push('matchId is required and must be a string');
  }
  if (!input.stats || typeof input.stats !== 'object' || Array.isArray(input.stats)) {
    errors.push('stats must be a non-null object');
    return errors;
  }

  const requiredFields = GAME_STAT_SCHEMAS[input.gameType ?? 'default'] ?? GAME_STAT_SCHEMAS['default'];
  for (const field of requiredFields) {
    if (!(field in input.stats)) {
      errors.push(`stats.${field} is required for game type "${input.gameType ?? 'default'}"`);
    } else if (typeof input.stats[field] !== 'number') {
      errors.push(`stats.${field} must be a number`);
    }
  }

  return errors;
}

// ─── Service ──────────────────────────────────────────────────────────────────

export class PlayerStatsService {
  private get db() {
    return getDatabaseClient();
  }

  /**
   * Persist up to 200 player stat objects in a single DB transaction.
   * Each item is validated independently; invalid items are skipped.
   * Returns a per-item result array.
   */
  async batchUpsert(items: PlayerStatInput[]): Promise<PlayerStatResult[]> {
    const results: PlayerStatResult[] = [];
    const valid: Array<{ input: PlayerStatInput; index: number }> = [];

    // Validate each item independently
    for (let i = 0; i < items.length; i++) {
      const errors = validateStat(items[i]);
      if (errors.length > 0) {
        results[i] = { playerId: items[i].playerId ?? `item[${i}]`, status: 'error', errors };
      } else {
        results[i] = { playerId: items[i].playerId, status: 'ok' };
        valid.push({ input: items[i], index: i });
      }
    }

    if (valid.length === 0) return results;

    // Write all valid items in a single transaction
    try {
      await (this.db as any).$transaction(
        valid.map(({ input }) =>
          (this.db as any).playerStat.upsert({
            where: {
              playerId_matchId: {
                playerId: input.playerId,
                matchId: input.matchId,
              },
            },
            update: {
              gameType: input.gameType ?? 'default',
              stats: input.stats,
              updatedAt: new Date(),
            },
            create: {
              playerId: input.playerId,
              matchId: input.matchId,
              gameType: input.gameType ?? 'default',
              stats: input.stats,
            },
          })
        )
      );

      logger.info('PlayerStats batch upserted', {
        total: items.length,
        valid: valid.length,
        invalid: items.length - valid.length,
      });
    } catch (err) {
      // If the transaction fails, mark all previously-ok items as errored
      logger.error('PlayerStats batch transaction failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      for (const { index, input } of valid) {
        results[index] = {
          playerId: input.playerId,
          status: 'error',
          errors: ['Database write failed: ' + (err instanceof Error ? err.message : String(err))],
        };
      }
    }

    return results;
  }
}

export const playerStatsService = new PlayerStatsService();
