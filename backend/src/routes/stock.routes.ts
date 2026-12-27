import { Router } from 'express';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';
import { positiveQtySchema, safeQtyToMilli } from '../lib/validation';

export const stockRouter = Router();

stockRouter.get('/ledger', requireAuth, async (req, res, next) => {
  try {
    const itemId = typeof req.query.itemId === 'string' ? req.query.itemId : undefined;
    res.json(await getDataStore().listStockLedger(itemId));
  } catch (err) {
    next(err);
  }
});

const stockAdjustSchema = z.object({
  itemId: z.string().min(1),
  txType: z.enum(['IN', 'OUT', 'ADJUSTMENT']),
  qty: positiveQtySchema,
  sign: z.enum(['ADD', 'SUBTRACT']).optional(),
  remarks: z.string().max(250).default('Manual stock entry'),
});

stockRouter.post('/adjust', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = stockAdjustSchema.parse(req.body);
    const qtyMilli = safeQtyToMilli(body.qty);

    const delta =
      body.txType === 'IN'
        ? qtyMilli
        : body.txType === 'OUT'
          ? -qtyMilli
          : body.sign === 'SUBTRACT'
            ? -qtyMilli
            : qtyMilli;

    const result = await getDataStore().adjustStock(
      {
        itemId: body.itemId,
        txType: body.txType,
        qtyDeltaMilli: delta,
        remarks: body.remarks,
      },
      { id: req.user!.id, username: req.user!.username }
    );

    res.json(result);
  } catch (err) {
    next(err);
  }
});
