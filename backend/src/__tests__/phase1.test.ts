import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { resetAuthSecretCacheForTests } from '../lib/auth';
import { listBackups, pruneOldBackups, resolveSafeBackupFilePath, runStartupBackupAndIntegrityCheck } from '../lib/backup';
import { closeDb, getDb, queryAll, queryOne } from '../lib/db';
import { ensureSeeded } from '../lib/seed';

interface TestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(options?: Parameters<typeof createApp>[0]): Promise<TestServer> {
  const app = createApp(options);
  // Add a test-only route before error handler? No, createApp mounts error handler at end,
  // so for 500 error-handler tests we create a tiny express app or hit a mocked failure.
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function apiJson(
  baseUrl: string,
  routePath: string,
  init: RequestInit = {},
  token?: string
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${routePath}`, { ...init, headers });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // plain text
  }
  return { status: res.status, body, headers: res.headers };
}

describe('Phase 1: Security, Validation, Permissions, Idempotency & Backups', () => {
  let tmpDir: string;
  let dbFile: string;
  let prevDbUrl: string | undefined;
  let prevJwtSecret: string | undefined;

  beforeEach(async () => {
    prevDbUrl = process.env.DATABASE_URL;
    prevJwtSecret = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    resetAuthSecretCacheForTests();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'balaji-p1-'));
    dbFile = path.join(tmpDir, 'test.db');
    process.env.DATABASE_URL = `file:${dbFile}`;
    closeDb();
    await ensureSeeded();
  });

  afterEach(() => {
    closeDb();
    resetAuthSecretCacheForTests();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loginAs(baseUrl: string, username: string, password: string) {
    const res = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    return res.body as { token: string; user: { id: string; role: string; mustChangePassword: boolean } };
  }

  it('auto-generates and persists JWT secret next to DB, rejects ?token= auth, and validates user in DB on every request', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      expect(ownerLogin.user.mustChangePassword).toBe(true);

      const secretFile = path.join(tmpDir, 'jwt.secret');
      expect(fs.existsSync(secretFile)).toBe(true);
      const savedSecret = fs.readFileSync(secretFile, 'utf8').trim();
      expect(savedSecret.length).toBeGreaterThanOrEqual(64);

      // ?token= query param must be rejected
      const queryAuthRes = await fetch(
        `${srv.baseUrl}/api/parties?token=${encodeURIComponent(ownerLogin.token)}`
      );
      expect(queryAuthRes.status).toBe(401);

      // Bearer header works
      const bearerRes = await apiJson(srv.baseUrl, '/api/parties', {}, ownerLogin.token);
      expect(bearerRes.status).toBe(200);

      // Role change in DB takes effect immediately without re-login
      const operLogin = await loginAs(srv.baseUrl, 'operator', 'oper123');
      const db = getDb();
      db.prepare("UPDATE User SET role = 'OWNER' WHERE id = ?").run(operLogin.user.id);
      const meAfterPromote = await apiJson(srv.baseUrl, '/api/auth/me', {}, operLogin.token);
      expect(meAfterPromote.status).toBe(200);
      expect(meAfterPromote.body.user.role).toBe('OWNER');

      // Deactivating user in DB immediately invalidates existing token
      db.prepare('UPDATE User SET isActive = 0 WHERE id = ?').run(operLogin.user.id);
      const afterDeactivate = await apiJson(srv.baseUrl, '/api/auth/me', {}, operLogin.token);
      expect(afterDeactivate.status).toBe(401);
    } finally {
      await srv.close();
    }
  });

  it('rate limits repeated login attempts, logs failed logins to AuditLog, and enforces min 8-char password & change-password', async () => {
    const srv = await startTestServer();
    try {
      const uniqueUser = `ratelimit_${Date.now()}`;
      for (let i = 0; i < 10; i++) {
        const failRes = await apiJson(srv.baseUrl, '/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username: uniqueUser, password: 'wrongpassword' }),
        });
        expect(failRes.status).toBe(401);
      }

      const blockedRes = await apiJson(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: uniqueUser, password: 'wrongpassword' }),
      });
      expect(blockedRes.status).toBe(429);

      const db = getDb();
      const failedAudits = queryAll<Record<string, unknown>>(
        db,
        "SELECT * FROM AuditLog WHERE action = 'LOGIN' AND username = ?",
        uniqueUser
      );
      expect(failedAudits.length).toBe(10);

      // Existing seeded operator can still login with short password, then must change to >= 8 chars
      const operLogin = await loginAs(srv.baseUrl, 'operator', 'oper123');
      expect(operLogin.user.mustChangePassword).toBe(true);

      const shortPwdRes = await apiJson(
        srv.baseUrl,
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword: 'oper123', newPassword: 'short' }),
        },
        operLogin.token
      );
      expect(shortPwdRes.status).toBe(400);

      const wrongCurrentRes = await apiJson(
        srv.baseUrl,
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword: 'wrong123', newPassword: 'NewPassword123' }),
        },
        operLogin.token
      );
      expect(wrongCurrentRes.status).toBe(400);

      const changeOkRes = await apiJson(
        srv.baseUrl,
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword: 'oper123', newPassword: 'NewPassword123' }),
        },
        operLogin.token
      );
      expect(changeOkRes.status).toBe(200);
      expect(changeOkRes.body.user.mustChangePassword).toBe(false);

      // Creating new user with < 8 char password fails
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      const createShortUser = await apiJson(
        srv.baseUrl,
        '/api/auth/users',
        {
          method: 'POST',
          body: JSON.stringify({
            username: 'staff1',
            name: 'Staff One',
            password: '1234567',
            role: 'OPERATOR',
          }),
        },
        ownerLogin.token
      );
      expect(createShortUser.status).toBe(400);

      // Creating duplicate username returns 409 friendly conflict
      const dupUser = await apiJson(
        srv.baseUrl,
        '/api/auth/users',
        {
          method: 'POST',
          body: JSON.stringify({
            username: 'owner',
            name: 'Duplicate Owner',
            password: 'Password123',
            role: 'OWNER',
          }),
        },
        ownerLogin.token
      );
      expect(dupUser.status).toBe(409);
      expect(dupUser.body.error).toContain('Username already exists');
    } finally {
      await srv.close();
    }
  });

  it('protects the last active OWNER from deactivation or demotion', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');

      const demoteRes = await apiJson(
        srv.baseUrl,
        `/api/auth/users/${ownerLogin.user.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role: 'OPERATOR' }),
        },
        ownerLogin.token
      );
      expect(demoteRes.status).toBe(400);
      expect(demoteRes.body.error).toContain('last active owner');

      const deactivateRes = await apiJson(
        srv.baseUrl,
        `/api/auth/users/${ownerLogin.user.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: false }),
        },
        ownerLogin.token
      );
      expect(deactivateRes.status).toBe(400);

      // Create a second active owner, then demoting the first succeeds
      const secondOwner = await apiJson(
        srv.baseUrl,
        '/api/auth/users',
        {
          method: 'POST',
          body: JSON.stringify({
            username: 'owner2',
            name: 'Second Owner',
            password: 'Owner2Password',
            role: 'OWNER',
          }),
        },
        ownerLogin.token
      );
      expect(secondOwner.status).toBe(201);

      const demoteNowOk = await apiJson(
        srv.baseUrl,
        `/api/auth/users/${ownerLogin.user.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role: 'OPERATOR' }),
        },
        ownerLogin.token
      );
      expect(demoteNowOk.status).toBe(200);
      expect(demoteNowOk.body.role).toBe('OPERATOR');
    } finally {
      await srv.close();
    }
  });

  it('enforces OWNER-only permissions on cancel, delete, and stock adjust while allowing OPERATOR creates/reads', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      const operLogin = await loginAs(srv.baseUrl, 'operator', 'oper123');

      const partiesRes = await apiJson(srv.baseUrl, '/api/parties', {}, operLogin.token);
      const itemsRes = await apiJson(srv.baseUrl, '/api/items', {}, operLogin.token);
      const partyId = partiesRes.body[0].id;
      const itemId = itemsRes.body[0].id;

      // Operator can create a challan and a payment
      const createChRes = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-19',
            billTime: '10:30',
            isGst: false,
            items: [{ itemId, particulars: 'FL SHARP', pack: '2', qty: 5, ratePaise: 260 }],
          }),
        },
        operLogin.token
      );
      expect(createChRes.status).toBe(201);

      const createPayRes = await apiJson(
        srv.baseUrl,
        '/api/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            paymentDate: '2026-12-19',
            direction: 'RECEIPT',
            mode: 'CASH',
            amountPaise: 5000,
          }),
        },
        operLogin.token
      );
      expect(createPayRes.status).toBe(201);

      // Operator CANNOT cancel challan, convert+cancel invoice, cancel payment, delete party/item, or adjust stock
      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/challans/${createChRes.body.id}/cancel`,
            { method: 'POST', body: JSON.stringify({ reason: 'test' }) },
            operLogin.token
          )
        ).status
      ).toBe(403);

      const convRes = await apiJson(
        srv.baseUrl,
        '/api/invoices/convert',
        {
          method: 'POST',
          body: JSON.stringify({
            challanIds: [createChRes.body.id],
            billDate: '2026-12-19',
            billTime: '11:00',
            isGst: true,
          }),
        },
        operLogin.token
      );
      expect(convRes.status).toBe(201);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/invoices/${convRes.body.id}/cancel`,
            { method: 'POST', body: JSON.stringify({ reason: 'test' }) },
            operLogin.token
          )
        ).status
      ).toBe(403);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/payments/${createPayRes.body.id}/cancel`,
            { method: 'POST' },
            operLogin.token
          )
        ).status
      ).toBe(403);

      expect(
        (
          await apiJson(srv.baseUrl, `/api/parties/${partyId}`, { method: 'DELETE' }, operLogin.token)
        ).status
      ).toBe(403);

      expect(
        (
          await apiJson(srv.baseUrl, `/api/items/${itemId}`, { method: 'DELETE' }, operLogin.token)
        ).status
      ).toBe(403);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            '/api/stock/adjust',
            {
              method: 'POST',
              body: JSON.stringify({ itemId, txType: 'IN', qty: 10 }),
            },
            operLogin.token
          )
        ).status
      ).toBe(403);

      // Owner CAN perform those operations
      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/invoices/${convRes.body.id}/cancel`,
            { method: 'POST', body: JSON.stringify({ reason: 'owner cancel' }) },
            ownerLogin.token
          )
        ).status
      ).toBe(200);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/challans/${createChRes.body.id}/cancel`,
            { method: 'POST', body: JSON.stringify({ reason: 'owner cancel' }) },
            ownerLogin.token
          )
        ).status
      ).toBe(200);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            `/api/payments/${createPayRes.body.id}/cancel`,
            { method: 'POST' },
            ownerLogin.token
          )
        ).status
      ).toBe(200);

      expect(
        (
          await apiJson(
            srv.baseUrl,
            '/api/stock/adjust',
            {
              method: 'POST',
              body: JSON.stringify({ itemId, txType: 'IN', qty: 2 }),
            },
            ownerLogin.token
          )
        ).status
      ).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('validates dates, quantities, and paise bounds as HTTP 400 (never 500) and hides 500 internals behind errorId', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      const partiesRes = await apiJson(srv.baseUrl, '/api/parties', {}, ownerLogin.token);
      const itemsRes = await apiJson(srv.baseUrl, '/api/items', {}, ownerLogin.token);
      const partyId = partiesRes.body[0].id;
      const itemId = itemsRes.body[0].id;

      // Invalid calendar date
      const badDateChallan = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-02-30',
            billTime: '10:00',
            items: [{ itemId, particulars: 'Test', qty: 1, ratePaise: 100 }],
          }),
        },
        ownerLogin.token
      );
      expect(badDateChallan.status).toBe(400);

      // Invalid query date range
      const badFromQuery = await apiJson(
        srv.baseUrl,
        '/api/reports/sales?from=not-a-date',
        {},
        ownerLogin.token
      );
      expect(badFromQuery.status).toBe(400);

      // Invalid quantity (decimals like 1.004 / negative / non-numeric)
      const badQtyChallan = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-19',
            billTime: '10:00',
            items: [{ itemId, particulars: 'Test', qty: '1.004', ratePaise: 100 }],
          }),
        },
        ownerLogin.token
      );
      expect(badQtyChallan.status).toBe(400);

      const badStockQty = await apiJson(
        srv.baseUrl,
        '/api/stock/adjust',
        {
          method: 'POST',
          body: JSON.stringify({ itemId, txType: 'IN', qty: '1.004' }),
        },
        ownerLogin.token
      );
      expect(badStockQty.status).toBe(400);

      // Excessive paise upper bound
      const hugeRate = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-19',
            billTime: '10:00',
            items: [{ itemId, particulars: 'Test', qty: 1, ratePaise: 99_999_999_999 }],
          }),
        },
        ownerLogin.token
      );
      expect(hugeRate.status).toBe(400);
    } finally {
      await srv.close();
    }
  });

  it('prevents duplicate writes with Idempotency-Key on challan, payment, and invoice convert', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      const partiesRes = await apiJson(srv.baseUrl, '/api/parties', {}, ownerLogin.token);
      const itemsRes = await apiJson(srv.baseUrl, '/api/items', {}, ownerLogin.token);
      const partyId = partiesRes.body[0].id;
      const itemId = itemsRes.body[0].id;

      const db = getDb();
      const beforeStock = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', itemId)!.stockMilli
      );

      // 1. Challan idempotency
      const chKey = 'idem-challan-1';
      const chPayload = {
        partyId,
        billDate: '2026-12-19',
        billTime: '12:00',
        isGst: false,
        items: [{ itemId, particulars: 'FL SHARP', pack: '2', qty: 10, ratePaise: 260 }],
      };
      const ch1 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        { method: 'POST', headers: { 'Idempotency-Key': chKey }, body: JSON.stringify(chPayload) },
        ownerLogin.token
      );
      const ch2 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        { method: 'POST', headers: { 'Idempotency-Key': chKey }, body: JSON.stringify(chPayload) },
        ownerLogin.token
      );
      expect(ch1.status).toBe(201);
      expect(ch2.status).toBe(201);
      expect(ch2.body.id).toBe(ch1.body.id);
      expect(ch2.body.billNo).toBe(ch1.body.billNo);

      const afterStock = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', itemId)!.stockMilli
      );
      expect(afterStock).toBe(beforeStock - 10_000); // Deducted once, not twice

      // 2. Payment idempotency
      const payKey = 'idem-pay-1';
      const payPayload = {
        partyId,
        paymentDate: '2026-12-19',
        direction: 'RECEIPT',
        mode: 'UPI',
        amountPaise: 2500,
      };
      const p1 = await apiJson(
        srv.baseUrl,
        '/api/payments',
        { method: 'POST', headers: { 'Idempotency-Key': payKey }, body: JSON.stringify(payPayload) },
        ownerLogin.token
      );
      const p2 = await apiJson(
        srv.baseUrl,
        '/api/payments',
        { method: 'POST', headers: { 'Idempotency-Key': payKey }, body: JSON.stringify(payPayload) },
        ownerLogin.token
      );
      expect(p1.status).toBe(201);
      expect(p2.body.id).toBe(p1.body.id);
      expect(p2.body.voucherNo).toBe(p1.body.voucherNo);

      // 3. Invoice convert idempotency
      const invKey = 'idem-inv-1';
      const invPayload = {
        challanIds: [ch1.body.id],
        billDate: '2026-12-19',
        billTime: '12:30',
        isGst: true,
      };
      const i1 = await apiJson(
        srv.baseUrl,
        '/api/invoices/convert',
        { method: 'POST', headers: { 'Idempotency-Key': invKey }, body: JSON.stringify(invPayload) },
        ownerLogin.token
      );
      const i2 = await apiJson(
        srv.baseUrl,
        '/api/invoices/convert',
        { method: 'POST', headers: { 'Idempotency-Key': invKey }, body: JSON.stringify(invPayload) },
        ownerLogin.token
      );
      expect(i1.status).toBe(201);
      expect(i2.status).toBe(201);
      expect(i2.body.id).toBe(i1.body.id);
      expect(i2.body.billNo).toBe(i1.body.billNo);
    } finally {
      await srv.close();
    }
  });

  it('creates VACUUM INTO backups, copies to extra dir, enforces 30-backup retention, and serves OWNER-only backup API', async () => {
    const srv = await startTestServer();
    try {
      const ownerLogin = await loginAs(srv.baseUrl, 'owner', 'owner123');
      const operLogin = await loginAs(srv.baseUrl, 'operator', 'oper123');

      const extraDir = path.join(tmpDir, 'usb-copy');
      await apiJson(
        srv.baseUrl,
        '/api/settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            shopName: 'SHRI BALAJI',
            stateCode: '09',
            jurisdiction: 'GORAKHPUR',
            challanPrefix: 'A',
            invoicePrefix: 'INV',
            defaultIsGst: false,
            backupCopyDir: extraDir,
          }),
        },
        ownerLogin.token
      );

      // Operator is forbidden from backup routes
      expect((await apiJson(srv.baseUrl, '/api/backup/list', {}, operLogin.token)).status).toBe(403);
      expect((await apiJson(srv.baseUrl, '/api/backup/run', { method: 'POST' }, operLogin.token)).status).toBe(403);

      // Owner triggers backup via API
      const runRes = await apiJson(
        srv.baseUrl,
        '/api/backup/run',
        { method: 'POST' },
        ownerLogin.token
      );
      expect(runRes.status).toBe(201);
      expect(runRes.body.file).toMatch(/^backup-\d{8}-\d{6}(?:-\d+)?\.db$/);
      expect(fs.existsSync(path.join(extraDir, runRes.body.file))).toBe(true);

      const listRes = await apiJson(srv.baseUrl, '/api/backup/list', {}, ownerLogin.token);
      expect(listRes.status).toBe(200);
      expect(listRes.body.backups.length).toBeGreaterThanOrEqual(1);

      // Download backup with Authorization header
      const dlRes = await fetch(
        `${srv.baseUrl}/api/backup/${encodeURIComponent(runRes.body.file)}/download`,
        { headers: { Authorization: `Bearer ${ownerLogin.token}` } }
      );
      expect(dlRes.status).toBe(200);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      expect(buf.subarray(0, 15).toString('ascii')).toBe('SQLite format 3');

      // Path traversal rejected
      expect(resolveSafeBackupFilePath('../test.db')).toBeNull();

      // Retention keeps last 30 backups
      const backupsDir = path.join(tmpDir, 'backups');
      for (let i = 1; i <= 33; i++) {
        const name = `backup-20260101-${String(i).padStart(6, '0')}.db`;
        fs.writeFileSync(path.join(backupsDir, name), 'dummy');
      }
      pruneOldBackups(30);
      expect(listBackups().length).toBe(30);

      // Startup check verifies integrity and skips backup when recent backup exists
      const startup = runStartupBackupAndIntegrityCheck();
      expect(startup.integrityOk).toBe(true);
      expect(startup.integrityResult.toLowerCase()).toBe('ok');
      expect(startup.backupCreated).toBeUndefined();
    } finally {
      await srv.close();
    }
  });

  it('guards /api/internal/shutdown with per-launch token and masks 500 errors with errorId', async () => {
    const onInternalShutdown = vi.fn();
    const srv = await startTestServer({
      internalShutdownToken: 'secret-launch-token',
      onInternalShutdown,
    });
    try {
      const badTokenRes = await apiJson(srv.baseUrl, '/api/internal/shutdown', {
        method: 'POST',
        headers: { 'x-internal-shutdown-token': 'wrong' },
      });
      expect(badTokenRes.status).toBe(403);
      expect(onInternalShutdown).not.toHaveBeenCalled();

      const goodTokenRes = await apiJson(srv.baseUrl, '/api/internal/shutdown', {
        method: 'POST',
        headers: { 'x-internal-shutdown-token': 'secret-launch-token' },
      });
      expect(goodTokenRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
      expect(onInternalShutdown).toHaveBeenCalledTimes(1);
    } finally {
      await srv.close();
    }

    // Verify 500 error masking with errorId by triggering an unexpected DB error
    const errSrv = await startTestServer();
    try {
      const ownerLogin = await loginAs(errSrv.baseUrl, 'owner', 'owner123');
      const db = getDb();
      db.exec('DROP TABLE AuditLog');
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const errRes = await apiJson(errSrv.baseUrl, '/api/audit-logs', {}, ownerLogin.token);
      expect(errRes.status).toBe(500);
      expect(errRes.body.error).toBe('Internal server error');
      expect(typeof errRes.body.errorId).toBe('string');
      expect(errRes.body.errorId.length).toBeGreaterThan(0);
      expect(errSpy).toHaveBeenCalled();
      errSpy.mockRestore();
    } finally {
      await errSrv.close();
    }
  });
});
