import { Request, Response } from 'express';
import { MatchService } from '../services/match.service';
import { AuditService } from '../services/audit.service';
import paymentMonitorWorker from '../services/payment-monitor.worker';
import prisma from '../services/database.service';
import { createAdminService, AdminService } from '../services/admin.service';
import { confirmationService } from '../services/confirmation.service';
import { MaintenanceService } from '../services/maintenance.service';
import { extractAssetKey, generateSignedAssetUrl } from '../services/storage.service';
import { logger } from '../services/logger.service';
import { getQueueAdapter } from '../services/queue.service';
import { vacuumAnalyse, getVacuumHistory, isVacuumRunning } from '../services/database.service';

const matchService = new MatchService();
const adminService: AdminService = createAdminService();

export const listDisputes = async (_req: Request, res: Response): Promise<void> => {
    try {
        const disputes = await matchService.listOpenDisputes();
        res.status(200).json(disputes);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const resolveDispute = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const { status, resolution, winnerOverrideId } = req.body;
        const result = await matchService.resolveDispute(id, req.user!.id, {
            status,
            resolution,
            winnerOverrideId
        });

        // Detailed Audit
        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'RESOLVE_DISPUTE',
            targetType: 'DISPUTE',
            targetId: id,
            details: { status, resolution },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json(result);
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
};

/**
 * Manually trigger a bulk closure of stale open disputes (#1651).
 *
 * Mirrors what the daily scheduled job does, but as an explicit admin action:
 * closes disputes OPEN for longer than `olderThanDays` (default 30) with
 * reason `auto_closed_stale`, resolves each match in favour of its original
 * result, notifies both parties, and returns the number of disputes closed.
 * Disputes with active evidence submissions are excluded by the service.
 */
export const bulkCloseDisputes = async (req: Request, res: Response): Promise<void> => {
    try {
        const rawOlderThanDays = Number(req.body?.olderThanDays);
        const olderThanDays =
            req.body?.olderThanDays === undefined
                ? undefined
                : Number.isSafeInteger(rawOlderThanDays) && rawOlderThanDays >= 1 && rawOlderThanDays <= 365
                    ? rawOlderThanDays
                    : NaN;

        if (Number.isNaN(olderThanDays)) {
            res.status(400).json({ error: 'olderThanDays must be an integer between 1 and 365' });
            return;
        }

        const result = await matchService.closeStaleDisputes({
            olderThanDays,
            actorId: req.user!.id,
        });

        res.status(200).json({
            closed: result.closed,
            disputeIds: result.closedDisputeIds,
            skippedForActiveEvidence: result.skippedForActiveEvidence,
            olderThanDays: result.olderThanDays,
        });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

/**
 * Generate a short-lived signed URL for a piece of dispute evidence
 * (screenshots, replay data) instead of exposing the underlying S3 object
 * directly (#1570).
 *
 * The requested `asset` (a URL previously stored on the dispute's
 * `evidenceUrls`) is cross-checked against the dispute record before a
 * signed URL is minted, so an admin cannot use this endpoint to sign
 * arbitrary S3 keys outside the dispute they're reviewing.
 */
export const getDisputeEvidenceSignedUrl = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const asset = req.query.asset as string | undefined;

        if (!asset) {
            res.status(400).json({ error: 'asset query parameter is required' });
            return;
        }

        const dispute = await prisma.dispute.findUnique({ where: { id } });

        if (!dispute) {
            res.status(404).json({ error: 'Dispute not found' });
            return;
        }

        // Permission check: the requested asset must actually belong to this
        // dispute's evidence set. Anything else is denied, not signed.
        if (!dispute.evidenceUrls.includes(asset)) {
            res.status(403).json({ error: 'Asset does not belong to this dispute' });
            return;
        }

        const key = extractAssetKey(asset);

        if (!key) {
            // Already a fully public/external asset — no signed URL needed.
            res.status(200).json({ url: asset, expiresAt: null });
            return;
        }

        const { url, expiresAt } = await generateSignedAssetUrl(key, { userId: req.user!.id });

        logger.info('Dispute evidence signed URL issued', {
            disputeId: id,
            assetKey: key,
            userId: req.user!.id,
            expiresAt: expiresAt.toISOString(),
        });

        res.status(200).json({ url, expiresAt });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const listAuditLogs = async (req: Request, res: Response): Promise<void> => {
    try {
        const logs = await AuditService.listLogs(req.query as any);
        res.status(200).json(logs);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const replayPayment = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const payment = await prisma.payment.findUnique({ where: { id } });

        if (!payment) {
            res.status(404).json({ error: 'Payment not found' });
            return;
        }

        // Reset retry metadata and set to PENDING
        await prisma.payment.update({
            where: { id },
            data: {
                status: 'PENDING',
                retryCount: 0,
                nextRetryAt: null,
                lastError: null,
                updatedAt: new Date()
            }
        });

        // Log the action with detailed context
        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'REPLAY_PAYMENT',
            targetType: 'PAYMENT',
            targetId: id,
            details: { previousStatus: payment.status },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ message: 'Payment replay triggered successfully.' });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const getAdminStatus = (req: Request, res: Response): void => {
    res.status(200).json({
        message: 'Admin access granted',
        user: req.user
    });
};

export const listUsers = async (req: Request, res: Response): Promise<void> => {
    try {
        const filters = {
            role: req.query.role as string | undefined,
            status: req.query.status as any,
            search: req.query.search as string | undefined,
            limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
            offset: req.query.offset ? parseInt(req.query.offset as string, 10) : undefined,
        };

        const result = await adminService.getUserList(filters as any);

        res.status(200).json(result);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const banUnbanUser = async (req: Request, res: Response): Promise<void> => {
    try {
        const { id } = req.params;
        const { action, reason, duration } = req.body as { action: 'ban' | 'unban'; reason?: string; duration?: number };

        if (action === 'ban') {
            if (!reason) {
                res.status(400).json({ error: 'reason is required to ban a user' });
                return;
            }

            await adminService.banUser({ userId: id, reason, duration });

            await AuditService.logAction({
                adminId: req.user!.id,
                action: 'BAN_USER',
                targetType: 'USER',
                targetId: id,
                details: { reason, duration },
                requestId: req.auditContext?.requestId,
                ipAddress: req.auditContext?.ipAddress,
                userAgent: req.auditContext?.userAgent
            });

            res.status(200).json({ message: 'User banned' });
            return;
        }

        if (action === 'unban') {
            await adminService.unbanUser(id);

            await AuditService.logAction({
                adminId: req.user!.id,
                action: 'UNBAN_USER',
                targetType: 'USER',
                targetId: id,
                details: {},
                requestId: req.auditContext?.requestId,
                ipAddress: req.auditContext?.ipAddress,
                userAgent: req.auditContext?.userAgent
            });

            res.status(200).json({ message: 'User unbanned' });
            return;
        }

        res.status(400).json({ error: 'invalid action' });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
};

export const bulkUserOperation = async (req: Request, res: Response): Promise<void> => {
    try {
        const { action, userIds, reason, duration } = req.body as { action: 'ban' | 'unban'; userIds: string[]; reason?: string; duration?: number };

        if (!Array.isArray(userIds) || userIds.length === 0) {
            res.status(400).json({ error: 'userIds must be a non-empty array' });
            return;
        }

        // Safety: cap max bulk size and require explicit confirm for large operations
        const MAX_BULK = 200
        if (userIds.length > MAX_BULK) {
            res.status(400).json({ error: `bulk operations limited to ${MAX_BULK} users` })
            return
        }

        // For batches over a smaller threshold require a confirmation token
        const CONFIRM_THRESHOLD = 25
        if (userIds.length >= CONFIRM_THRESHOLD) {
            const confirmToken = req.headers['x-confirm-token'] as string || req.body.confirmToken
            const valid = confirmToken && confirmationService.validate(req.user!.id, confirmToken, `bulk:${action}`, { userIds, reason, duration })
            if (!valid) {
                res.status(400).json({ error: 'confirmation required for large bulk operations. Request a token first via POST /api/admin/confirmations' })
                return
            }
        }

        const results: Record<string, boolean | string> = {};

        for (const uid of userIds) {
            try {
                if (action === 'ban') {
                    if (!reason) throw new Error('reason required to ban');
                    await adminService.banUser({ userId: uid, reason, duration });
                    results[uid] = true;
                } else {
                    await adminService.unbanUser(uid);
                    results[uid] = true;
                }
            } catch (err) {
                results[uid] = (err as Error).message;
            }
        }

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'BULK_USER_OPERATION',
            targetType: 'USER_BULK',
            targetId: `bulk-${Date.now()}`,
            details: { action, userIds, reason, duration, results },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ results });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const getGameConfig = async (req: Request, res: Response): Promise<void> => {
    try {
        const cfg = await adminService.getGameConfig();
        res.status(200).json(cfg);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const updateGameConfig = async (req: Request, res: Response): Promise<void> => {
    try {
        const updated = await adminService.updateGameConfig(req.body as any);

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'UPDATE_GAME_CONFIG',
            targetType: 'GAME_CONFIG',
            targetId: 'GAME_CONFIG',
            details: { updated },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json(updated);
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
};

export const getModerationQueue = async (req: Request, res: Response): Promise<void> => {
    try {
        const queue = await adminService.getModerationQueue();
        res.status(200).json(queue);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const reviewContent = async (req: Request, res: Response): Promise<void> => {
    try {
        const { contentId, action, reason } = req.body as { contentId: string; action: 'approve' | 'reject' | 'remove'; reason?: string };

        if (!contentId || !action) {
            res.status(400).json({ error: 'contentId and action are required' });
            return;
        }

        if (action === 'reject' && !reason) {
            res.status(400).json({ error: 'reason is required to reject content' });
            return;
        }

        await adminService.reviewContent(contentId, action, { reviewerId: req.user!.id, reason });

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'REVIEW_CONTENT',
            targetType: 'CONTENT',
            targetId: contentId,
            details: { action, reason },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ message: 'review processed' });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
};

export const getSystemHealth = async (_req: Request, res: Response): Promise<void> => {
    try {
        const health = await adminService.getSystemHealth();
        res.status(200).json(health);
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const scheduleMaintenance = async (req: Request, res: Response): Promise<void> => {
    try {
        const { startTime, endTime, message } = req.body;
        if (!startTime || !endTime) {
            res.status(400).json({ error: 'startTime and endTime are required' });
            return;
        }
        MaintenanceService.getInstance().scheduleMaintenance(new Date(startTime), new Date(endTime), message);
        
        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'SCHEDULE_MAINTENANCE',
            targetType: 'SYSTEM',
            targetId: 'MAINTENANCE',
            details: { startTime, endTime, message },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ message: 'Maintenance scheduled successfully' });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const enableMaintenanceImmediately = async (req: Request, res: Response): Promise<void> => {
    try {
        const { endTime, message } = req.body;
        if (!endTime) {
            res.status(400).json({ error: 'endTime is required' });
            return;
        }
        MaintenanceService.getInstance().enableMaintenanceImmediately(new Date(endTime), message);

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'ENABLE_MAINTENANCE_IMMEDIATELY',
            targetType: 'SYSTEM',
            targetId: 'MAINTENANCE',
            details: { endTime, message },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ message: 'Maintenance enabled immediately' });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const disableMaintenance = async (req: Request, res: Response): Promise<void> => {
    try {
        MaintenanceService.getInstance().disableMaintenance();

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'DISABLE_MAINTENANCE',
            targetType: 'SYSTEM',
            targetId: 'MAINTENANCE',
            details: {},
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent
        });

        res.status(200).json({ message: 'Maintenance disabled successfully' });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

export const getMaintenanceStatus = (req: Request, res: Response): void => {
    res.status(200).json(MaintenanceService.getInstance().getStatus());
};

/**
 * GET /admin/db/vacuum-history
 *
 * Returns the last 7 days of VACUUM ANALYSE runs, newest-first.
 */
export const getVacuumRunHistory = (_req: Request, res: Response): void => {
    res.status(200).json({ runs: getVacuumHistory() });
};

/**
 * POST /admin/db/vacuum
 *
 * Trigger a one-off VACUUM ANALYSE run immediately.
 * Returns 409 if a vacuum is already running.
 */
export const triggerManualVacuum = async (_req: Request, res: Response): Promise<void> => {
    if (isVacuumRunning()) {
        res.status(409).json({ error: 'A vacuum run is already in progress' });
        return;
    }

    try {
        // Fire-and-forget: respond immediately so the HTTP request does not
        // block for the duration of the vacuum. The result lands in the
        // in-memory history and the structured log.
        vacuumAnalyse('manual').catch((error) => {
            logger.error('Manual vacuum run failed', { error });
        });

        res.status(202).json({ message: 'Vacuum started' });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
};

/**
 * POST /admin/webhooks/dead-letter/replay
 *
 * Requeues all messages from the dead-letter queue so they are retried.
 * Accepts an optional `since` timestamp (ISO-8601) to replay only failures
 * that were originally enqueued at or after that point.
 *
 * Returns the count of requeued messages.
 * Restricted to SUPER_ADMIN (enforced at the route layer).
 */
export const replayDeadLetterWebhooks = async (req: Request, res: Response): Promise<void> => {
    try {
        const { since } = req.body as { since?: string };

        let sinceDate: Date | undefined;
        if (since !== undefined) {
            sinceDate = new Date(since);
            if (isNaN(sinceDate.getTime())) {
                res.status(400).json({ error: 'since must be a valid ISO-8601 timestamp' });
                return;
            }
        }

        const adapter = getQueueAdapter();
        const requeued = await adapter.replayDeadLetters(sinceDate);

        await AuditService.logAction({
            adminId: req.user!.id,
            action: 'REPLAY_DEAD_LETTER_WEBHOOKS',
            targetType: 'QUEUE',
            targetId: 'dead-letter',
            details: { since: sinceDate?.toISOString() ?? null, requeued },
            requestId: req.auditContext?.requestId,
            ipAddress: req.auditContext?.ipAddress,
            userAgent: req.auditContext?.userAgent,
        });

        logger.info('Dead-letter webhook replay triggered', {
            adminId: req.user!.id,
            since: sinceDate?.toISOString() ?? null,
            requeued,
        });

        res.status(200).json({ requeued });
    } catch (error) {
        logger.error('Dead-letter replay failed', { error });
        res.status(500).json({ error: (error as Error).message });
    }
};

/**
 * PATCH /admin/matches/:matchId/result
 *
 * Correct a match result with idempotency-key support.
 *
 * - `Idempotency-Key` header is required; missing key → 400.
 * - A second call with the same key returns the cached result (no re-apply, no
 *   duplicate leaderboard recalculation).
 * - A new key on the same match triggers a fresh correction.
 * - Cached results expire after 24 hours.
 */
export const correctMatchResult = async (req: Request, res: Response): Promise<void> => {
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.trim() ?? '';

    if (!idempotencyKey) {
        res.status(400).json({
            error: 'Idempotency-Key header is required',
            code: 'MISSING_IDEMPOTENCY_KEY',
        });
        return;
    }

    try {
        const { matchId } = req.params;
        const { winnerId, scoreA, scoreB, reason } = req.body as {
            winnerId?: string | null;
            scoreA?: number;
            scoreB?: number;
            reason?: string;
        };

        const result = await matchService.correctMatchResult(
            matchId,
            idempotencyKey,
            { winnerId: winnerId ?? null, scoreA, scoreB, reason },
            req.user!.id,
        );

        const status = result.cached ? 200 : 200;
        res.status(status).json(result);
    } catch (error: any) {
        const statusCode = error.statusCode ?? 500;
        res.status(statusCode).json({ error: (error as Error).message, code: error.code });
    }
};
