import { getDatabaseClient } from './database.service';
import { MatchStatus } from '@prisma/client';
import { AuditService } from './audit.service';
import { createNotificationService } from './notification.service';
import { uploadMatchScreenshot } from './storage.service';
import { logger } from './logger.service';

const notificationService = createNotificationService();
import os from 'node:os';

// ── Stale dispute auto-close (#1651) ────────────────────────────────────────
// Disputes left OPEN longer than this are eligible for automatic closure.
const STALE_DISPUTE_DAYS = 30;
// Canonical machine-readable reason stamped on every auto-closed dispute.
const AUTO_CLOSE_REASON = 'auto_closed_stale';
// A dispute touched (evidence submitted/updated) within this window is treated
// as having an active evidence submission and is skipped by auto-closure.
// The server tracks evidence on the dispute row itself (`evidenceUrls` plus
// `updatedAt` as the last evidence-activity timestamp), so recency of the
// row's update is the "active submission" signal.
const ACTIVE_EVIDENCE_WINDOW_DAYS = 7;

interface MatchRequest {
    playerAId: string;
    playerBId: string;
    onChainId: string;
    resolve: (value: any) => void;
    reject: (err: any) => void;
    timestamp: number;
}

export class MatchService {
    private static creationQueue: MatchRequest[] = [];
    private static isProcessingQueue = false;
    private static CONCURRENCY_LIMIT = 5;
    private static activeProcesses = 0;

    /**
     * Create a new match between players.
     */
    async createMatch(playerAId: string, playerBId: string, onChainId: string): Promise<any> {
        return new Promise(async (resolve, reject) => {
            const request: MatchRequest = {
                playerAId,
                playerBId,
                onChainId,
                resolve,
                reject,
                timestamp: Date.now()
            };

            const cpuLoad = this.getCpuUsage();
            
            // If CPU usage is > 90% or the queue is non-empty, queue the request
            if (cpuLoad > 90 || MatchService.creationQueue.length > 0 || MatchService.activeProcesses >= MatchService.CONCURRENCY_LIMIT) {
                // If queue is extremely long (backpressure), reject
                if (MatchService.creationQueue.length >= 100) {
                    return reject(new Error('Server is currently under heavy load. Please try again later.'));
                }
                
                MatchService.creationQueue.push(request);
                this.processQueue();
            } else {
                try {
                    MatchService.activeProcesses++;
                    const result = await this.executeCreateMatch(playerAId, playerBId, onChainId);
                    resolve(result);
                } catch (error) {
                    reject(error);
                } finally {
                    MatchService.activeProcesses--;
                    this.processQueue();
                }
            }
        });
    }

    private getCpuUsage(): number {
        const load = os.loadavg()[0];
        const cpus = os.cpus().length;
        return (load / cpus) * 100;
    }

    private async executeCreateMatch(playerAId: string, playerBId: string, onChainId: string) {
        const prisma = getDatabaseClient();
        return await prisma.match.create({
            data: {
                playerAId,
                playerBId,
                onChainId,
                status: MatchStatus.CREATED,
            },
        });
    }

    private async processQueue() {
        if (MatchService.isProcessingQueue) return;
        MatchService.isProcessingQueue = true;

        while (MatchService.creationQueue.length > 0 && MatchService.activeProcesses < MatchService.CONCURRENCY_LIMIT) {
            const cpuLoad = this.getCpuUsage();
            
            if (cpuLoad > 95) {
                await new Promise(resolve => setTimeout(resolve, 100));
                continue;
            }

            const request = MatchService.creationQueue.shift();
            if (!request) continue;

            MatchService.activeProcesses++;
            this.executeCreateMatch(request.playerAId, request.playerBId, request.onChainId)
                .then(result => {
                    request.resolve(result);
                })
                .catch(error => {
                    request.reject(error);
                })
                .finally(() => {
                    MatchService.activeProcesses--;
                    this.processQueue();
                });
        }

        MatchService.isProcessingQueue = false;
    }

