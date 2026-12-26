import { TournamentStatus } from '@prisma/client';
import { TournamentService } from '../services/tournament.service';
import { logger } from '../services/logger.service';
import { getDatabaseClient, vacuumAnalyse, isVacuumRunning } from '../services/database.service';
import { MatchService } from '../services/match.service';

const tournamentService = new TournamentService();
const matchService = new MatchService();
const prisma = getDatabaseClient();

/**
 * Tournament Job Handler
 * Manages automated tournament progression and status updates
 */
export class TournamentJob {
  /**
   * Check and update tournament statuses based on time
   */
  async updateTournamentStatuses() {
    try {
      const now = new Date();

      // Open registration for tournaments that are ready
      const pendingTournaments = await prisma.tournament.findMany({
        where: {
          status: TournamentStatus.PENDING,
          registrationStart: { lte: now },
        },
      });

      for (const tournament of pendingTournaments) {
        await prisma.tournament.update({
          where: { id: tournament.id },
          data: { status: TournamentStatus.REGISTRATION_OPEN },
        });

        logger.info('Tournament registration opened', {
          tournamentId: tournament.id,
          name: tournament.name,
        });
      }

      // Close registration for tournaments past registration end
      const openTournaments = await prisma.tournament.findMany({
        where: {
          status: TournamentStatus.REGISTRATION_OPEN,
          registrationEnd: { lte: now },
        },
      });

      for (const tournament of openTournaments) {
        await prisma.tournament.update({
          where: { id: tournament.id },
          data: { status: TournamentStatus.REGISTRATION_CLOSED },
        });

        logger.info('Tournament registration closed', {
          tournamentId: tournament.id,
          name: tournament.name,
        });

        // Generate bracket if enough players
        await this.generateBracketIfReady(tournament.id);
      }

      // Start tournaments that have passed start date
      const closedTournaments = await prisma.tournament.findMany({
        where: {
          status: TournamentStatus.REGISTRATION_CLOSED,
          startDate: { lte: now },
        },
      });

      for (const tournament of closedTournaments) {
        await tournamentService.generateBracket(tournament.id);

        logger.info('Tournament started', {
          tournamentId: tournament.id,
          name: tournament.name,
        });
      }
    } catch (error) {
      logger.error('Failed to update tournament statuses', { error });
    }
  }

  /**
   * Generate bracket if tournament has enough checked-in players
   */
  private async generateBracketIfReady(tournamentId: string) {
    try {
      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
        include: {
          participants: {
            where: { status: 'REGISTERED' },
          },
        },
      });

      if (!tournament) return;

      const participantCount = tournament.participants.length;

      if (participantCount >= tournament.minPlayers) {
        // Ready to generate bracket
        // This will be called when tournament starts
        logger.info('Tournament ready to start', {
          tournamentId,
          participantCount,
        });
      } else {
        // Not enough players, cancel tournament
        await prisma.tournament.update({
          where: { id: tournamentId },
          data: { status: TournamentStatus.CANCELLED },
        });

        logger.warn('Tournament cancelled - not enough players', {
          tournamentId,
          participantCount,
          minRequired: tournament.minPlayers,
        });
      }
    } catch (error) {
      logger.error('Failed to check bracket readiness', {
        error,
        tournamentId,
      });
    }
  }

  /**
   * Process check-in deadline and eliminate non-checked-in players
   */
  async processCheckInDeadline() {
    try {
      const now = new Date();

      // Find tournaments about to start (within check-in window)
      const upcomingTournaments = await prisma.tournament.findMany({
        where: {
          status: {
            in: [TournamentStatus.REGISTRATION_CLOSED, TournamentStatus.IN_PROGRESS],
          },
          startDate: {
            gte: now,
            lte: new Date(now.getTime() + 30 * 60 * 1000), // Next 30 minutes
          },
        },
      });

      for (const tournament of upcomingTournaments) {
        const checkInDeadline = new Date(
          tournament.startDate.getTime() - tournament.checkInWindow * 60000
        );

        if (now >= checkInDeadline) {
          // Eliminate players who haven't checked in
          await prisma.tournamentParticipant.updateMany({
            where: {
              tournamentId: tournament.id,
              checkedIn: false,
              status: 'REGISTERED',
            },
            data: {
              status: 'DISQUALIFIED',
            },
          });

          logger.info('Non-checked-in players disqualified', {
            tournamentId: tournament.id,
          });
        }
      }
    } catch (error) {
      logger.error('Failed to process check-in deadline', { error });
    }
  }

  /**
   * Clean up old completed tournaments
   */
  async cleanupOldTournaments(daysOld: number = 30) {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysOld);

      const oldTournaments = await prisma.tournament.findMany({
        where: {
          status: TournamentStatus.COMPLETED,
          endDate: { lte: cutoffDate },
        },
      });

      logger.info('Found old tournaments for cleanup', {
        count: oldTournaments.length,
        daysOld,
      });

      // Note: In production, you might want to archive instead of delete
      // or move to a separate archive table
    } catch (error) {
      logger.error('Failed to cleanup old tournaments', { error });
    }
  }

  /**
   * Auto-close stale open disputes (#1651).
   *
   * Disputes that sit OPEN for more than 30 days without admin action are
   * closed automatically with reason `auto_closed_stale`, resolving the match
   * in favour of its original result. Disputes carrying freshly submitted
   * evidence are excluded by the service layer. The service is idempotent, so
   * extra invocations on the same day are harmless no-ops.
   */
  async closeStaleDisputes(): Promise<number> {
    try {
      const result = await matchService.closeStaleDisputes();

      if (result.closed > 0) {
        logger.info('Auto-closed stale disputes', {
          closed: result.closed,
          disputeIds: result.closedDisputeIds,
          skippedForActiveEvidence: result.skippedForActiveEvidence,
          olderThanDays: result.olderThanDays,
        });
      }

      return result.closed;
    } catch (error) {
      logger.error('Failed to auto-close stale disputes', { error });
      return 0;
    }
  }

  /**
   * Run all tournament maintenance tasks
   */
  async runMaintenance() {
    logger.info('Starting tournament maintenance');

    await this.updateTournamentStatuses();
    await this.processCheckInDeadline();
    await this.cleanupOldTournaments();
    await this.closeStaleDisputes();

    logger.info('Tournament maintenance completed');
  }
}

