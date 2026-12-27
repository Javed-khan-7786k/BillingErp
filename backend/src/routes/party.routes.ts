import { Router } from 'express';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';
import {
  nonNegativePaiseSchema,
  parseQueryDateRange,
  signedPaiseSchema,
} from '../lib/validation';

export const partyRouter = Router();

const partySchema = z.object({
  name: z.string().trim().min(1).max(120),
  gstin: z.string().max(20).optional().nullable(),
  dlNo: z.string().max(60).optional().nullable(),
  stateCode: z.string().min(2).max(2).default('09'),
  address: z.string().max(250).default(''),
  phone: z.string().max(30).default(''),
  creditLimitPaise: nonNegativePaiseSchema.default(0),
  openingBalancePaise: signedPaiseSchema.default(0),
});

partyRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    res.json(await getDataStore().listParties(q));
  } catch (err) {
    next(err);
  }
});

partyRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const party = await getDataStore().getPartyDetail(String(req.params.id));
    if (!party) {
      res.status(404).json({ error: 'Party not found' });
      return;
    }
    res.json(party);
  } catch (err) {
    next(err);
  }
});

partyRouter.get('/:id/ledger', requireAuth, async (req, res, next) => {
  try {
    const range = parseQueryDateRange(req.query as Record<string, unknown>);
    const data = await getDataStore().getPartyLedger(String(req.params.id), range);
    if (!data) {
      res.status(404).json({ error: 'Party not found' });
      return;
    }
    res.json(data);
  } catch (err) {
    next(err);
  }
});

partyRouter.post('/', requireAuth, async (req, res, next) => {
  try {
    const body = partySchema.parse(req.body);
    const created = await getDataStore().createParty(body, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

partyRouter.put('/:id', requireAuth, async (req, res, next) => {
  try {
    const body = partySchema.parse(req.body);
    const updated = await getDataStore().updateParty(String(req.params.id), body, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

partyRouter.delete('/:id', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    await getDataStore().deleteParty(String(req.params.id), {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
