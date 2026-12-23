import { Decimal } from '@prisma/client/runtime/library';
import { getDatabaseClient } from './database.service';

export interface WalletEventInput {
  userId: string;
  type: string;
  currency: string;
  amount: Decimal;
  balanceBefore: Decimal;
  balanceAfter: Decimal;
  actorId?: string;
  note?: string;
  matchId?: string;
  idempotencyKey: string;
}

export class WalletEventsService {
  private get db() {
    return getDatabaseClient();
  }

  /**
   * Append a wallet event record. This is the ONLY place wallet balance
   * changes are recorded in the event log — no direct Ledger column updates
   * should bypass this.
   */
  async append(input: WalletEventInput) {
    return (this.db as any).walletEvent.create({
      data: {
        userId:         input.userId,
        type:           input.type,
        currency:       input.currency,
        amount:         input.amount.toFixed(),
        balanceBefore:  input.balanceBefore.toFixed(),
        balanceAfter:   input.balanceAfter.toFixed(),
        actorId:        input.actorId  ?? null,
        note:           input.note     ?? null,
        matchId:        input.matchId  ?? null,
        idempotencyKey: input.idempotencyKey,
      },
    });
  }

  /**
   * Return a paginated event log for a user, newest first.
   */
  async listForUser(
    userId: string,
    page: number,
    limit: number,
    currency?: string,
  ) {
    const skip = (page - 1) * limit;
    const where: Record<string, unknown> = { userId };
    if (currency) where.currency = currency;

    const [total, events] = await Promise.all([
      (this.db as any).walletEvent.count({ where }),
      (this.db as any).walletEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id:            true,
          type:          true,
          currency:      true,
          amount:        true,
          balanceBefore: true,
          balanceAfter:  true,
          actorId:       true,
          note:          true,
          matchId:       true,
          createdAt:     true,
        },
      }),
    ]);

    return { total, page, limit, events };
  }

  /**
   * Reconstruct the wallet balance for a given currency at a point in time.
   *
   * Replays all events up to and including `timestamp`, then returns the
   * `balanceAfter` of the most recent event in that window. If no events
   * exist the balance is '0'.
   */
  async recalculateBalanceAt(
    userId: string,
    currency: string,
    timestamp: Date,
  ): Promise<string> {
    const events = await (this.db as any).walletEvent.findMany({
      where: {
        userId,
        currency,
        createdAt: { lte: timestamp },
      },
      orderBy: { createdAt: 'asc' },
      select: { balanceAfter: true, createdAt: true },
    });

    if (events.length === 0) return '0';

    const latest = events[events.length - 1];
    return latest.balanceAfter as string;
  }
}

export const walletEventsService = new WalletEventsService();
