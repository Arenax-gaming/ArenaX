import { Router } from 'express';
import {
    getAdminStatus,
    listDisputes,
    resolveDispute,
    bulkCloseDisputes,
    getDisputeEvidenceSignedUrl,
    listAuditLogs,
    replayPayment,
    listUsers,
    banUnbanUser,
    bulkUserOperation,
    getGameConfig,
    updateGameConfig,
    getModerationQueue,
    reviewContent,
    getSystemHealth,
    scheduleMaintenance,
    enableMaintenanceImmediately,
    disableMaintenance,
    getMaintenanceStatus,
    replayDeadLetterWebhooks,
    getVacuumRunHistory,
    triggerManualVacuum,
    correctMatchResult,
} from '../controllers/admin.controller';
import {
    searchAuditLogs,
    exportAuditLogs,
    verifyAuditIntegrity,
    replayAuditEvents,
    auditComplianceReport,
    redactUserAuditData,
    anchorAuditLogs,
} from '../controllers/audit.controller';
import { confirmationService } from '../services/confirmation.service';
import {
    listKycReviews,
    getKycReview,
    processKycReview
} from '../controllers/kyc.controller';
import { 
    listRefundRequests, 
    updateRefundStatus, 
    createRefundRequest 
} from '../controllers/refund.controller';
import { authenticateJWT, restrictTo, restrictToScope } from '../middleware/auth.middleware';
import requireConfirmationForBulk from '../middleware/confirm.middleware';
import { requireSuperAdmin } from '../middleware/authorization.middleware';
import { impersonateUser } from '../controllers/auth.controller';
import { adminRateLimiter } from '../middleware/rate-limit.middleware';
import { validate } from '../middleware/validate.middleware';
import {
    complianceReportQuery,
    disputeEvidenceQuery,
    exportAuditLogsQuery,
    listAuditLogsQuery,
    listKycReviewsQuery,
    listRefundsQuery,
    listUsersQuery,
    replayAuditEventsQuery,
    searchAuditLogsQuery,
} from '../schemas/query.schemas';

const router: Router = Router();

router.use(adminRateLimiter, authenticateJWT, restrictTo('ADMIN', 'SUPER_ADMIN'));

// Support tooling: SUPER_ADMIN-only user impersonation (#1695)
router.post('/impersonate/:userId', requireSuperAdmin, impersonateUser);

router.get('/status', getAdminStatus);
// Request a confirmation token for destructive/bulk actions
router.post('/confirmations', authenticateJWT, restrictToScope('admin:write'), (req, res) => {
    const { action, payload, ttlMs } = req.body as any
    if (!action) return res.status(400).json({ error: 'action is required' })
    const info = confirmationService.generate(req.user!.id, action, payload, ttlMs)
    res.status(200).json({ token: info.token, expiresAt: info.expiresAt })
})
// User management
router.get('/users', validate({ query: listUsersQuery }), listUsers);
router.post('/users/bulk', restrictToScope('USERS:WRITE'), requireConfirmationForBulk(10), bulkUserOperation);
router.post('/users/:id/ban', restrictToScope('USERS:WRITE'), banUnbanUser);

// Game configuration
router.get('/games/config', getGameConfig);
router.put('/games/config', restrictToScope('GAMES:WRITE'), updateGameConfig);

// Moderation
router.get('/moderation/queue', getModerationQueue);
router.post('/moderation/review', restrictToScope('MODERATION:REVIEW'), reviewContent);

// System
router.get('/system/health', getSystemHealth);
router.get('/disputes', listDisputes);
// Manual admin-triggered bulk closure of stale disputes (#1651).
// Registered before the parameterised /disputes/:id/... routes.
router.post('/disputes/bulk-close', restrictToScope('DISPUTES:WRITE'), bulkCloseDisputes);
router.post('/disputes/:id/resolve', resolveDispute);
// Signed, time-limited access to private dispute evidence (#1570)
router.get('/disputes/:id/evidence-url', validate({ query: disputeEvidenceQuery }), getDisputeEvidenceSignedUrl);

// ── Audit Trail ──────────────────────────────────────────────────────────────
router.get('/audit-logs', validate({ query: listAuditLogsQuery }), listAuditLogs);               // backward-compat
router.get('/audit/search', validate({ query: searchAuditLogsQuery }), searchAuditLogs);           // advanced search
router.get('/audit/export', validate({ query: exportAuditLogsQuery }), exportAuditLogs);           // CSV / JSON export
router.get('/audit/verify', verifyAuditIntegrity);      // chain integrity check
router.get('/audit/replay', validate({ query: replayAuditEventsQuery }), replayAuditEvents);         // event replay
router.get('/audit/compliance-report', validate({ query: complianceReportQuery }), auditComplianceReport);
router.post('/audit/anchor', anchorAuditLogs);          // blockchain anchoring
router.post('/audit/redact/:userId', redactUserAuditData); // GDPR right-to-forget

router.post('/payments/:id/replay', replayPayment);

// KYC Management
router.get('/kyc', validate({ query: listKycReviewsQuery }), listKycReviews);
router.get('/kyc/:id', getKycReview);
router.post('/kyc/:id/process', processKycReview);

// Refund Management
router.get('/refunds', validate({ query: listRefundsQuery }, { stripUnknown: true }), listRefundRequests);
router.patch('/refunds/:id/status', updateRefundStatus);
router.post('/refunds', createRefundRequest);

// Maintenance Management
router.post('/maintenance/schedule', restrictToScope('SYSTEM:WRITE'), scheduleMaintenance);
router.post('/maintenance/enable', restrictToScope('SYSTEM:WRITE'), enableMaintenanceImmediately);
router.post('/maintenance/disable', restrictToScope('SYSTEM:WRITE'), disableMaintenance);
router.get('/maintenance/status', getMaintenanceStatus);

// Dead-letter webhook replay — SUPER_ADMIN only
router.post('/webhooks/dead-letter/replay', requireSuperAdmin, replayDeadLetterWebhooks);

// Database maintenance — vacuum history and manual trigger
router.get('/db/vacuum-history', getVacuumRunHistory);
router.post('/db/vacuum', restrictToScope('SYSTEM:WRITE'), triggerManualVacuum);

// Match result correction with idempotency-key
router.patch('/matches/:matchId/result', restrictToScope('DISPUTES:WRITE'), correctMatchResult);

export default router;
