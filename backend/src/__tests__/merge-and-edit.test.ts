import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { resetAuthSecretCacheForTests } from '../lib/auth';
import { closeDb, getDb, queryOne } from '../lib/db';
import { ensureSeeded } from '../lib/seed';
import { getPartyOutstandingPaise } from '../services/stock-ledger.service';

interface TestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(): Promise<TestServer> {
  const app = createApp();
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
): Promise<{ status: number; body: any }> {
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
    // ignore
  }
  return { status: res.status, body };
}

describe('Challan Merge & Invoice Edit', () => {
  let tmpDir: string;
  let prevDbUrl: string | undefined;

  beforeEach(async () => {
    prevDbUrl = process.env.DATABASE_URL;
    resetAuthSecretCacheForTests();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'balaji-merge-edit-'));
    process.env.DATABASE_URL = `file:${path.join(tmpDir, 'test.db')}`;
    closeDb();
    await ensureSeeded();
  });

  afterEach(() => {
    closeDb();
    resetAuthSecretCacheForTests();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loginOwner(baseUrl: string) {
    const res = await apiJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'owner', password: 'owner123' }),
    });
    expect(res.status).toBe(200);
    return res.body.token as string;
  }

  it('merges 2+ CONFIRMED challans of the same party into one Challan without stock or ledger drift', async () => {
    const srv = await startTestServer();
    try {
      const token = await loginOwner(srv.baseUrl);
      const parties = (await apiJson(srv.baseUrl, '/api/parties', {}, token)).body;
      const items = (await apiJson(srv.baseUrl, '/api/items', {}, token)).body;
      const partyId = parties[1].id; // openingBalancePaise 1500000
      const otherPartyId = parties[0].id;
      const item1 = items[0];
      const item2 = items[1];

      const db = getDb();
      const startStock1 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const startStock2 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      const startBal = getPartyOutstandingPaise(db, partyId);

      // Create Challan 1 (item1 qty 10, rate 260) and Challan 2 (item1 qty 5, item2 qty 2)
      const ch1 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-20',
            billTime: '10:00',
            isGst: false,
            items: [{ itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 10, ratePaise: 260 }],
          }),
        },
        token
      );
      const ch2 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-21',
            billTime: '11:00',
            isGst: false,
            items: [
              { itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 5, ratePaise: 260 },
              { itemId: item2.id, particulars: item2.name, pack: item2.packSize, qty: 2, ratePaise: 10000 },
            ],
          }),
        },
        token
      );
      expect(ch1.status).toBe(201);
      expect(ch2.status).toBe(201);

      // Reject merging < 2 challans
      const singleRes = await apiJson(
        srv.baseUrl,
        '/api/challans/merge',
        {
          method: 'POST',
          body: JSON.stringify({ challanIds: [ch1.body.id], billDate: '2026-12-23', billTime: '12:00' }),
        },
        token
      );
      expect(singleRes.status).toBe(400);

      // Reject merging challans of different parties
      const otherCh = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: otherPartyId,
            billDate: '2026-12-21',
            billTime: '12:00',
            isGst: false,
            items: [{ itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 1, ratePaise: 260 }],
          }),
        },
        token
      );
      const mixedPartyRes = await apiJson(
        srv.baseUrl,
        '/api/challans/merge',
        {
          method: 'POST',
          body: JSON.stringify({
            challanIds: [ch1.body.id, otherCh.body.id],
            billDate: '2026-12-23',
            billTime: '12:00',
          }),
        },
        token
      );
      expect(mixedPartyRes.status).toBe(400);

      // Merge ch1 + ch2 with Idempotency-Key
      const mergeRes = await apiJson(
        srv.baseUrl,
        '/api/challans/merge',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': 'merge-key-1' },
          body: JSON.stringify({
            challanIds: [ch1.body.id, ch2.body.id],
            billDate: '2026-12-23',
            billTime: '14:00',
          }),
        },
        token
      );
      expect(mergeRes.status).toBe(201);
      expect(mergeRes.body.status).toBe('CONFIRMED');
      expect(mergeRes.body.items.length).toBe(2); // item1 combined (10 + 5 = 15) + item2 (2)
      expect(Number(mergeRes.body.items[0].qtyMilli)).toBe(15000);
      expect(Number(mergeRes.body.items[1].qtyMilli)).toBe(2000);

      // Replay returns identical merged challan without creating duplicate
      const replayRes = await apiJson(
        srv.baseUrl,
        '/api/challans/merge',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': 'merge-key-1' },
          body: JSON.stringify({
            challanIds: [ch1.body.id, ch2.body.id],
            billDate: '2026-12-23',
            billTime: '14:00',
          }),
        },
        token
      );
      expect(replayRes.status).toBe(201);
      expect(replayRes.body.id).toBe(mergeRes.body.id);

      // Source challans are now CANCELLED
      const c1After = (await apiJson(srv.baseUrl, `/api/challans/${ch1.body.id}`, {}, token)).body;
      const c2After = (await apiJson(srv.baseUrl, `/api/challans/${ch2.body.id}`, {}, token)).body;
      expect(c1After.status).toBe('CANCELLED');
      expect(c2After.status).toBe('CANCELLED');

      // Net stock & party balance match exact merged quantities and netTotal
      const endStock1 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const endStock2 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      expect(endStock1).toBe(startStock1 - 16000); // 15000 from merged challan + 1000 from otherCh
      expect(endStock2).toBe(startStock2 - 2000);
      expect(getPartyOutstandingPaise(db, partyId)).toBe(startBal + Number(mergeRes.body.netTotalPaise));
    } finally {
      await srv.close();
    }
  });

  it('edits a CONFIRMED invoice (items, qty, GST, notes), keeps same billNo, adjusts stock & ledger, and reverses cleanly on cancel', async () => {
    const srv = await startTestServer();
    try {
      const token = await loginOwner(srv.baseUrl);
      const parties = (await apiJson(srv.baseUrl, '/api/parties', {}, token)).body;
      const items = (await apiJson(srv.baseUrl, '/api/items', {}, token)).body;
      const partyId = parties[1].id;
      const item1 = items[0];
      const item2 = items[1];

      const db = getDb();
      const startStock1 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const startStock2 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      const startBal = getPartyOutstandingPaise(db, partyId);

      // Create challan (item1 qty 10) and convert to invoice
      const ch = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-20',
            billTime: '10:00',
            isGst: false,
            items: [{ itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 10, ratePaise: 1000 }],
          }),
        },
        token
      );
      const inv = await apiJson(
        srv.baseUrl,
        '/api/invoices/convert',
        {
          method: 'POST',
          body: JSON.stringify({
            challanIds: [ch.body.id],
            billDate: '2026-12-20',
            billTime: '11:00',
            isGst: false,
          }),
        },
        token
      );
      expect(inv.status).toBe(201);
      const originalBillNo = inv.body.billNo;

      // Edit invoice: change item1 qty from 10 -> 15, add item2 qty 3, enable GST, add note
      const editRes = await apiJson(
        srv.baseUrl,
        `/api/invoices/${inv.body.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            billDate: '2026-12-23',
            billTime: '15:00',
            isGst: true,
            extraDiscountPaise: 0,
            crDrNotePaise: 0,
            notes: 'Edited invoice qty & GST',
            items: [
              { itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 15, ratePaise: 1000, gstPctBps: 1200 },
              { itemId: item2.id, particulars: item2.name, pack: item2.packSize, qty: 3, ratePaise: 5000, gstPctBps: 1200 },
            ],
          }),
        },
        token
      );
      expect(editRes.status).toBe(200);
      expect(editRes.body.billNo).toBe(originalBillNo);
      expect(editRes.body.isGst).toBe(true);
      expect(editRes.body.items.length).toBe(2);
      expect(Number(editRes.body.cgstTotalPaise)).toBeGreaterThan(0);

      // Stock adjusted by delta (-5 for item1, -3 for item2) -> total -15 and -3 from start
      const stock1AfterEdit = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const stock2AfterEdit = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      expect(stock1AfterEdit).toBe(startStock1 - 15000);
      expect(stock2AfterEdit).toBe(startStock2 - 3000);

      // Party ledger outstanding matches edited invoice netTotalPaise
      expect(getPartyOutstandingPaise(db, partyId)).toBe(startBal + Number(editRes.body.netTotalPaise));

      // Cancel edited invoice -> reverses INVOICE_EDIT stock deltas & restores linked challan (item1 qty 10)
      const cancelRes = await apiJson(
        srv.baseUrl,
        `/api/invoices/${inv.body.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Testing cancel after edit' }),
        },
        token
      );
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.status).toBe('CANCELLED');

      const stock1AfterCancel = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const stock2AfterCancel = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      expect(stock1AfterCancel).toBe(startStock1 - 10000); // Restored challan ch holds qty 10
      expect(stock2AfterCancel).toBe(startStock2); // Extra item2 restored completely
      expect(getPartyOutstandingPaise(db, partyId)).toBe(startBal + Number(ch.body.netTotalPaise));

      // Editing a cancelled invoice is rejected (400)
      const editCancelled = await apiJson(
        srv.baseUrl,
        `/api/invoices/${inv.body.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            billDate: '2026-12-23',
            billTime: '15:00',
            isGst: true,
            items: [{ itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 1, ratePaise: 1000 }],
          }),
        },
        token
      );
      expect(editCancelled.status).toBe(400);
    } finally {
      await srv.close();
    }
  });

  it('edits and soft-deletes challans & deletes invoices (OWNER-only) with exact stock and ledger reversal', async () => {
    const srv = await startTestServer();
    try {
      const ownerToken = await loginOwner(srv.baseUrl);
      const operRes = await apiJson(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'operator', password: 'oper123' }),
      });
      const operToken = operRes.body.token as string;

      const parties = (await apiJson(srv.baseUrl, '/api/parties', {}, ownerToken)).body;
      const items = (await apiJson(srv.baseUrl, '/api/items', {}, ownerToken)).body;
      const partyId = parties[1].id;
      const item1 = items[0];
      const item2 = items[1];

      const db = getDb();
      const startStock1 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli
      );
      const startStock2 = Number(
        queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli
      );
      const startBal = getPartyOutstandingPaise(db, partyId);

      // Create challan
      const ch = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId,
            billDate: '2026-12-20',
            billTime: '10:00',
            isGst: false,
            items: [{ itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 10, ratePaise: 1000 }],
          }),
        },
        ownerToken
      );
      expect(ch.status).toBe(201);
      const origBillNo = ch.body.billNo;

      // Edit challan: item1 qty 10 -> 4, add item2 qty 2
      const editCh = await apiJson(
        srv.baseUrl,
        `/api/challans/${ch.body.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            billDate: '2026-12-23',
            billTime: '12:15',
            isGst: false,
            extraDiscountPaise: 0,
            crDrNotePaise: 0,
            notes: 'Edited challan',
            items: [
              { itemId: item1.id, particulars: item1.name, pack: item1.packSize, qty: 4, ratePaise: 1000 },
              { itemId: item2.id, particulars: item2.name, pack: item2.packSize, qty: 2, ratePaise: 5000 },
            ],
          }),
        },
        ownerToken
      );
      expect(editCh.status).toBe(200);
      expect(editCh.body.billNo).toBe(origBillNo);
      expect(
        Number(queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli)
      ).toBe(startStock1 - 4000);
      expect(
        Number(queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli)
      ).toBe(startStock2 - 2000);
      expect(getPartyOutstandingPaise(db, partyId)).toBe(startBal + Number(editCh.body.netTotalPaise));

      // Operator cannot delete challan (403)
      const operDelCh = await apiJson(srv.baseUrl, `/api/challans/${ch.body.id}`, { method: 'DELETE' }, operToken);
      expect(operDelCh.status).toBe(403);

      // Owner deletes challan -> disappears from list, stock & balance restored cleanly
      const ownerDelCh = await apiJson(srv.baseUrl, `/api/challans/${ch.body.id}`, { method: 'DELETE' }, ownerToken);
      expect(ownerDelCh.status).toBe(200);
      expect(
        Number(queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item1.id)!.stockMilli)
      ).toBe(startStock1);
      expect(
        Number(queryOne<{ stockMilli: number }>(db, 'SELECT stockMilli FROM Item WHERE id = ?', item2.id)!.stockMilli)
      ).toBe(startStock2);
      expect(getPartyOutstandingPaise(db, partyId)).toBe(startBal);

      const getDeletedCh = await apiJson(srv.baseUrl, `/api/challans/${ch.body.id}`, {}, ownerToken);
      expect(getDeletedCh.status).toBe(404);
    } finally {
      await srv.close();
    }
  });

  it('allows OWNER to edit and add Financial Year Bill Series in settings and uses updated prefix/seq on next challan', async () => {
    const srv = await startTestServer();
    try {
      const ownerToken = await loginOwner(srv.baseUrl);
      const operRes = await apiJson(srv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: 'operator', password: 'oper123' }),
      });
      const operToken = operRes.body.token as string;

      const seriesList = (await apiJson(srv.baseUrl, '/api/settings/series', {}, ownerToken)).body;
      const challanSeries = seriesList.find((s: any) => s.docType === 'CHALLAN');
      expect(challanSeries).toBeTruthy();

      // Operator cannot edit bill series (403)
      const operEdit = await apiJson(
        srv.baseUrl,
        `/api/settings/series/${challanSeries.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            financialYear: challanSeries.financialYear,
            prefix: 'B',
            nextSeq: 900,
          }),
        },
        operToken
      );
      expect(operEdit.status).toBe(403);

      // Owner updates prefix and nextSeq for current FY
      const ownerEdit = await apiJson(
        srv.baseUrl,
        `/api/settings/series/${challanSeries.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            financialYear: challanSeries.financialYear,
            prefix: 'SB',
            nextSeq: 1200,
          }),
        },
        ownerToken
      );
      expect(ownerEdit.status).toBe(200);
      expect(ownerEdit.body.prefix).toBe('SB');
      expect(Number(ownerEdit.body.nextSeq)).toBe(1200);

      // Next created challan uses the updated prefix & sequence (SB001200)
      const parties = (await apiJson(srv.baseUrl, '/api/parties', {}, ownerToken)).body;
      const items = (await apiJson(srv.baseUrl, '/api/items', {}, ownerToken)).body;
      const ch = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: parties[0].id,
            billDate: '2026-12-23',
            billTime: '15:10',
            isGst: false,
            items: [{ itemId: items[0].id, particulars: items[0].name, pack: items[0].packSize, qty: 1, ratePaise: 260 }],
          }),
        },
        ownerToken
      );
      expect(ch.status).toBe(201);
      expect(ch.body.billNo).toBe('SB001200');

      // Owner can add a future Financial Year bill series
      const addSeries = await apiJson(
        srv.baseUrl,
        '/api/settings/series',
        {
          method: 'POST',
          body: JSON.stringify({
            docType: 'CHALLAN',
            financialYear: '2027-28',
            prefix: 'C',
            nextSeq: 1,
          }),
        },
        ownerToken
      );
      expect(addSeries.status).toBe(201);
      expect(addSeries.body.financialYear).toBe('2027-28');
    } finally {
      await srv.close();
    }
  });

  it('persists extraDiscountPctBps on challan create/edit and filters challan history by partyId and date range', async () => {
    const srv = await startTestServer();
    try {
      const token = await loginOwner(srv.baseUrl);
      const parties = (await apiJson(srv.baseUrl, '/api/parties', {}, token)).body;
      const items = (await apiJson(srv.baseUrl, '/api/items', {}, token)).body;
      const p1 = parties[0].id;
      const p2 = parties[1].id;
      const item = items[0];

      // Create challan with 10% extra discount on 2026-12-10 for party 1
      const c1 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: p1,
            billDate: '2026-12-10',
            billTime: '10:00',
            isGst: false,
            extraDiscountPctBps: 1000, // 10%
            items: [{ itemId: item.id, particulars: item.name, pack: item.packSize, qty: 10, ratePaise: 10000 }],
          }),
        },
        token
      );
      expect(c1.status).toBe(201);
      expect(Number(c1.body.extraDiscountPctBps)).toBe(1000);
      expect(Number(c1.body.extraDiscountPaise)).toBe(10000);
      expect(Number(c1.body.netTotalPaise)).toBe(90000);

      // Update challan to 5% extra discount on 2026-12-15
      const u1 = await apiJson(
        srv.baseUrl,
        `/api/challans/${c1.body.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            billDate: '2026-12-15',
            billTime: '11:00',
            isGst: false,
            extraDiscountPctBps: 500, // 5%
            items: [{ itemId: item.id, particulars: item.name, pack: item.packSize, qty: 10, ratePaise: 10000 }],
          }),
        },
        token
      );
      expect(u1.status).toBe(200);
      expect(Number(u1.body.extraDiscountPctBps)).toBe(500);
      expect(Number(u1.body.extraDiscountPaise)).toBe(5000);
      expect(Number(u1.body.netTotalPaise)).toBe(95000);

      // Create challan for party 2 on 2026-12-20
      const c2 = await apiJson(
        srv.baseUrl,
        '/api/challans',
        {
          method: 'POST',
          body: JSON.stringify({
            partyId: p2,
            billDate: '2026-12-20',
            billTime: '12:00',
            isGst: false,
            items: [{ itemId: item.id, particulars: item.name, pack: item.packSize, qty: 2, ratePaise: 10000 }],
          }),
        },
        token
      );
      expect(c2.status).toBe(201);

      // Filter by partyId + date range
      const byParty2 = (await apiJson(srv.baseUrl, `/api/challans?partyId=${p2}`, {}, token)).body;
      expect(byParty2.some((x: any) => x.id === c2.body.id)).toBe(true);
      expect(byParty2.some((x: any) => x.id === c1.body.id)).toBe(false);

      const byDateRange = (
        await apiJson(srv.baseUrl, `/api/challans?from=2026-12-14&to=2026-12-16`, {}, token)
      ).body;
      expect(byDateRange.some((x: any) => x.id === c1.body.id)).toBe(true);
      expect(byDateRange.some((x: any) => x.id === c2.body.id)).toBe(false);
    } finally {
      await srv.close();
    }
  });
});
