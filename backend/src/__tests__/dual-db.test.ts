import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { resetAuthSecretCacheForTests } from '../lib/auth';
import { closeDataStore, initDataStore } from '../lib/datastore';
import { getDbEngine, isMongoEnabled } from '../lib/db-config';
import { closeDb } from '../lib/db';

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function apiJson(baseUrl: string, route: string, init: RequestInit = {}, token?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, { ...init, headers });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // ignore
  }
  return { status: res.status, body };
}

async function isLocalMongoReachable(uri: string): Promise<boolean> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 1500 });
  try {
    await client.connect();
    await client.db('admin').command({ ping: 1 });
    return true;
  } catch {
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

describe('Dual Database Support (SQLite <-> MongoDB via .env)', () => {
  const savedEnv = { ...process.env };
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'balaji-dualdb-'));
    delete process.env.MONGODB_ENABLED;
    delete process.env.MONGODB_URI;
    delete process.env.MONGODB_DB_NAME;
    delete process.env.BACKUP_DIR;
    process.env.DATABASE_URL = `file:${path.join(tmpDir, 'test.db')}`;
    resetAuthSecretCacheForTests();
  });

  afterEach(async () => {
    await closeDataStore();
    closeDb();
    resetAuthSecretCacheForTests();
    for (const k of ['MONGODB_ENABLED', 'MONGODB_URI', 'MONGODB_DB_NAME', 'BACKUP_DIR', 'DATABASE_URL']) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('defaults to SQLite when MONGODB_ENABLED is unset or false', async () => {
    expect(isMongoEnabled()).toBe(false);
    expect(getDbEngine()).toBe('sqlite');

    const store = await initDataStore();
    await store.ensureSeeded();
    const health = await store.healthCheck();
    expect(health.ok).toBe(true);
    expect(health.database).toBe('sqlite');

    const srv = await startServer();
    try {
      const res = await apiJson(srv.baseUrl, '/api/health');
      expect(res.status).toBe(200);
      expect(res.body.database).toBe('sqlite');
      expect(res.body.dbLabel).toBe('SQLite');
      expect(res.body.appName).toBe('Billing ERP');
      expect(res.body.service).toBe('billing-erp');
    } finally {
      await srv.close();
    }
  });

  it('selects MongoDB when MONGODB_ENABLED=true', () => {
    process.env.MONGODB_ENABLED = 'true';
    expect(isMongoEnabled()).toBe(true);
    expect(getDbEngine()).toBe('mongodb');
  });

  it('activates First-Time Setup when SQLite DB has 0 users and locks setup after completion', async () => {
    const store = await initDataStore();
    expect(await store.countUsers()).toBe(0);

    const srv = await startServer();
    try {
      const before = await apiJson(srv.baseUrl, '/api/setup/status');
      expect(before.status).toBe(200);
      expect(before.body.needsSetup).toBe(true);
      expect(before.body.userCount).toBe(0);

      const done = await apiJson(srv.baseUrl, '/api/setup/complete', {
        method: 'POST',
        body: JSON.stringify({
          shopName: 'Sharma Trading Co.',
          addressLine1: 'Main Road',
          city: 'Gorakhpur',
          stateName: 'UTTAR PRADESH',
          stateCode: '09',
          jurisdiction: 'GORAKHPUR',
          challanPrefix: 'ST',
          invoicePrefix: 'INV',
          defaultIsGst: true,
          ownerName: 'Rajesh Sharma',
          username: 'admin',
          password: 'strongpassword123',
        }),
      });
      expect(done.status).toBe(201);
      expect(done.body.token).toBeTruthy();
      expect(done.body.user.role).toBe('OWNER');
      expect(done.body.settings.shopName).toBe('Sharma Trading Co.');

      const after = await apiJson(srv.baseUrl, '/api/setup/status');
      expect(after.status).toBe(200);
      expect(after.body.needsSetup).toBe(false);
      expect(after.body.userCount).toBe(1);

      const locked = await apiJson(srv.baseUrl, '/api/setup/complete', {
        method: 'POST',
        body: JSON.stringify({
          shopName: 'Hijack',
          stateCode: '09',
          jurisdiction: 'DELHI',
          ownerName: 'Bad',
          username: 'badadmin',
          password: 'strongpassword123',
        }),
      });
      expect(locked.status).toBe(409);

      const loginRes = await apiJson(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'admin', password: 'strongpassword123' }),
      });
      expect(loginRes.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('activates First-Time Setup on empty MongoDB and locks after completion', async () => {
    const uri = 'mongodb://127.0.0.1:27017';
    if (!(await isLocalMongoReachable(uri))) return;

    const dbName = `balaji_setup_test_${Date.now()}`;
    process.env.MONGODB_ENABLED = 'true';
    process.env.MONGODB_URI = uri;
    process.env.MONGODB_DB_NAME = dbName;

    const store = await initDataStore();
    expect(await store.countUsers()).toBe(0);

    const srv = await startServer();
    try {
      const before = await apiJson(srv.baseUrl, '/api/setup/status');
      expect(before.status).toBe(200);
      expect(before.body.needsSetup).toBe(true);
      expect(before.body.database).toBe('mongodb');

      const done = await apiJson(srv.baseUrl, '/api/setup/complete', {
        method: 'POST',
        body: JSON.stringify({
          shopName: 'Gupta Pharma ERP',
          city: 'Lucknow',
          stateName: 'UTTAR PRADESH',
          stateCode: '09',
          jurisdiction: 'LUCKNOW',
          ownerName: 'Amit Gupta',
          username: 'amit',
          password: 'strongpassword123',
        }),
      });
      expect(done.status).toBe(201);
      expect(done.body.settings.shopName).toBe('Gupta Pharma ERP');

      const after = await apiJson(srv.baseUrl, '/api/setup/status');
      expect(after.body.needsSetup).toBe(false);

      const locked = await apiJson(srv.baseUrl, '/api/setup/complete', {
        method: 'POST',
        body: JSON.stringify({
          shopName: 'Hijack',
          stateCode: '09',
          jurisdiction: 'DELHI',
          ownerName: 'Bad',
          username: 'badadmin',
          password: 'strongpassword123',
        }),
      });
      expect(locked.status).toBe(409);
    } finally {
      await srv.close();
      await closeDataStore();
      const cleanupClient = new MongoClient(uri);
      await cleanupClient.connect();
      await cleanupClient.db(dbName).dropDatabase();
      await cleanupClient.close();
    }
  });

  it('runs full billing lifecycle on MongoDB when local mongod is available', async () => {
    const uri = 'mongodb://127.0.0.1:27017';
    if (!(await isLocalMongoReachable(uri))) {
      console.warn('[dual-db.test] Local MongoDB not reachable — skipping live Mongo test.');
      return;
    }

    const dbName = `balaji_billing_test_${Date.now()}`;
    process.env.MONGODB_ENABLED = 'true';
    process.env.MONGODB_URI = uri;
    process.env.MONGODB_DB_NAME = dbName;
    process.env.BACKUP_DIR = path.join(tmpDir, 'mongo-backups');

    const store = await initDataStore();
    await store.ensureSeeded();

    const srv = await startServer();
    try {
      const health = await apiJson(srv.baseUrl, '/api/health');
      expect(health.status).toBe(200);
      expect(health.body.database).toBe('mongodb');
      expect(health.body.dbLabel).toBe('MongoDB');

      // Login
      const login = await apiJson(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'owner', password: 'owner123' }),
      });
      expect(login.status).toBe(200);
      const token = login.body.token as string;

      // Seeded parties & items
      const partiesRes = await apiJson(srv.baseUrl, '/api/parties', {}, token);
      expect(partiesRes.status).toBe(200);
      expect(partiesRes.body.length).toBeGreaterThanOrEqual(3);

      const itemsRes = await apiJson(srv.baseUrl, '/api/items', {}, token);
      expect(itemsRes.status).toBe(200);
      expect(itemsRes.body.length).toBeGreaterThanOrEqual(5);

      const party = partiesRes.body[0];
      const item = itemsRes.body[0];
      const startStock = Number(item.stockMilli);

      // Duplicate username conflict returns 409
      const dupUser = await apiJson(
        srv.baseUrl,
        '/api/auth/users',
        {
          method: 'POST',
          body: JSON.stringify({
            username: 'owner',
            name: 'Duplicate',
            password: 'password123',
            role: 'OPERATOR',
          }),
        },
        token
      );
      expect(dupUser.status).toBe(409);

      // Create Challan 1 (idempotency check)
      const ch1Res = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': 'mongo-idem-1' },
          body: JSON.stringify({
            partyId: party.id,
            billDate: '2026-12-27',
            billTime: '11:00',
            isGst: false,
            items: [
              { itemId: item.id, particulars: item.name, pack: item.packSize, qty: 10, ratePaise: 500 },
            ],
          }),
        },
        token
      );
      expect(ch1Res.status).toBe(201);
      const ch1Replay = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': 'mongo-idem-1' },
          body: JSON.stringify({
            partyId: party.id,
            billDate: '2026-12-27',
            billTime: '11:00',
            isGst: false,
            items: [
              { itemId: item.id, particulars: item.name, pack: item.packSize, qty: 10, ratePaise: 500 },
            ],
          }),
        },
        token
      );
      expect(ch1Replay.body.id).toBe(ch1Res.body.id);

      // Stock deducted exactly once
      const itemAfterCh1 = await apiJson(srv.baseUrl, `/api/items/${item.id}`, {}, token);
      expect(Number(itemAfterCh1.body.stockMilli)).toBe(startStock - 10000);

      // Create Challan 2 and merge Challan 1 + 2
      const ch2Res = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: party.id,
            billDate: '2026-12-27',
            billTime: '11:30',
            isGst: false,
            items: [
              { itemId: item.id, particulars: item.name, pack: item.packSize, qty: 5, ratePaise: 500 },
            ],
          }),
        },
        token
      );
      expect(ch2Res.status).toBe(201);

      const mergeRes = await apiJson(
        srv.baseUrl,
        '/api/challans/merge',
        {
          method: 'POST',
          body: JSON.stringify({
            challanIds: [ch1Res.body.id, ch2Res.body.id],
            billDate: '2026-12-27',
            billTime: '12:00',
            isGst: false,
          }),
        },
        token
      );
      expect(mergeRes.status).toBe(201);
      expect(mergeRes.body.items[0].qtyMilli).toBe(15000);

      const itemAfterMerge = await apiJson(srv.baseUrl, `/api/items/${item.id}`, {}, token);
      expect(Number(itemAfterMerge.body.stockMilli)).toBe(startStock - 15000);

      // Convert merged challan to Invoice
      const invRes = await apiJson(
        srv.baseUrl,
        '/api/invoices/convert',
        {
          method: 'POST',
          body: JSON.stringify({
            challanIds: [mergeRes.body.id],
            billDate: '2026-12-27',
            billTime: '12:15',
            isGst: true,
          }),
        },
        token
      );
      expect(invRes.status).toBe(201);
      expect(invRes.body.isGst).toBe(true);

      // Payment receipt
      const payRes = await apiJson(
        srv.baseUrl,
        '/api/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: party.id,
            paymentDate: '2026-12-27',
            direction: 'RECEIPT',
            mode: 'UPI',
            amountPaise: 100000,
            referenceNo: 'UTR123',
            remarks: 'Advance',
          }),
        },
        token
      );
      expect(payRes.status).toBe(201);

      // Reports & Backup JSON export
      const dash = await apiJson(srv.baseUrl, '/api/reports/dashboard', {}, token);
      expect(dash.status).toBe(200);
      expect(dash.body.totalParties).toBeGreaterThanOrEqual(3);

      const gst = await apiJson(srv.baseUrl, '/api/reports/gst-summary', {}, token);
      expect(gst.status).toBe(200);

      const backupRun = await apiJson(srv.baseUrl, '/api/backup/run', { method: 'POST' }, token);
      expect(backupRun.status).toBe(201);
      expect(String(backupRun.body.file)).toMatch(/\.json$/);

      const backupList = await apiJson(srv.baseUrl, '/api/backup/list', {}, token);
      expect(backupList.status).toBe(200);
      expect(backupList.body.engine).toBe('mongodb');
      expect(backupList.body.backups.length).toBe(1);

      // Audit logs captured
      const audit = await apiJson(srv.baseUrl, '/api/audit-logs', {}, token);
      expect(audit.status).toBe(200);
      expect(audit.body.length).toBeGreaterThan(0);
    } finally {
      await srv.close();
      await closeDataStore();
      const cleanupClient = new MongoClient(uri);
      await cleanupClient.connect();
      await cleanupClient.db(dbName).dropDatabase();
      await cleanupClient.close();
    }
  });
});
