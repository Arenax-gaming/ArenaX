import { Router } from 'express';
import { listCurrencies, getRates, convertCurrency } from '../controllers/currency.controller';
import { validate } from '../middleware/validate.middleware';
import { convertCurrencyQuery, currencyRatesQuery } from '../schemas/query.schemas';

const router: Router = Router();

// Supported currency catalogue (Issue #1263).
router.get('/', listCurrencies);

// Exchange rates for a base currency.
router.get('/rates', validate({ query: currencyRatesQuery }), getRates);

// Convert an amount between two currencies.
router.get('/convert', validate({ query: convertCurrencyQuery }), convertCurrency);

export default router;
