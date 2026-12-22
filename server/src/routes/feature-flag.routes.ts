import { Router } from 'express';
import {
    listFlags,
    getFlag,
    createFlag,
    updateFlag,
    deleteFlag,
    getAuditLogs,
    evaluateFlag
} from '../controllers/feature-flag.controller';
import { authenticateJWT, optionalAuthenticateJWT, restrictTo } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { evaluateFlagQuery } from '../schemas/query.schemas';

const router: Router = Router();

// Flag evaluation can be requested for client-side evaluation or authenticated users
router.get('/:flagKey/evaluate', optionalAuthenticateJWT, validate({ query: evaluateFlagQuery }), evaluateFlag);
router.get('/:key/evaluate', optionalAuthenticateJWT, validate({ query: evaluateFlagQuery }), evaluateFlag);
router.post('/:flagKey/evaluate', optionalAuthenticateJWT, validate({ query: evaluateFlagQuery }), evaluateFlag);
router.post('/:key/evaluate', optionalAuthenticateJWT, validate({ query: evaluateFlagQuery }), evaluateFlag);

// Admin-only management endpoints
router.use(authenticateJWT, restrictTo('ADMIN'));

router.get('/', listFlags);
router.post('/', createFlag);
router.get('/:key', getFlag);
router.put('/:key', updateFlag);
router.delete('/:key', deleteFlag);
router.get('/:key/audit', getAuditLogs);

export default router;
