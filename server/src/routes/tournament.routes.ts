import { Router } from 'express';
import tournamentController from '../controllers/tournament.controller';
import { authenticateJWT, requireEmailVerified } from '../middleware/auth.middleware';
import { publicRateLimiter, paymentRateLimiter } from '../middleware/rate-limit.middleware';
import { validate } from '../middleware/validate.middleware';
import { listTournamentsQuery } from '../schemas/query.schemas';

const router: Router = Router();

// Public routes
router.get('/', publicRateLimiter, validate({ query: listTournamentsQuery }), tournamentController.listTournaments.bind(tournamentController));
router.get('/:id', publicRateLimiter, tournamentController.getTournament.bind(tournamentController));
router.get('/:id/bracket', publicRateLimiter, tournamentController.getBracket.bind(tournamentController));
router.get('/:id/standings', publicRateLimiter, tournamentController.getStandings.bind(tournamentController));

// Protected routes (require authentication & email verification for entry)
router.post('/', authenticateJWT, requireEmailVerified, paymentRateLimiter, tournamentController.createTournament.bind(tournamentController));
router.post('/:id/register', authenticateJWT, requireEmailVerified, paymentRateLimiter, tournamentController.registerPlayer.bind(tournamentController));
router.post('/:id/check-in', authenticateJWT, requireEmailVerified, paymentRateLimiter, tournamentController.checkIn.bind(tournamentController));
router.post('/:id/report-result', authenticateJWT, paymentRateLimiter, tournamentController.reportResult.bind(tournamentController));

export default router;
