import { PrismaClient, TournamentFormat, TournamentStatus, TournamentRound } from '@prisma/client';
import { logger } from './logger.service';
import { HttpError } from '../utils/http-error';
import { getDatabaseClient } from './database.service';
import { assertValidTournamentStatusTransition } from '../types/tournament.types';
import { convertDateToUtc, isValidTimezone } from '../middleware/validate.middleware';

const prisma = new Proxy({} as PrismaClient, {
  get: (_target, prop) => (getDatabaseClient() as any)[prop]
});

export interface TournamentConfig {
  name: string;
  description?: string;
  format: TournamentFormat;
  gameId: string;
  gameMode: string;
  maxPlayers: number;
  minPlayers?: number;
  entryFee?: number;
  prizePool?: number;
  prizeDistribution?: Record<string, number>;
  registrationStart: Date;
  registrationEnd: Date;
  startDate: Date;
  endDate?: Date;
  checkInWindow?: number;
  settings?: Record<string, any>;
}

export interface MatchResult {
  matchId: string;
  playerAScore: number;
  playerBScore: number;
  winnerId: string;
  resultType: 'WIN' | 'LOSS' | 'DRAW' | 'DISQUALIFIED';
}

/** Pointer to a slot in a not-yet-played bracket match. */
interface BracketSlotRef {
  matchId: string;
  slot: 'A' | 'B';
}

/**
 * Routing recorded on each `TournamentMatch.metadata` at generation time
 * (#1568). `winnerTo`/`loserTo` say exactly which match + slot a result
 * feeds into, so advancing the bracket is a direct lookup instead of
 * re-deriving pairings from round numbers (which breaks down once winners
 * and losers brackets run in parallel).
 */
interface DoubleEliminationMatchMetadata {
  bracket: 'winners' | 'losers' | 'grand_final';
  winnerTo?: BracketSlotRef;
  loserTo?: BracketSlotRef;
}

