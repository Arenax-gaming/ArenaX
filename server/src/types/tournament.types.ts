import { TournamentStatus } from '@prisma/client';
import { HttpError } from '../utils/http-error';

/**
 * Single source of truth for allowed tournament status transitions.
 *
 * Lifecycle:
 *   PENDING -> REGISTRATION_OPEN -> REGISTRATION_CLOSED -> IN_PROGRESS -> COMPLETED
 *   (any non-terminal state may also transition to CANCELLED)
 */
export const TOURNAMENT_STATUS_TRANSITIONS: Readonly<
  Record<TournamentStatus, readonly TournamentStatus[]>
> = {
  [TournamentStatus.PENDING]: [
    TournamentStatus.REGISTRATION_OPEN,
    TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.REGISTRATION_OPEN]: [
    TournamentStatus.REGISTRATION_CLOSED,
    TournamentStatus.IN_PROGRESS,
    TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.REGISTRATION_CLOSED]: [
    TournamentStatus.IN_PROGRESS,
    TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.IN_PROGRESS]: [
    TournamentStatus.COMPLETED,
    TournamentStatus.CANCELLED,
  ],
  [TournamentStatus.COMPLETED]: [],
  [TournamentStatus.CANCELLED]: [],
};

/**
 * Check whether transitioning a tournament from `current` to `next` is valid.
 */
export function isValidTournamentStatusTransition(
  current: TournamentStatus,
  next: TournamentStatus,
): boolean {
  const allowed = TOURNAMENT_STATUS_TRANSITIONS[current] ?? [];
  return allowed.includes(next);
}

/**
 * Error thrown when an invalid tournament status transition is attempted.
 * Carries HTTP 409 status, `INVALID_STATUS_TRANSITION` code, and the
 * `currentStatus` and `attemptedStatus` values for API responses.
 */
export class InvalidTournamentStatusTransitionError extends HttpError {
  readonly code = 'INVALID_STATUS_TRANSITION';
  readonly currentStatus: TournamentStatus;
  readonly attemptedStatus: TournamentStatus;
  readonly allowedTransitions: readonly TournamentStatus[];

  constructor(currentStatus: TournamentStatus, attemptedStatus: TournamentStatus) {
    const allowedTransitions = TOURNAMENT_STATUS_TRANSITIONS[currentStatus] ?? [];
    super(
      409,
      `Invalid tournament status transition from ${currentStatus} to ${attemptedStatus}`,
    );
    this.name = 'InvalidTournamentStatusTransitionError';
    this.currentStatus = currentStatus;
    this.attemptedStatus = attemptedStatus;
    this.allowedTransitions = allowedTransitions;
  }

  toJSON() {
    return {
      error: this.message,
      code: this.code,
      currentStatus: this.currentStatus,
      attemptedStatus: this.attemptedStatus,
      allowedTransitions: this.allowedTransitions,
    };
  }
}

/**
 * Guard helper that throws `InvalidTournamentStatusTransitionError` (409)
 * when `current -> next` is not allowed by the state machine.
 */
export function assertValidTournamentStatusTransition(
  current: TournamentStatus,
  next: TournamentStatus,
): void {
  if (!isValidTournamentStatusTransition(current, next)) {
    throw new InvalidTournamentStatusTransitionError(current, next);
  }
}
