/**
 * Analytics routes (#281, #689). All endpoints are JWT-protected — the
 * dashboard surfaces aggregated game-engagement data and should not be
 * world-readable. `trackEvent` accepts unauthenticated `userId` in the
 * body so client-side instrumentation (e.g. a guest visiting the
 * landing page) can fire events; the controller still requires an
 * authenticated session at the route level so we don't accept anonymous
 * traffic against a production endpoint.
 */

import { Router } from 'express';
import { authenticateJWT } from '../middleware/auth.middleware';
import { paymentRateLimiter, publicRateLimiter } from '../middleware/rate-limit.middleware';
import { requirePermission } from '../middleware/rbac.middleware';
import defaultAnalyticsController from '../controllers/analytics.controller';
import { defaultAnalyticsService } from '../services/analytics.service';
import { z } from 'zod';
import { validate } from '../middleware/validate.middleware';
import { analyticsPeriodQuery, cohortsQuery, privacyMetricsQuery } from '../schemas/query.schemas';

const router: Router = Router();

router.use(authenticateJWT);

router.post(
    '/events',
    paymentRateLimiter,
    defaultAnalyticsController.trackEvent.bind(defaultAnalyticsController)
);
router.get(
    '/dashboard',
    publicRateLimiter,
    validate({ query: analyticsPeriodQuery }),
    defaultAnalyticsController.getDashboard.bind(defaultAnalyticsController)
);
router.get(
    '/players/:id',
    publicRateLimiter,
    validate({ query: analyticsPeriodQuery }),
    defaultAnalyticsController.getPlayerAnalytics.bind(defaultAnalyticsController)
);
router.get(
    '/games/metrics',
    publicRateLimiter,
    validate({ query: analyticsPeriodQuery }),
    defaultAnalyticsController.getGameMetrics.bind(defaultAnalyticsController)
);
router.get(
    '/reports/:type',
    publicRateLimiter,
    validate({ query: analyticsPeriodQuery }),
    defaultAnalyticsController.getReport.bind(defaultAnalyticsController)
);

// ── Data Aggregation Endpoints (#689) ──────────────────────────────────────

router.get(
    '/aggregated',
    requirePermission('analytics:read'),
    validate({ query: analyticsPeriodQuery }),
    async (req, res) => {
        const { period } = req.query as unknown as z.infer<typeof analyticsPeriodQuery>;
        const metrics = await defaultAnalyticsService.getAggregatedMetrics(period);
        res.json(metrics);
    }
);

router.get(
    '/cohorts',
    requirePermission('analytics:read'),
    validate({ query: cohortsQuery }),
    async (req, res) => {
        const { days } = req.query as unknown as z.infer<typeof cohortsQuery>;
        const cohorts = await defaultAnalyticsService.getCohortRetention(days);
        res.json({ cohorts, count: cohorts.length });
    }
);

router.get(
    '/privacy',
    requirePermission('analytics:read'),
    validate({ query: privacyMetricsQuery }),
    async (req, res) => {
        const { metrics: names, epsilon } = req.query as unknown as z.infer<typeof privacyMetricsQuery>;
        const metrics = await defaultAnalyticsService.getPrivacyPreservingMetrics(names, epsilon);
        res.json({ metrics });
    }
);

router.get(
    '/health',
    requirePermission('analytics:read'),
    async (_req, res) => {
        const health = await defaultAnalyticsService.getAnalyticsHealth();
        res.json(health);
    }
);

export default router;