    /**
     * Save a player's score report and compare it with the opponent's report.
     */
    async submitScoreReport(
        matchId: string,
        reporterId: string,
        scoreA: number,
        scoreB: number,
        file: { buffer: Buffer; mimetype: string }
    ) {
        const prisma = getDatabaseClient();
        const match = await prisma.match.findUnique({
            where: { id: matchId },
        });

        if (!match) throw new Error('Match not found');

        if (reporterId !== match.playerAId && reporterId !== match.playerBId) {
            throw new Error('Only players in this match can report scores');
        }

        if (
            match.status === MatchStatus.DISPUTED ||
            match.status === MatchStatus.FINALIZED
        ) {
            throw new Error('This match is not accepting score reports');
        }

        const screenshotUrl = await uploadMatchScreenshot(
            matchId,
            reporterId,
            file
        );

        const metadata =
            match.metadata &&
            typeof match.metadata === 'object' &&
            !Array.isArray(match.metadata)
                ? (match.metadata as Record<string, any>)
                : {};

        const previousReports =
            metadata.scoreReports &&
            typeof metadata.scoreReports === 'object'
                ? (metadata.scoreReports as Record<string, any>)
                : {};

        const reports = {
            ...previousReports,
            [reporterId]: {
                scoreA,
                scoreB,
                screenshotUrl,
                submittedAt: new Date().toISOString(),
            },
        };

        const bothReported = Boolean(
            reports[match.playerAId] && reports[match.playerBId]
        );

        const mismatch =
            bothReported &&
            (
                reports[match.playerAId].scoreA !== reports[match.playerBId].scoreA ||
                reports[match.playerAId].scoreB !== reports[match.playerBId].scoreB
            );

        let status: MatchStatus = match.status;
        let winnerId = match.winnerId;

        if (mismatch) {
            status = MatchStatus.DISPUTED;
            winnerId = null;
        } else if (bothReported) {
            status = MatchStatus.COMPLETED;

            const finalScoreA = reports[match.playerAId].scoreA;
            const finalScoreB = reports[match.playerAId].scoreB;

            winnerId =
                finalScoreA === finalScoreB
                    ? null
                    : finalScoreA > finalScoreB
                        ? match.playerAId
                        : match.playerBId;
        }

        const updatedMatch = await prisma.$transaction(async (tx) => {
            const updated = await tx.match.update({
                where: { id: matchId },
                data: {
                    metadata: { ...metadata, scoreReports: reports } as any,
                    status,
                    winnerId,
                    ...(bothReported && !mismatch
                        ? { endedAt: new Date() }
                        : {}),
                },
            });

            if (mismatch) {
                await tx.dispute.create({
                    data: {
                        matchId,
                        reporterId,
                        reason: 'Players submitted conflicting score reports',
                        evidenceUrls: [
                            reports[match.playerAId].screenshotUrl,
                            reports[match.playerBId].screenshotUrl,
                        ],
                        status: 'OPEN',
                    },
                });
            }

            return updated;
        });

        return {
            match: updatedMatch,
            reportCount: Object.keys(reports).length,
            awaitingOpponent: !bothReported,
            discrepancy: mismatch,
            message: mismatch
                ? 'Score reports disagree. The match has been flagged for review.'
                : bothReported
                    ? 'Both score reports match.'
                    : 'Score report saved. Waiting for the other player.',
        };
    }

    /**
     * Raise a dispute for a match.
     */
    async raiseDispute(matchId: string, reporterId: string, data: {
        reason: string;
        evidenceUrls: string[];
    }) {
        const prisma = getDatabaseClient();
        
        return await prisma.$transaction(async (tx) => {
            // Update match status to DISPUTED
            await tx.match.update({
                where: { id: matchId },
                data: { status: MatchStatus.DISPUTED },
            });

            // Create dispute record
            return await tx.dispute.create({
                data: {
                    matchId,
                    reporterId,
                    reason: data.reason,
                    evidenceUrls: data.evidenceUrls,
                    status: 'OPEN',
                },
            });
        });
    }