export class TournamentService {
  /**
   * Transition a tournament's status using the central state machine.
   * Rejects invalid transitions with HTTP 409 `INVALID_STATUS_TRANSITION`
   * and logs every valid transition with userId, old/new status, and timestamp.
   */
  async transitionStatus(
    tournamentId: string,
    nextStatus: TournamentStatus,
    userId: string = 'system',
    extraData: Record<string, any> = {},
  ) {
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
    });

    if (!tournament) {
      throw new HttpError(404, 'Tournament not found');
    }

    const oldStatus = tournament.status;
    assertValidTournamentStatusTransition(oldStatus, nextStatus);

    const updated = await prisma.tournament.update({
      where: { id: tournamentId },
      data: {
        ...extraData,
        status: nextStatus,
      },
    });

    logger.info('Tournament status transitioned', {
      tournamentId,
      userId,
      oldStatus,
      newStatus: nextStatus,
      timestamp: new Date().toISOString(),
    });

    return updated;
  }

  /**
   * List tournaments with optional status and timezone-aware date range filtering
   * (`from` / `to` converted to UTC using `timezone`, defaulting to UTC).
   */
  async listTournaments(filters?: {
    status?: TournamentStatus;
    from?: string | Date;
    to?: string | Date;
    timezone?: string;
  }) {
    const where: Record<string, any> = {};

    if (filters?.status) {
      where.status = filters.status;
    }

    if (filters && (filters.from || filters.to)) {
      const tz = filters.timezone || 'UTC';
      if (!isValidTimezone(tz)) {
        throw new HttpError(
          400,
          `Unrecognised timezone "${tz}". Please provide a valid IANA timezone (e.g. "UTC", "Africa/Lagos").`,
        );
      }

      const startDateFilter: Record<string, Date> = {};
      if (filters.from) {
        startDateFilter.gte = filters.from instanceof Date
          ? filters.from
          : convertDateToUtc(filters.from, tz);
      }
      if (filters.to) {
        startDateFilter.lte = filters.to instanceof Date
          ? filters.to
          : convertDateToUtc(filters.to, tz);
      }
      where.startDate = startDateFilter;
    }

    return prisma.tournament.findMany({
      where,
      orderBy: { startDate: 'desc' },
    });
  }

  /**
   * Create a new tournament with configuration
   */
  async createTournament(organizerId: string, config: TournamentConfig) {
    try {
      // Validate dates
      if (config.registrationStart >= config.registrationEnd) {
        throw new Error('Registration start must be before registration end');
      }
      if (config.registrationEnd >= config.startDate) {
        throw new Error('Registration must end before tournament starts');
      }

      // Calculate total rounds based on format and max players
      const totalRounds = this.calculateTotalRounds(config.format, config.maxPlayers);

      // Create tournament
      const tournament = await prisma.tournament.create({
        data: {
          name: config.name,
          description: config.description,
          format: config.format,
          gameId: config.gameId,
          gameModeId: config.gameMode,
          maxPlayers: config.maxPlayers,
          minPlayers: config.minPlayers || 2,
          entryFee: config.entryFee ? config.entryFee : null,
          prizePool: config.prizePool || 0,
          prizeDistribution: config.prizeDistribution || {},
          registrationStart: config.registrationStart,
          registrationEnd: config.registrationEnd,
          startDate: config.startDate,
          endDate: config.endDate || null,
          checkInWindow: config.checkInWindow || 15,
          organizerId,
          totalRounds,
          settings: config.settings || {},
          status: TournamentStatus.PENDING,
        },
        include: {
          organizer: {
            select: {
              id: true,
              username: true,
              email: true,
            },
          },
        },
      });

      logger.info('Tournament created', {
        tournamentId: tournament.id,
        organizerId,
        format: tournament.format,
        maxPlayers: tournament.maxPlayers,
      });

      return tournament;
    } catch (error) {
      logger.error('Failed to create tournament', { error, organizerId, config });
      throw error;
    }
  }

  /**
   * Register a player for a tournament
   */
  async registerPlayer(tournamentId: string, playerId: string) {
    try {
      // Get tournament
      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
        include: {
          participants: true,
          registrations: {
            where: { userId: playerId },
          },
        },
      });

      if (!tournament) {
        throw new Error('Tournament not found');
      }

      // Check if user is email-verified
      const player = await prisma.user.findUnique({
        where: { id: playerId },
        select: { isVerified: true },
      });
      if (player && !player.isVerified) {
        throw new HttpError(403, 'Email verification required');
      }

      // Check if registration is open
      const now = new Date();
      if (now < tournament.registrationStart) {
        throw new Error('Registration has not started yet');
      }
      if (now > tournament.registrationEnd) {
        throw new Error('Registration is closed');
      }

      // Check if already registered
      if (tournament.registrations.length > 0) {
        throw new Error('Already registered for this tournament');
      }

      // Check capacity
      const participantCount = tournament.participants.filter(
        (p) => p.status !== 'DISQUALIFIED'
      ).length;

      const isFull = participantCount >= tournament.maxPlayers;

      // Create registration
      const registration = await prisma.tournamentRegistration.create({
        data: {
          tournamentId,
          userId: playerId,
          status: isFull ? 'WAITLIST' : 'CONFIRMED',
          waitlistPosition: isFull
            ? (await this.getNextWaitlistPosition(tournamentId))
            : null,
          paymentStatus: tournament.entryFee ? 'PENDING' : 'PAID',
        },
      });

      // If not full and no entry fee, create participant directly
      if (!isFull && !tournament.entryFee) {
        await this.createParticipant(tournamentId, playerId, registration.id);
      }

      logger.info('Player registered for tournament', {
        tournamentId,
        playerId,
        status: registration.status,
        isWaitlist: isFull,
      });

      return registration;
    } catch (error) {
      logger.error('Failed to register player', { error, tournamentId, playerId });
      throw error;
    }
  }

  /**
   * Player check-in for tournament
   */
  async checkInPlayer(tournamentId: string, playerId: string) {
    try {
      const participant = await prisma.tournamentParticipant.findFirst({
        where: {
          tournamentId,
          userId: playerId,
        },
      });

      if (!participant) {
        throw new Error('Participant not found');
      }

      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
      });

      if (!tournament) {
        throw new Error('Tournament not found');
      }

      // Check if within check-in window
      const now = new Date();
      const checkInDeadline = new Date(tournament.startDate.getTime() - tournament.checkInWindow * 60000);
      
      if (now > tournament.startDate) {
        throw new Error('Tournament has already started');
      }

      // Update check-in status
      const updated = await prisma.tournamentParticipant.update({
        where: { id: participant.id },
        data: {
          checkedIn: true,
          checkedInAt: now,
          status: 'CHECKED_IN',
        },
      });

      logger.info('Player checked in', {
        tournamentId,
        playerId,
        checkedInAt: updated.checkedInAt,
      });

      return updated;
    } catch (error) {
      logger.error('Failed to check in player', { error, tournamentId, playerId });
      throw error;
    }
  }

  /**
   * Generate tournament bracket based on format
   */
  async generateBracket(tournamentId: string) {
    try {
      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
        include: {
          participants: {
            where: { status: 'CHECKED_IN' },
            orderBy: { seed: 'asc' },
          },
        },
      });

      if (!tournament) {
        throw new Error('Tournament not found');
      }

      if (tournament.status !== TournamentStatus.REGISTRATION_CLOSED) {
        throw new Error('Tournament must be in REGISTRATION_CLOSED status');
      }

      const checkedInCount = tournament.participants.length;
      if (checkedInCount < tournament.minPlayers) {
        throw new Error('Not enough players to start tournament');
      }

      // Generate bracket based on format
      let matches: any[] = [];
      switch (tournament.format) {
        case TournamentFormat.SINGLE_ELIMINATION:
          matches = await this.generateSingleEliminationBracket(tournament);
          break;
        case TournamentFormat.DOUBLE_ELIMINATION:
          matches = await this.generateDoubleEliminationBracket(tournament);
          break;
        case TournamentFormat.ROUND_ROBIN:
          matches = await this.generateRoundRobinBracket(tournament);
          break;
        case TournamentFormat.SWISS:
          matches = await this.generateSwissBracket(tournament);
          break;
        default:
          throw new Error('Unsupported tournament format');
      }

      // Update tournament status via state machine guard
      await this.transitionStatus(
        tournamentId,
        TournamentStatus.IN_PROGRESS,
        tournament.organizerId,
        { currentRound: 1 },
      );

      logger.info('Tournament bracket generated', {
        tournamentId,
        format: tournament.format,
        matchCount: matches.length,
        participantCount: checkedInCount,
      });

      return matches;
    } catch (error) {
      logger.error('Failed to generate bracket', { error, tournamentId });
      throw error;
    }
  }

  /**
   * Handle match result and update tournament progress
   */
  async handleMatchResult(tournamentId: string, matchId: string, result: MatchResult) {
    try {
      const match = await prisma.tournamentMatch.findUnique({
        where: { id: matchId },
        include: {
          tournament: true,
          playerA: true,
          playerB: true,
          winner: true,
        },
      });

      if (!match) {
        throw new Error('Match not found');
      }

      if (match.status === 'COMPLETED') {
        throw new Error('Match already completed');
      }

      // Update match
      const updatedMatch = await prisma.tournamentMatch.update({
        where: { id: matchId },
        data: {
          playerAScore: result.playerAScore,
          playerBScore: result.playerBScore,
          winnerId: result.winnerId,
          resultType: result.resultType,
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      // Update participant stats
      await this.updateParticipantStats(tournamentId, match.playerAId, match.playerBId, result);

      if (match.tournament.format === TournamentFormat.DOUBLE_ELIMINATION) {
        // Double-elimination brackets advance via the winnerTo/loserTo
        // pointers wired up at generation time (#1568) — winners and
        // losers brackets run in parallel, so the generic "pair up every
        // winner of the previous round" engine below doesn't apply here.
        await this.advanceDoubleEliminationBracket(tournamentId, updatedMatch, result);
      } else {
        // Check if round is complete and advance tournament
        await this.checkRoundCompletion(tournamentId, match.round);
      }

      logger.info('Match result recorded', {
        tournamentId,
        matchId,
        winnerId: result.winnerId,
        round: match.round,
      });

      return updatedMatch;
    } catch (error) {
      logger.error('Failed to handle match result', { error, tournamentId, matchId });
      throw error;
    }
  }

  /**
   * Get tournament bracket
   */
  async getTournamentBracket(tournamentId: string) {
    try {
      const matches = await prisma.tournamentMatch.findMany({
        where: { tournamentId },
        orderBy: [
          { round: 'asc' },
          { matchNumber: 'asc' },
        ],
        include: {
          playerA: {
            include: { user: true },
          },
          playerB: {
            include: { user: true },
          },
          winner: {
            include: { user: true },
          },
        },
      });

      return matches;
    } catch (error) {
      logger.error('Failed to get tournament bracket', { error, tournamentId });
      throw error;
    }
  }

  /**
   * Calculate standings for tournament
   */
  async calculateStandings(tournamentId: string) {
    try {
      const participants = await prisma.tournamentParticipant.findMany({
        where: { tournamentId },
        orderBy: [
          { points: 'desc' },
          { wins: 'desc' },
          { losses: 'asc' },
        ],
        include: {
          user: {
            select: {
              id: true,
              username: true,
              email: true,
            },
          },
        },
      });

      // Add ranking
      const standings = participants.map((p, index) => ({
        rank: index + 1,
        participantId: p.id,
        userId: p.userId,
        username: p.user.username,
        wins: p.wins,
        losses: p.losses,
        draws: p.draws,
        points: p.points,
        status: p.status,
        prizeAmount: p.prizeAmount,
      }));

      return standings;
    } catch (error) {
      logger.error('Failed to calculate standings', { error, tournamentId });
      throw error;
    }
  }

  /**
   * Update tournament progress
   */
  async updateTournamentProgress(tournamentId: string) {
    try {
      const tournament = await prisma.tournament.findUnique({
        where: { id: tournamentId },
      });

      if (!tournament) {
        throw new Error('Tournament not found');
      }

      // Check if all matches in current round are completed
      const currentRoundMatches = await prisma.tournamentMatch.findMany({
        where: {
          tournamentId,
          round: tournament.currentRound,
        },
      });

      const allCompleted = currentRoundMatches.every((m) => m.status === 'COMPLETED');

      if (allCompleted && tournament.currentRound < tournament.totalRounds) {
        // Generate next round matches
        await this.generateNextRound(tournamentId, tournament.currentRound + 1);

        await prisma.tournament.update({
          where: { id: tournamentId },
          data: {
            currentRound: tournament.currentRound + 1,
          },
        });

        logger.info('Tournament advanced to next round', {
          tournamentId,
          newRound: tournament.currentRound + 1,
        });
      } else if (allCompleted && tournament.currentRound >= tournament.totalRounds) {
        // Tournament completed
        await this.completeTournament(tournamentId);
      }
    } catch (error) {
      logger.error('Failed to update tournament progress', { error, tournamentId });
      throw error;
    }
  }

  // Helper methods

  private calculateTotalRounds(format: TournamentFormat, players: number): number {
    switch (format) {
      case TournamentFormat.SINGLE_ELIMINATION:
        return Math.ceil(Math.log2(players));
      case TournamentFormat.DOUBLE_ELIMINATION:
        return Math.ceil(Math.log2(players)) * 2 - 1;
      case TournamentFormat.ROUND_ROBIN:
        return players - 1;
      case TournamentFormat.SWISS:
        return Math.ceil(Math.log2(players));
      default:
        return 0;
    }
  }

  private async generateSingleEliminationBracket(tournament: any) {
    const participants = tournament.participants;
    const playerCount = participants.length;
    const totalRounds = Math.ceil(Math.log2(playerCount));
    const matches: any[] = [];

    // First round
    const firstRoundMatches = Math.pow(2, totalRounds - 1);
    for (let i = 0; i < firstRoundMatches; i++) {
      const playerA = participants[i * 2] || null;
      const playerB = participants[i * 2 + 1] || null;

      const match = await prisma.tournamentMatch.create({
        data: {
          tournamentId: tournament.id,
          round: 1,
          roundName: this.getRoundName(1, totalRounds),
          matchNumber: i + 1,
          playerAId: playerA?.id || null,
          playerBId: playerB?.id || null,
          status: (!playerA || !playerB) ? 'BYE' : 'PENDING',
          winnerId: !playerB ? playerA?.id : (!playerA ? playerB?.id : null),
        },
      });

      matches.push(match);
    }

    // Create empty matches for subsequent rounds
    for (let round = 2; round <= totalRounds; round++) {
      const matchesInRound = Math.pow(2, totalRounds - round);
      for (let i = 0; i < matchesInRound; i++) {
        const match = await prisma.tournamentMatch.create({
          data: {
            tournamentId: tournament.id,
            round,
            roundName: this.getRoundName(round, totalRounds),
            matchNumber: i + 1,
            status: 'PENDING',
          },
        });
        matches.push(match);
      }
    }

    return matches;
  }

  /**
   * Build a full double-elimination bracket: a winners bracket, a losers
   * bracket that receives every winners-bracket loser at the correct
   * round, and a grand final between both brackets' champions (#1568).
   *
   * Requires a power-of-two field (4, 8, 16, 32, ...) — the standard
   * shape for this format. Each match's `metadata` records exactly which
   * match + slot its winner/loser feeds into; `advanceDoubleEliminationBracket`
   * uses those pointers to progress the bracket as results come in.
   */
  private async generateDoubleEliminationBracket(tournament: any) {
    const participants = tournament.participants;
    const playerCount = participants.length;
    const log2PlayerCount = Math.log2(playerCount);

    if (playerCount < 4 || !Number.isInteger(log2PlayerCount)) {
      throw new Error('Double-elimination brackets require a power-of-two number of players (4, 8, 16, 32, ...)');
    }

    const k = log2PlayerCount; // number of winners-bracket rounds
    const allMatches: any[] = [];

    // --- Winners bracket: round w has playerCount / 2^w matches ----------
    const winnersRounds: any[][] = [];
    for (let w = 1; w <= k; w++) {
      const matchCount = playerCount / Math.pow(2, w);
      const roundMatches: any[] = [];

      for (let i = 0; i < matchCount; i++) {
        const playerA = w === 1 ? participants[i * 2] ?? null : null;
        const playerB = w === 1 ? participants[i * 2 + 1] ?? null : null;

        const match = await prisma.tournamentMatch.create({
          data: {
            tournamentId: tournament.id,
            round: w,
            roundName: this.getRoundName(w, k),
            matchNumber: i + 1,
            playerAId: playerA?.id ?? null,
            playerBId: playerB?.id ?? null,
            status: 'PENDING',
            metadata: { bracket: 'winners' },
          },
        });

        roundMatches.push(match);
        allMatches.push(match);
      }

      winnersRounds.push(roundMatches);
    }

    // --- Losers bracket: 2*(k-1) rounds, alternating between a "pure" ----
    // round (only losers-bracket survivors play each other) and a
    // "drop-in" round (losers-bracket survivors meet the newest batch of
    // winners-bracket losers). Round sizes halve every two rounds.
    const losersRoundCount = 2 * (k - 1);
    const losersRounds: any[][] = [];

    for (let l = 1; l <= losersRoundCount; l++) {
      const pairIndex = Math.floor((l - 1) / 2);
      const matchCount = Math.pow(2, k - 2 - pairIndex);
      const roundMatches: any[] = [];

      for (let i = 0; i < matchCount; i++) {
        const match = await prisma.tournamentMatch.create({
          data: {
            tournamentId: tournament.id,
            round: k + l,
            roundName: this.getRoundName(l, losersRoundCount),
            matchNumber: i + 1,
            status: 'PENDING',
            metadata: { bracket: 'losers' },
          },
        });

        roundMatches.push(match);
        allMatches.push(match);
      }

      losersRounds.push(roundMatches);
    }

    // --- Grand final: winners bracket champion vs. losers bracket champion
    const grandFinal = await prisma.tournamentMatch.create({
      data: {
        tournamentId: tournament.id,
        round: k + losersRoundCount + 1,
        roundName: TournamentRound.GRAND_FINAL,
        matchNumber: 1,
        status: 'PENDING',
        metadata: { bracket: 'grand_final' },
      },
    });
    allMatches.push(grandFinal);

    // --- Wire up winners-bracket routing -----------------------------------
    for (let w = 1; w <= k; w++) {
      const round = winnersRounds[w - 1];

      for (let i = 0; i < round.length; i++) {
        const winnerTo: BracketSlotRef =
          w < k
            ? { matchId: winnersRounds[w][Math.floor(i / 2)].id, slot: i % 2 === 0 ? 'A' : 'B' }
            : { matchId: grandFinal.id, slot: 'A' };

        // Round 1 losers meet each other in losers round 1; every later
        // winners-bracket round's losers drop into losers round 2*(w-1)
        // (which always has a matching index/size — see derivation in
        // the issue's bracket-generation tests) in slot B, alongside the
        // corresponding losers-bracket survivor in slot A.
        const loserTo: BracketSlotRef =
          w === 1
            ? { matchId: losersRounds[0][Math.floor(i / 2)].id, slot: i % 2 === 0 ? 'A' : 'B' }
            : { matchId: losersRounds[2 * (w - 1) - 1][i].id, slot: 'B' };

        await prisma.tournamentMatch.update({
          where: { id: round[i].id },
          data: { metadata: { bracket: 'winners', winnerTo, loserTo } as any },
        });
      }
    }

    // --- Wire up losers-bracket internal routing ---------------------------
    for (let l = 1; l <= losersRoundCount; l++) {
      const round = losersRounds[l - 1];
      const isDropInRound = l % 2 === 0;

      for (let i = 0; i < round.length; i++) {
        let winnerTo: BracketSlotRef;

        if (l === losersRoundCount) {
          // Losers bracket final — its winner is the losers bracket champion.
          winnerTo = { matchId: grandFinal.id, slot: 'B' };
        } else if (isDropInRound) {
          // Drop-in round winners merge pairwise into the next (pure) round.
          winnerTo = { matchId: losersRounds[l][Math.floor(i / 2)].id, slot: i % 2 === 0 ? 'A' : 'B' };
        } else {
          // Pure round winners move 1:1 into the following drop-in round's slot A.
          winnerTo = { matchId: losersRounds[l][i].id, slot: 'A' };
        }

        await prisma.tournamentMatch.update({
          where: { id: round[i].id },
          data: { metadata: { bracket: 'losers', winnerTo } as any },
        });
      }
    }

    return allMatches;
  }

  /**
   * Advance a double-elimination bracket after a match completes (#1568):
   * place the winner (and, for winners-bracket matches, the loser) into
   * whichever match/slot `generateDoubleEliminationBracket` wired up for
   * them. A loss in the losers bracket is a second loss overall, so it
   * eliminates the player instead of routing them anywhere further.
   */
  private async advanceDoubleEliminationBracket(
    tournamentId: string,
    match: { id: string; playerAId: string | null; playerBId: string | null; metadata: unknown; round: number },
    result: MatchResult
  ): Promise<void> {
    const metadata = (match.metadata ?? {}) as Partial<DoubleEliminationMatchMetadata>;

    if (metadata.bracket === 'grand_final') {
      // The grand final decides the whole tournament.
      await this.completeTournament(tournamentId);
      return;
    }

    const winnerId = result.winnerId;
    const loserId = winnerId === match.playerAId ? match.playerBId : match.playerAId;

    if (metadata.winnerTo) {
      await this.placeParticipantInMatch(metadata.winnerTo.matchId, metadata.winnerTo.slot, winnerId);
    }

    if (metadata.bracket === 'winners') {
      if (metadata.loserTo && loserId) {
        await this.placeParticipantInMatch(metadata.loserTo.matchId, metadata.loserTo.slot, loserId);
      }
    } else if (metadata.bracket === 'losers' && loserId) {
      await prisma.tournamentParticipant.update({
        where: { id: loserId },
        data: { status: 'ELIMINATED', eliminatedAt: new Date(), eliminatedRound: match.round },
      }).catch((err) => {
        logger.warn('Failed to mark participant eliminated after losers-bracket loss', { err, loserId, tournamentId });
      });
    }
  }

  private async placeParticipantInMatch(matchId: string, slot: 'A' | 'B', participantId: string | null): Promise<void> {
    if (!participantId) return;
    await prisma.tournamentMatch.update({
      where: { id: matchId },
      data: slot === 'A' ? { playerAId: participantId } : { playerBId: participantId },
    });
  }

  private async generateRoundRobinBracket(tournament: any) {
    const participants = tournament.participants;
    const playerCount = participants.length;
    const matches: any[] = [];
    let matchNumber = 1;

    // Each player plays every other player once
    for (let i = 0; i < playerCount; i++) {
      for (let j = i + 1; j < playerCount; j++) {
        const match = await prisma.tournamentMatch.create({
          data: {
            tournamentId: tournament.id,
            round: 1,
            roundName: TournamentRound.QUALIFICATION,
            matchNumber: matchNumber++,
            playerAId: participants[i].id,
            playerBId: participants[j].id,
            status: 'PENDING',
          },
        });
        matches.push(match);
      }
    }

    return matches;
  }

  private async generateSwissBracket(tournament: any) {
    const participants = tournament.participants;
    const playerCount = participants.length;
    const totalRounds = Math.ceil(Math.log2(playerCount));
    const matches: any[] = [];

    // First round - random pairing or by seed
    for (let round = 1; round <= totalRounds; round++) {
      const shuffled = [...participants].sort(() => Math.random() - 0.5);
      let matchNumber = 1;

      for (let i = 0; i < shuffled.length - 1; i += 2) {
        const match = await prisma.tournamentMatch.create({
          data: {
            tournamentId: tournament.id,
            round,
            roundName: this.getRoundName(round, totalRounds),
            matchNumber: matchNumber++,
            playerAId: shuffled[i].id,
            playerBId: shuffled[i + 1]?.id || null,
            status: 'PENDING',
          },
        });
        matches.push(match);
      }
    }

    return matches;
  }

  private async updateParticipantStats(
    tournamentId: string,
    playerAId: string | null,
    playerBId: string | null,
    result: MatchResult
  ) {
    if (result.resultType === 'DRAW') {
      // Both players get draw
      if (playerAId) {
        await prisma.tournamentParticipant.update({
          where: { id: playerAId },
          data: { draws: { increment: 1 }, points: { increment: 1 } },
        });
      }
      if (playerBId) {
        await prisma.tournamentParticipant.update({
          where: { id: playerBId },
          data: { draws: { increment: 1 }, points: { increment: 1 } },
        });
      }
    } else {
      // Winner gets 3 points, loser gets 0
      if (result.winnerId === playerAId) {
        if (playerAId) {
          await prisma.tournamentParticipant.update({
            where: { id: playerAId },
            data: { wins: { increment: 1 }, points: { increment: 3 } },
          });
        }
        if (playerBId) {
          await prisma.tournamentParticipant.update({
            where: { id: playerBId },
            data: { losses: { increment: 1 } },
          });
        }
      } else if (result.winnerId === playerBId) {
        if (playerBId) {
          await prisma.tournamentParticipant.update({
            where: { id: playerBId },
            data: { wins: { increment: 1 }, points: { increment: 3 } },
          });
        }
        if (playerAId) {
          await prisma.tournamentParticipant.update({
            where: { id: playerAId },
            data: { losses: { increment: 1 } },
          });
        }
      }
    }
  }

  private async checkRoundCompletion(tournamentId: string, round: number) {
    const roundMatches = await prisma.tournamentMatch.findMany({
      where: {
        tournamentId,
        round,
      },
    });

    const allCompleted = roundMatches.every((m) => m.status === 'COMPLETED');

    if (allCompleted) {
      await this.updateTournamentProgress(tournamentId);
    }
  }

  private async generateNextRound(tournamentId: string, nextRound: number) {
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
    });

    if (!tournament) return;

    const previousRoundMatches = await prisma.tournamentMatch.findMany({
      where: {
        tournamentId,
        round: nextRound - 1,
        status: 'COMPLETED',
      },
      include: {
        winner: true,
      },
    });

    const winners = previousRoundMatches.map((m) => m.winner).filter(Boolean);

    // Pair winners for next round
    for (let i = 0; i < winners.length - 1; i += 2) {
      await prisma.tournamentMatch.create({
        data: {
          tournamentId,
          round: nextRound,
          roundName: this.getRoundName(nextRound, tournament.totalRounds),
          matchNumber: Math.floor(i / 2) + 1,
          playerAId: winners[i]?.id || null,
          playerBId: winners[i + 1]?.id || null,
          status: 'PENDING',
        },
      });
    }
  }

  private async completeTournament(tournamentId: string) {
    const standings = await this.calculateStandings(tournamentId);

    // Distribute prizes
    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
    });

    if (tournament && tournament.prizeDistribution) {
      const prizeDist = tournament.prizeDistribution as Record<string, number>;
      
      for (const [position, percentage] of Object.entries(prizeDist)) {
        const rank = parseInt(position);
        const standing = standings.find((s) => s.rank === rank);
        
        if (standing) {
          const prizeAmount = Number(tournament.prizePool) * (percentage as number);
          await prisma.tournamentParticipant.update({
            where: { id: standing.participantId },
            data: {
              prizeAmount,
              status: rank === 1 ? 'WINNER' : standing.status,
            },
          });
        }
      }
    }

    // Update tournament status via state machine guard
    await this.transitionStatus(
      tournamentId,
      TournamentStatus.COMPLETED,
      tournament.organizerId,
      { endDate: new Date() },
    );

    logger.info('Tournament completed', {
      tournamentId,
      winner: standings[0]?.userId,
    });
  }

  private async createParticipant(tournamentId: string, userId: string, registrationId: string) {
    return await prisma.tournamentParticipant.create({
      data: {
        tournamentId,
        userId,
        status: 'REGISTERED',
      },
    });
  }

  private async getNextWaitlistPosition(tournamentId: string): Promise<number> {
    const count = await prisma.tournamentRegistration.count({
      where: {
        tournamentId,
        status: 'WAITLIST',
      },
    });
    return count + 1;
  }

  private getRoundName(round: number, totalRounds: number): TournamentRound {
    const roundsFromEnd = totalRounds - round + 1;
    
    if (roundsFromEnd === 1) return TournamentRound.FINAL;
    if (roundsFromEnd === 2) return TournamentRound.SEMI_FINAL;
    if (roundsFromEnd === 3) return TournamentRound.QUARTER_FINAL;
    if (roundsFromEnd === 4) return TournamentRound.ROUND_OF_16;
    if (roundsFromEnd === 5) return TournamentRound.ROUND_OF_32;
    if (roundsFromEnd === 6) return TournamentRound.ROUND_OF_64;
    
    return TournamentRound.QUALIFICATION;
  }

  /**
   * Get tournament details
   */
  async getTournament(tournamentId: string) {
    return await prisma.tournament.findUnique({
      where: { id: tournamentId },
      include: {
        organizer: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
              },
            },
          },
        },
        _count: {
          select: {
            matches: true,
            registrations: true,
          },
        },
      },
    });
  }

  /**
   * List tournaments with filters
   */
  async listTournaments(filters: {
    status?: TournamentStatus;
    gameId?: string;
    format?: TournamentFormat;
    page?: number;
    limit?: number;
  }) {
    const { status, gameId, format, page = 1, limit = 20 } = filters;

    const where: any = {};
    if (status) where.status = status;
    if (gameId) where.gameId = gameId;
    if (format) where.format = format;

    const [tournaments, total] = await Promise.all([
      prisma.tournament.findMany({
        where,
        orderBy: { startDate: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          organizer: {
            select: {
              id: true,
              username: true,
            },
          },
          _count: {
            select: {
              participants: true,
              registrations: true,
            },
          },
        },
      }),
      prisma.tournament.count({ where }),
    ]);

    return {
      tournaments,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}

export const tournamentService = new TournamentService();

