import { EventEmitter } from 'events';
import { Horizon, Transaction, FeeBumpTransaction } from '@stellar/stellar-sdk';
import { logger } from './logger.service';
import { getCorrelationId } from './correlation.service';

export const STELLAR_SUBMISSION_FAILED_EVENT = 'stellar:submission_failed_permanently';
export const PENDING_STELLAR_TX_QUEUE = 'pending_stellar_transactions';

export const DEFAULT_MAX_RETRIES = 3;
export const MAX_JITTER_MS = 500;

export interface PendingStellarTransaction {
    id: string;
    queue: typeof PENDING_STELLAR_TX_QUEUE;
    txHash: string;
    xdr: string;
    sourceAccount?: string;
    userId?: string;
    type: string;
    attempts: number;
    error: string;
    correlationId?: string;
    enqueuedAt: Date;
}

export interface SubmitWithRetryOptions {
    /** Maximum number of submission attempts (default: 3). */
    maxAttempts?: number;
    /** Maximum jitter delay in milliseconds between retries (default: 500). */
    maxJitterMs?: number;
    /** Optional user ID associated with the transaction. */
    userId?: string;
    /** Transaction category/type for logging & queue metadata. */
    type?: string;
    /**
     * Optional callback invoked before each retry with the freshly loaded
     * Horizon account so the caller can rebuild & re-sign the transaction
     * with the latest sequence number.
     */
    rebuildTransaction?: (account: Horizon.AccountResponse) => Promise<Transaction | FeeBumpTransaction> | Transaction | FeeBumpTransaction;
    /** Optional custom delay function (useful for testing). */
    delayFn?: (ms: number) => Promise<void>;
}

export const stellarEvents = new EventEmitter();

/**
 * In-memory queue for `pending_stellar_transactions` awaiting manual review.
 * Callers or background workers can inspect and drain this queue.
 */
const pendingQueue: PendingStellarTransaction[] = [];

export function getPendingStellarTransactions(): PendingStellarTransaction[] {
    return [...pendingQueue];
}

export function clearPendingStellarTransactions(): void {
    pendingQueue.length = 0;
}

function defaultDelay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractSourceAccount(tx: Transaction | FeeBumpTransaction): string | undefined {
    if (tx instanceof FeeBumpTransaction) {
        return tx.feeSource;
    }
    return (tx as Transaction).source;
}

function extractTxHash(tx: Transaction | FeeBumpTransaction): string {
    try {
        return tx.hash().toString('hex');
    } catch {
        return '';
    }
}

function formatStellarError(error: any): string {
    if (error?.response?.data?.extras?.result_codes) {
        return JSON.stringify(error.response.data.extras.result_codes);
    }
    return error?.message || String(error);
}

export class StellarService {
    private server: Horizon.Server;

    constructor(horizonUrl?: string) {
        const url = horizonUrl || process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
        this.server = new Horizon.Server(url);
    }

    /**
     * Submit a Stellar transaction with automatic retry, random jitter (0-500ms),
     * and account sequence number refresh before each retry.
     *
     * After `maxAttempts` (default 3) failures, the transaction is written to the
     * `pending_stellar_transactions` queue for manual review and a
     * `stellar:submission_failed_permanently` event is emitted.
     */
    async submitTransactionWithRetry(
        initialTx: Transaction | FeeBumpTransaction,
        options: SubmitWithRetryOptions = {},
    ): Promise<any> {
        const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_RETRIES;
        const maxJitterMs = options.maxJitterMs ?? MAX_JITTER_MS;
        const delayFn = options.delayFn ?? defaultDelay;
        const type = options.type ?? 'GENERIC_TX';
        const correlationId = getCorrelationId();

        let currentTx = initialTx;
        let lastError: any;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                if (attempt > 1) {
                    const jitterMs = Math.floor(Math.random() * (maxJitterMs + 1));
                    logger.warn('Retrying Stellar transaction submission', {
                        attempt,
                        maxAttempts,
                        jitterMs,
                        type,
                        userId: options.userId,
                        correlationId,
                    });
                    await delayFn(jitterMs);

                    // Refresh the account sequence number from Horizon before retrying
                    currentTx = await this.refreshSequenceNumber(currentTx, options.rebuildTransaction);
                }

                const response = await this.server.submitTransaction(currentTx);
                const txHash = extractTxHash(currentTx);

                if (attempt > 1) {
                    logger.info('Stellar transaction submitted successfully on retry', {
                        txHash,
                        attempt,
                        type,
                        userId: options.userId,
                        correlationId,
                    });
                } else {
                    logger.info('Stellar transaction submitted', {
                        txHash,
                        attempt,
                        type,
                        userId: options.userId,
                        correlationId,
                    });
                }

                return response;
            } catch (error: any) {
                lastError = error;
                const errorMsg = formatStellarError(error);
                const txHash = extractTxHash(currentTx);

                logger.error('Stellar transaction submission attempt failed', {
                    txHash,
                    attempt,
                    maxAttempts,
                    errorMsg,
                    type,
                    userId: options.userId,
                    correlationId,
                });
            }
        }

        // All retry attempts exhausted: enqueue for manual review and emit event
        const txHash = extractTxHash(currentTx);
        const errorMsg = formatStellarError(lastError);
        const pendingEntry: PendingStellarTransaction = {
            id: `pending-stellar-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            queue: PENDING_STELLAR_TX_QUEUE,
            txHash,
            xdr: currentTx.toXDR(),
            sourceAccount: extractSourceAccount(currentTx),
            userId: options.userId,
            type,
            attempts: maxAttempts,
            error: errorMsg,
            correlationId,
            enqueuedAt: new Date(),
        };

        pendingQueue.push(pendingEntry);

        logger.error('Stellar transaction permanently failed after retries; enqueued for manual review', {
            queue: PENDING_STELLAR_TX_QUEUE,
            txHash,
            attempts: maxAttempts,
            errorMsg,
            userId: options.userId,
            correlationId,
        });

        stellarEvents.emit(STELLAR_SUBMISSION_FAILED_EVENT, pendingEntry);

        throw lastError;
    }

    /**
     * Refresh the source account sequence number from Horizon before a retry.
     * If `rebuildTransaction` is provided, it is called with the fresh account.
     * Otherwise, the sequence number is updated in place on the transaction object
     * when possible.
     */
    async refreshSequenceNumber(
        tx: Transaction | FeeBumpTransaction,
        rebuildTransaction?: SubmitWithRetryOptions['rebuildTransaction'],
    ): Promise<Transaction | FeeBumpTransaction> {
        const sourceAccount = extractSourceAccount(tx);
        if (!sourceAccount) {
            return tx;
        }

        const account = await this.server.loadAccount(sourceAccount);
        logger.debug('Refreshed Stellar account sequence number from Horizon', {
            sourceAccount,
            sequence: account.sequence,
        });

        if (rebuildTransaction) {
            return await rebuildTransaction(account);
        }

        // Fallback: increment and assign sequence on plain Transaction if no builder was supplied
        if (tx instanceof Transaction) {
            const nextSeq = (BigInt(account.sequence) + 1n).toString();
            (tx as any)._sequence = nextSeq;
        }

        return tx;
    }
}

export const stellarService = new StellarService();
export default stellarService;
