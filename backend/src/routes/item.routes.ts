import { Router } from 'express';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';
import {
  MAX_QTY_MILLI,
  gstPctBpsSchema,
  nonNegativePaiseSchema,
} from '../lib/validation';

export const itemRouter = Router();

const itemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  hsnCode: z.string().max(20).optional().nullable(),
  unit: z.string().trim().min(1).max(20).default('PCS'),
  packSize: z.string().max(20).default('1'),
  defaultRatePaise: nonNegativePaiseSchema.default(0),
  mrpPaise: nonNegativePaiseSchema.default(0),
  invRatePaise: nonNegativePaiseSchema.default(0),
  gstPctBps: gstPctBpsSchema.default(0),
  stockMilli: z
    .number()
    .int()
    .min(0)
    .max(MAX_QTY_MILLI)
    .refine((v) => v % 1000 === 0, 'Stock quantity must be a whole number')
    .default(0),
  minStockMilli: z
    .number()
    .int()
    .min(0)
    .max(MAX_QTY_MILLI)
    .refine((v) => v % 1000 === 0, 'Min stock quantity must be a whole number')
    .default(0),
});

itemRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    res.json(await getDataStore().listItems(q));
  } catch (err) {
    next(err);
  }
});

itemRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const item = await getDataStore().getItemById(String(req.params.id));
    if (!item) {
      res.status(404).json({ error: 'Item not found' });
      return;
    }
    res.json(item);
  } catch (err) {
    next(err);
  }
});

itemRouter.get('/:id/stock-ledger', requireAuth, async (req, res, next) => {
  try {
    res.json(await getDataStore().getItemStockLedger(String(req.params.id)));
  } catch (err) {
    next(err);
  }
});

itemRouter.post('/', requireAuth, async (req, res, next) => {
  try {
    const body = itemSchema.parse(req.body);
    const created = await getDataStore().createItem(body, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

itemRouter.put('/:id', requireAuth, async (req, res, next) => {
  try {
    const body = itemSchema.omit({ stockMilli: true }).parse(req.body);
    const updated = await getDataStore().updateItem(String(req.params.id), body, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

itemRouter.delete('/:id', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    await getDataStore().deleteItem(String(req.params.id), {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