    /**
     * Resolve a dispute (Admin action).
     */
    async resolveDispute(disputeId: string, adminId: string, data: {
        status: 'RESOLVED' | 'DISMISSED' | 'REPLAY';
        resolution?: string;
        winnerOverrideId?: string;
    }) {
        const prisma = getDatabaseClient();
        
        const { dispute, updatedDispute } = await prisma.$transaction(async (tx) => {
            const dispute = await tx.dispute.findUnique({
                where: { id: disputeId },
                include: { match: true }
            });

            if (!dispute) throw new Error('Dispute not found');

            // Update dispute
            const updatedDispute = await tx.dispute.update({
                where: { id: disputeId },
                data: {
                    status: data.status,
                    resolution: data.resolution,
                    resolvedById: adminId,
                    resolvedAt: new Date(),
                },
            });

            // If resolved, update match status and optionally winner
            if (data.status === 'RESOLVED') {
                await tx.match.update({
                    where: { id: dispute.matchId },
                    data: {
                        status: MatchStatus.FINALIZED,
                        winnerId: data.winnerOverrideId || dispute.match.winnerId,
                    },
                });
            } else if (data.status === 'REPLAY') {
                // Reset the match so both players can play it again
                await tx.match.update({
                    where: { id: dispute.matchId },
                    data: { status: MatchStatus.CREATED, winnerId: null, startedAt: null, endedAt: null },
                });
            } else {
                // If dismissed, just finalize the match with original result
                await tx.match.update({
                    where: { id: dispute.matchId },
                    data: { status: MatchStatus.FINALIZED },
                });
            }

            // Log the admin action
            await AuditService.logAction({
                adminId,
                action: `DISPUTE_${data.status === 'REPLAY' ? 'REPLAY_ORDERED' : data.status}`,
                targetType: 'MATCH',
                targetId: dispute.matchId,
                details: {
                    disputeId,
                    resolution: data.resolution,
                    winnerOverrideId: data.winnerOverrideId,
                },
            });

            return { dispute, updatedDispute };
        });

        const outcome =
            data.status === 'REPLAY' ? 'A replay has been ordered.'
            : data.status === 'RESOLVED' ? 'The result has been finalized.'
            : 'The dispute was dismissed and the original result stands.';
        await Promise.all(
            [dispute.match.playerAId, dispute.match.playerBId].map((playerId) =>
                notificationService.sendNotification(
                    playerId,
                    'dispute_resolved',
                    'Match dispute resolved',
                    data.resolution ? `${outcome} ${data.resolution}` : outcome,
                ),
            ),
        );

        return updatedDispute;
    }

    /**
     * Recompute the winner implied by the originally reported scores.
     *
     * When both players reported conflicting scores the match was flipped to
     * DISPUTED and `winnerId` was cleared, so "resolving in favour of the
     * original match result" means falling back to the scores stored in the
     * match metadata (player A's report is used as the reference, matching
     * how the agreeing-score path computes the winner).
     */
    private resolveOriginalWinner(match: { playerAId: string; playerBId: string; winnerId: string | null; metadata: any }): string | null {
        if (match.winnerId) return match.winnerId;

        const metadata =
            match.metadata &&
            typeof match.metadata === 'object' &&
            !Array.isArray(match.metadata)
                ? (match.metadata as Record<string, any>)
                : {};

        const reports =
            metadata.scoreReports &&
            typeof metadata.scoreReports === 'object'
                ? (metadata.scoreReports as Record<string, any>)
                : {};

        const reference = reports[match.playerAId] ?? reports[match.playerBId];
        if (!reference || typeof reference.scoreA !== 'number' || typeof reference.scoreB !== 'number') {
            return null;
        }

        if (reference.scoreA === reference.scoreB) return null;
        return reference.scoreA > reference.scoreB ? match.playerAId : match.playerBId;
    }

    /**
     * Bulk-close stale open disputes (#1651).
     *
     * Closes every dispute that has been OPEN for more than `olderThanDays`
     * with reason `auto_closed_stale`, resolving the underlying match in favour
     * of its original result (reported scores), and notifies both match
     * parties of the closure.
     *
     * Idempotency: each dispute is only transitioned out of OPEN via a
     * conditional `updateMany({ where: { id, status: 'OPEN' } })` inside a
     * transaction, so running this twice on the same day (or concurrently from
     * the daily job and the admin endpoint) closes nothing the second time.
     *
     * Exclusions: disputes whose evidence was submitted/updated within the
     * active-evidence window are skipped, because their submissions are still
     * being reviewed.
     */
    async closeStaleDisputes(options: {
        olderThanDays?: number;
        actorId?: string;
        notify?: boolean;
    } = {}): Promise<{
        closed: number;
        closedDisputeIds: string[];
        skippedForActiveEvidence: number;
        olderThanDays: number;
    }> {
        const prisma = getDatabaseClient();

        const olderThanDays =
            typeof options.olderThanDays === 'number' && Number.isFinite(options.olderThanDays) && options.olderThanDays > 0
                ? Math.floor(options.olderThanDays)
                : STALE_DISPUTE_DAYS;
        const notify = options.notify !== false;

        const now = new Date();
        const staleCutoff = new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000);
        const activeEvidenceCutoff = new Date(now.getTime() - ACTIVE_EVIDENCE_WINDOW_DAYS * 24 * 60 * 60 * 1000);

