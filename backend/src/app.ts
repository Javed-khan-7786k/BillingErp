import express, { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { getDbEngine } from './lib/db-config';
import { authRouter } from './routes/auth.routes';
import { setupRouter } from './routes/setup.routes';
import { settingsRouter } from './routes/settings.routes';
import { partyRouter } from './routes/party.routes';
import { itemRouter } from './routes/item.routes';
import { challanRouter } from './routes/challan.routes';
import { invoiceRouter } from './routes/invoice.routes';
import { paymentRouter } from './routes/payment.routes';
import { stockRouter } from './routes/stock.routes';
import { reportRouter } from './routes/report.routes';
import { auditRouter } from './routes/audit.routes';
import { backupRouter } from './routes/backup.routes';

export interface CreateAppOptions {
  internalShutdownToken?: string;
  onInternalShutdown?: () => void;
}

function isLocalhostAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function safeTokenMatch(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getUniqueConflictMessage(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const code = 'code' in err ? (err as { code?: unknown }).code : undefined;
  const msg = err instanceof Error ? err.message || '' : '';
  const isSqliteUnique = msg.includes('UNIQUE constraint failed');
  const isMongoUnique = code === 11000 || msg.includes('E11000 duplicate key');
  if (!isSqliteUnique && !isMongoUnique) return null;

  if (msg.includes('User.username') || msg.includes('username')) return 'Username already exists';
  if (msg.includes('Party.gstin') || msg.includes('gstin')) return 'A party with this GSTIN already exists';
  if (msg.includes('Payment.voucherNo') || msg.includes('voucherNo')) return 'Duplicate payment voucher number';
  if (msg.includes('billNo')) return 'Bill number already exists for this financial year';
  return 'A record with this unique value already exists';
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(
    cors({
      origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    const database = getDbEngine();
    const appName = (process.env.APP_NAME || '').trim() || 'Billing ERP';
    const service =
      appName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'billing-erp';
    res.json({
      ok: true,
      service,
      appName,
      database,
      dbLabel: database === 'mongodb' ? 'MongoDB' : 'SQLite',
    });
  });

  app.post('/api/internal/shutdown', (req, res) => {
    const remoteAddr = req.socket?.remoteAddress || req.ip;
    if (!isLocalhostAddress(remoteAddr)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const expectedToken =
      options.internalShutdownToken ?? process.env.INTERNAL_SHUTDOWN_TOKEN ?? '';
    const providedToken = String(req.headers['x-internal-shutdown-token'] ?? '');
    if (!safeTokenMatch(expectedToken, providedToken)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.json({ ok: true });
    if (options.onInternalShutdown) {
      setImmediate(options.onInternalShutdown);
    }
  });

  app.use('/api/setup', setupRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/parties', partyRouter);
  app.use('/api/items', itemRouter);
  app.use('/api/challans', challanRouter);
  app.use('/api/invoices', invoiceRouter);
  app.use('/api/payments', paymentRouter);
  app.use('/api/stock', stockRouter);
  app.use('/api/reports', reportRouter);
  app.use('/api/audit-logs', auditRouter);
  app.use('/api/backup', backupRouter);

  // Serve built frontend in offline Electron / single-server production mode
  const frontendDist =
    process.env.FRONTEND_DIST_DIR ||
    path.resolve(__dirname, '../../frontend/dist');
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'Validation failed',
        details: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`),
      });
      return;
    }

    if (err instanceof RangeError) {
      res.status(400).json({ error: err.message || 'Invalid date or numeric range' });
      return;
    }

    if (err instanceof Error) {
      const uniqueMsg = getUniqueConflictMessage(err);
      if (uniqueMsg) {
        res.status(409).json({ error: uniqueMsg });
        return;
      }
      if (err.message.startsWith('Invalid qty')) {
        res.status(400).json({ error: err.message });
        return;
      }
    }

    const rawStatus =
      typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status: number }).status)
        : 500;
    const status = Number.isFinite(rawStatus) && rawStatus >= 400 ? rawStatus : 500;

    if (status >= 500) {
      const errorId = crypto.randomUUID().slice(0, 8);
      console.error(`[API Error ${errorId}]`, err);
      res.status(status).json({ error: 'Internal server error', errorId });
      return;
    }

    const message = err instanceof Error ? err.message : 'Request failed';
    res.status(status).json({ error: message });
  });

  return app;
}
