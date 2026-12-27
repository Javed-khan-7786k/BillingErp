import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { getDataStore } from '../lib/datastore';
import { getDbEngine } from '../lib/db-config';
import { signToken } from '../lib/auth';

export const setupRouter = Router();

const setupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip || '127.0.0.1'),
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Too many setup attempts. Please try again after 15 minutes.',
    });
  },
});

const completeSetupSchema = z.object({
  shopName: z.string().trim().min(1, 'Business / shop name is required').max(120),
  addressLine1: z.string().trim().max(150).default(''),
  addressLine2: z.string().trim().max(150).default(''),
  city: z.string().trim().max(80).default(''),
  stateName: z.string().trim().max(80).default('UTTAR PRADESH'),
  stateCode: z
    .string()
    .trim()
    .regex(/^\d{2}$/, 'State code must be a 2-digit GST code (e.g. 09)'),
  gstin: z.string().trim().max(20).default(''),
  dlNo: z.string().trim().max(60).default(''),
  phone: z.string().trim().max(30).default(''),
  jurisdiction: z.string().trim().min(1, 'Jurisdiction city is required').max(80),
  challanPrefix: z.string().trim().min(1).max(10).default('A'),
  invoicePrefix: z.string().trim().min(1).max(10).default('INV'),
  defaultIsGst: z.boolean().default(false),
  ownerName: z.string().trim().min(1, 'Owner full name is required').max(80),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username can only contain letters, numbers, dot, underscore, or hyphen'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
});

setupRouter.get('/status', async (_req, res, next) => {
  try {
    const store = getDataStore();
    const userCount = await store.countUsers();
    const database = getDbEngine();
    const appName = (process.env.APP_NAME || '').trim() || 'Billing ERP';
    res.json({
      needsSetup: userCount === 0,
      userCount,
      appName,
      database,
      dbLabel: database === 'mongodb' ? 'MongoDB' : 'SQLite',
    });
  } catch (err) {
    next(err);
  }
});

setupRouter.post('/complete', setupLimiter, async (req, res, next) => {
  try {
    const store = getDataStore();
    const existingCount = await store.countUsers();
    if (existingCount > 0) {
      res.status(409).json({ error: 'Setup has already been completed' });
      return;
    }

    const body = completeSetupSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(body.password, 10);

    const { user, settings } = await store.completeInitialSetup({
      shop: {
        shopName: body.shopName,
        addressLine1: body.addressLine1,
        addressLine2: body.addressLine2,
        city: body.city,
        stateName: body.stateName,
        stateCode: body.stateCode,
        gstin: body.gstin,
        dlNo: body.dlNo,
        phone: body.phone,
        jurisdiction: body.jurisdiction,
        challanPrefix: body.challanPrefix,
        invoicePrefix: body.invoicePrefix,
        defaultIsGst: body.defaultIsGst,
      },
      owner: {
        username: body.username.trim().toLowerCase(),
        name: body.ownerName,
        passwordHash,
      },
    });

    const token = signToken(user);
    res.status(201).json({ token, user, settings });
  } catch (err) {
    next(err);
  }
});