        // Candidate set: open for longer than the threshold. Disputes whose
        // row was touched inside the active-evidence window are excluded here
        // (evidence submission bumps `updatedAt`), so they are never closed
        // underneath an in-flight review.
        const staleDisputes = await prisma.dispute.findMany({
            where: {
                status: 'OPEN',
                createdAt: { lt: staleCutoff },
                updatedAt: { lt: activeEvidenceCutoff },
            },
            include: { match: true },
            orderBy: { createdAt: 'asc' },
        });

        // Observability: how many otherwise-stale disputes were spared
        // because their evidence was submitted/updated within the
        // active-evidence window.
        const skippedForActiveEvidence = await prisma.dispute.count({
            where: {
                status: 'OPEN',
                createdAt: { lt: staleCutoff },
                updatedAt: { gte: activeEvidenceCutoff },
            },
        });

        const closedDisputeIds: string[] = [];
        const notifiedParties: { disputeId: string; playerAId: string; playerBId: string }[] = [];

        for (const dispute of staleDisputes) {
            const match = dispute.match;

            await prisma.$transaction(async (tx) => {
                // Guarded transition: only this dispute, and only while it is
                // still OPEN. A concurrent run that already closed it yields
                // count 0 and this iteration becomes a no-op.
                const { count } = await tx.dispute.updateMany({
                    where: { id: dispute.id, status: 'OPEN' },
                    data: {
                        status: 'DISMISSED',
                        resolution: AUTO_CLOSE_REASON,
                        resolvedById: options.actorId ?? null,
                        resolvedAt: now,
                    },
                });

                if (count === 0) return;

                // Resolve the match in favour of the original result: keep the
                // reported outcome (recomputing the winner from the original
                // score reports when the dispute cleared it) and finalize.
                const originalWinnerId = this.resolveOriginalWinner(match);

                await tx.match.update({
                    where: { id: match.id },
                    data: {
                        status: MatchStatus.FINALIZED,
                        winnerId: originalWinnerId,
                        ...(match.endedAt ? {} : { endedAt: now }),
                    },
                });

                closedDisputeIds.push(dispute.id);
                notifiedParties.push({
                    disputeId: dispute.id,
                    playerAId: match.playerAId,
                    playerBId: match.playerBId,
                });
            });
        }

        if (options.actorId) {
            // Admin-triggered bulk closure is attributable to a real admin, so
            // it lands in the tamper-evident audit trail. The scheduled job
            // has no admin actor; its runs are recorded via structured logs.
            await AuditService.logAction({
                adminId: options.actorId,
                action: 'BULK_CLOSE_STALE_DISPUTES',
                targetType: 'DISPUTE',
                targetId: 'bulk-close',
                details: {
                    reason: AUTO_CLOSE_REASON,
                    closed: closedDisputeIds.length,
                    disputeIds: closedDisputeIds,
                    olderThanDays,
                },
            });
        } else {
            logger.info('Stale disputes auto-closed by scheduled job', {
                reason: AUTO_CLOSE_REASON,
                closed: closedDisputeIds.length,
                disputeIds: closedDisputeIds,
                olderThanDays,
            });
        }

        if (notify) {
            // Notify both parties of every dispute that was actually closed.
            await Promise.all(
                notifiedParties.map(({ disputeId, playerAId, playerBId }) =>
                    Promise.all(
                        [playerAId, playerBId].map((playerId) =>
                            notificationService
                                .sendNotification(
                                    playerId,
                                    'dispute_auto_closed',
                                    'Dispute closed',
                                    'Your match dispute was open for more than ' +
                                        olderThanDays +
                                        ' days without resolution and has been closed automatically. The original match result stands.',
                                )
                                .catch((error) =>
                                    logger.error('Failed to send dispute auto-close notification', {
                                        disputeId,
                                        playerId,
                                        error,
                                    }),
                                ),
                        ),
                    ),
                ),
            );
        }

        return {
            closed: closedDisputeIds.length,
            closedDisputeIds,
            skippedForActiveEvidence,
            olderThanDays,
        };
    }

    /**
     * List open disputes for the dashboard.
     */
    async listOpenDisputes() {
        const prisma = getDatabaseClient();
        return await prisma.dispute.findMany({
            where: { status: 'OPEN' },
            include: {
                match: true,
                reporter: {
                    select: { username: true }
                }
            },
            orderBy: { createdAt: 'asc' },
        });
    }
}
