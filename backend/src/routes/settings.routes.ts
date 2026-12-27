import { Router } from 'express';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';

export const settingsRouter = Router();

settingsRouter.get('/', requireAuth, async (_req, res, next) => {
  try {
    res.json(await getDataStore().getOrCreateSettings());
  } catch (err) {
    next(err);
  }
});

const updateSettingsSchema = z.object({
  shopName: z.string().min(1).max(120),
  addressLine1: z.string().max(150).default(''),
  addressLine2: z.string().max(150).default(''),
  city: z.string().max(80).default(''),
  stateName: z.string().max(80).default('UTTAR PRADESH'),
  stateCode: z.string().min(2).max(2),
  gstin: z.string().max(20).default(''),
  dlNo: z.string().max(60).default(''),
  phone: z.string().max(30).default(''),
  jurisdiction: z.string().min(1).max(80),
  challanPrefix: z.string().min(1).max(10),
  invoicePrefix: z.string().min(1).max(10),
  defaultIsGst: z.boolean().default(false),
  backupCopyDir: z.string().max(300).default(''),
});

settingsRouter.put('/', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = updateSettingsSchema.parse(req.body);
    const updated = await getDataStore().updateSettings(body, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

settingsRouter.get('/series', requireAuth, async (_req, res, next) => {
  try {
    res.json(await getDataStore().listSeries());
  } catch (err) {
    next(err);
  }
});

const seriesSchema = z.object({
  docType: z.enum(['CHALLAN', 'INVOICE']).optional(),
  financialYear: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/, 'Financial year must be in YYYY-YY format (e.g. 2026-27)'),
  prefix: z.string().trim().min(1).max(10),
  nextSeq: z.number().int().min(1).max(999_999_999),
});

settingsRouter.post('/series', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = seriesSchema.parse(req.body);
    const created = await getDataStore().createSeries(
      {
        docType: body.docType ?? 'CHALLAN',
        financialYear: body.financialYear,
        prefix: body.prefix,
        nextSeq: body.nextSeq,
      },
      { id: req.user!.id, username: req.user!.username }
    );
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

settingsRouter.put('/series/:id', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = seriesSchema.parse(req.body);
    const updated = await getDataStore().updateSeries(
      String(req.params.id),
      body,
      { id: req.user!.id, username: req.user!.username }
    );
    res.json(updated);
  } catch (err) {
    next(err);
  }
});