export default new TournamentJob();

// ── Daily stale-dispute auto-close scheduler (#1651) ─────────────────────────
//
// The server has no external cron dependency; timers elsewhere in the
// codebase (health monitor, maintenance service) use setInterval, so the
// daily cadence is built the same way: a short tick interval that fires the
// job at most once per UTC day. Idempotency is additionally guaranteed at the
// database level by the service, so overlapping or repeated runs cannot close
// anything twice.

let disputeAutoCloseTimer: ReturnType<typeof setInterval> | null = null;
let disputeAutoCloseLastRunDay: string | null = null;
let disputeAutoCloseRunning = false;

const utcDayKey = (date: Date): string => date.toISOString().slice(0, 10);

export const runDailyDisputeAutoClose = async (): Promise<number> => {
  const dayKey = utcDayKey(new Date());

  // Once-per-day guard (scheduler-level idempotency).
  if (disputeAutoCloseLastRunDay === dayKey) {
    return 0;
  }
  if (disputeAutoCloseRunning) {
    return 0;
  }

  disputeAutoCloseRunning = true;
  try {
    const closed = await new TournamentJob().closeStaleDisputes();
    disputeAutoCloseLastRunDay = dayKey;
    return closed;
  } finally {
    disputeAutoCloseRunning = false;
  }
};

export const startDisputeAutoCloseScheduler = (options: { tickMs?: number } = {}): void => {
  if (disputeAutoCloseTimer) return;

  const tickMs = options.tickMs ?? 60 * 60 * 1000; // hourly tick, daily execution

  disputeAutoCloseTimer = setInterval(() => {
    runDailyDisputeAutoClose().catch((error) => {
      logger.error('Dispute auto-close scheduler tick failed', { error });
    });
  }, tickMs);

  // Do not keep the process alive purely for this timer; shutdown clears it.
  disputeAutoCloseTimer.unref?.();
};

export const stopDisputeAutoCloseScheduler = (): void => {
  if (disputeAutoCloseTimer) {
    clearInterval(disputeAutoCloseTimer);
    disputeAutoCloseTimer = null;
  }
};

// ── Nightly VACUUM ANALYSE scheduler ─────────────────────────────────────────
//
// Runs VACUUM ANALYSE on the 10 largest tables every night at 03:00 UTC.
// The pattern mirrors the dispute-close scheduler: an hourly tick checks
// whether the target UTC hour has been reached today, and a day+hour key
// guards against running more than once in that window.  A running vacuum
// is not duplicated (guarded by `isVacuumRunning()` inside `vacuumAnalyse`).

let vacuumTimer: ReturnType<typeof setInterval> | null = null;
let vacuumLastRunKey: string | null = null;

/** Key encoding the UTC day + hour so the job fires at most once per hour slot. */
const vacuumRunKey = (date: Date): string =>
    `${date.toISOString().slice(0, 10)}_${date.getUTCHours()}`;

/** Target UTC hour for the nightly run. */
const VACUUM_UTC_HOUR = 3;

export const runNightlyVacuum = async (): Promise<void> => {
    const now = new Date();
    if (now.getUTCHours() !== VACUUM_UTC_HOUR) return;

    const key = vacuumRunKey(now);
    if (vacuumLastRunKey === key) return;   // already ran this hour slot
    if (isVacuumRunning()) return;          // a manual or concurrent run is in progress

    vacuumLastRunKey = key;
    try {
        await vacuumAnalyse('schedule');
    } catch (error) {
        logger.error('Nightly vacuum scheduler tick failed', { error });
    }
};

export const startVacuumScheduler = (options: { tickMs?: number } = {}): void => {
    if (vacuumTimer) return;

    const tickMs = options.tickMs ?? 60 * 60 * 1000; // hourly tick

    vacuumTimer = setInterval(() => {
        runNightlyVacuum().catch((error) => {
            logger.error('Vacuum scheduler tick failed', { error });
        });
    }, tickMs);

    vacuumTimer.unref?.();
};

export const stopVacuumScheduler = (): void => {
    if (vacuumTimer) {
        clearInterval(vacuumTimer);
        vacuumTimer = null;
    }
};
