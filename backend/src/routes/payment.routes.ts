import { Router } from 'express';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';
import { extractIdempotencyKey } from '../lib/idempotency';
import {
  parseQueryDateRange,
  positivePaiseSchema,
  validDateStringSchema,
} from '../lib/validation';

export const paymentRouter = Router();

paymentRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const partyId = typeof req.query.partyId === 'string' ? req.query.partyId : undefined;
    const { from, to } = parseQueryDateRange(req.query as Record<string, unknown>);
    res.json(await getDataStore().listPayments({ partyId, from, to }));
  } catch (err) {
    next(err);
  }
});

const createPaymentSchema = z.object({
  partyId: z.string().min(1),
  paymentDate: validDateStringSchema,
  direction: z.enum(['RECEIPT', 'PAYMENT']).default('RECEIPT'),
  mode: z.enum(['CASH', 'BANK', 'UPI', 'CHEQUE']).default('CASH'),
  amountPaise: positivePaiseSchema,
  referenceNo: z.string().max(80).default(''),
  remarks: z.string().max(250).default(''),
});

paymentRouter.post('/', requireAuth, async (req, res, next) => {
  try {
    const idempotencyKey = extractIdempotencyKey(req.headers['idempotency-key']);
    const body = createPaymentSchema.parse(req.body);
    const created = await getDataStore().createPayment(
      body,
      { id: req.user!.id, username: req.user!.username },
      idempotencyKey
    );
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

paymentRouter.post('/:id/cancel', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const updated = await getDataStore().cancelPayment(String(req.params.id), {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});
