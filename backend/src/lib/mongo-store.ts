import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { Collection, Db, MongoClient } from 'mongodb';
import {
  BillCalculationResult,
  DocType,
  LineItemInput,
  ShopSettingsDTO,
  calculateBill,
  formatBillNumber,
  formatQtyMilli,
  getFinancialYear,
  rupeesToPaise,
} from '@balaji/shared';
import type { PrintableDocumentData } from '../services/print.service';
import type { LedgerTxType, StockTxType } from '../services/stock-ledger.service';
import { newId } from './db';
import { getMongoBackupDir, getMongoDbName, getMongoUri } from './db-config';
import type {
  AuditInput,
  AuthActor,
  BackupFileDTO,
  BackupRunDTO,
  ConvertInvoicePayload,
  CreateChallanPayload,
  CreatePaymentPayload,
  DateRangeFilter,
  IDataStore,
  InitialSetupPayload,
  ItemInput,
  MergeChallansPayload,
  PartyInput,
  UpdateChallanPayload,
  UserDTO,
  UserRecord,
} from './datastore';
import { mapPrintableDoc } from './sqlite-store';

const MONGO_BACKUP_REGEX = /^backup-\d{8}-\d{6}(?:-\d+)?\.json$/;
const MAX_BACKUPS_TO_KEEP = 30;
const AUTO_BACKUP_INTERVAL_MS = 12 * 60 * 60 * 1000;

type AnyDoc = Record<string, unknown> & { id: string };

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nowIso(): string {
  return new Date().toISOString();
}

function stripMongoId<T extends Record<string, unknown>>(doc: T | null): T | null {
  if (!doc) return null;
  const { _id: _ignored, ...rest } = doc;
  return rest as T;
}

function stripMany<T extends Record<string, unknown>>(docs: T[]): T[] {
  return docs.map((d) => stripMongoId(d)!);
}

function formatBackupTimestamp(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

export class MongoDataStore implements IDataStore {
  readonly engine = 'mongodb' as const;

  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connectedUri: string | null = null;
  private connectedDbName: string | null = null;
  private mutexChain: Promise<void> = Promise.resolve();

  private async runLocked<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.mutexChain;
    this.mutexChain = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async ensureDb(): Promise<Db> {
    const uri = getMongoUri();
    const dbName = getMongoDbName();
    if (this.db && this.connectedUri === uri && this.connectedDbName === dbName) {
      return this.db;
    }
    if (this.client) {
      await this.close();
    }

    let safeTarget = 'mongodb';
    try {
      const parsed = new URL(uri);
      safeTarget = `${parsed.protocol}//${parsed.host}`;
    } catch {
      // keep generic label
    }

    let lastErr: unknown;
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const startedAt = Date.now();
      console.log(
        `[Billing ERP] Connecting to MongoDB (${safeTarget} / db: "${dbName}") [attempt ${attempt}/${maxAttempts}]...`
      );
      const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 20000,
        connectTimeoutMS: 15000,
        socketTimeoutMS: 30000,
        family: 4,
      });
      try {
        await client.connect();
        const db = client.db(dbName);
        await db.command({ ping: 1 });
        await this.ensureIndexes(db);
        this.client = client;
        this.db = db;
        this.connectedUri = uri;
        this.connectedDbName = dbName;
        console.log(
          `[Billing ERP] MongoDB CONNECTED in ${Date.now() - startedAt}ms (${safeTarget} / db: "${dbName}").`
        );
        return db;
      } catch (err) {
        lastErr = err;
        await client.close().catch(() => {});
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < maxAttempts) {
          console.warn(
            `[Billing ERP] MongoDB connect attempt ${attempt}/${maxAttempts} failed (${msg}). Retrying...`
          );
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
    }

    const message = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(
      `MongoDB connection failed (${dbName}). Ensure MongoDB is running or set MONGODB_ENABLED=false in .env to use SQLite. Details: ${message}`
    );
  }

  private cols(db: Db) {
    return {
      settings: db.collection<AnyDoc>('shop_settings'),
      users: db.collection<AnyDoc>('users'),
      parties: db.collection<AnyDoc>('parties'),
      items: db.collection<AnyDoc>('items'),
      series: db.collection<AnyDoc>('bill_series'),
      invoices: db.collection<AnyDoc>('invoices'),
      invoiceItems: db.collection<AnyDoc>('invoice_items'),
      challans: db.collection<AnyDoc>('challans'),
      challanItems: db.collection<AnyDoc>('challan_items'),
      stockLedger: db.collection<AnyDoc>('stock_ledger'),
      partyLedger: db.collection<AnyDoc>('party_ledger'),
      payments: db.collection<AnyDoc>('payments'),
      auditLogs: db.collection<AnyDoc>('audit_logs'),
      idempotency: db.collection<Record<string, unknown>>('idempotency_keys'),
    };
  }

  private async ensureIndexes(db: Db): Promise<void> {
    const c = this.cols(db);
    // Use one batched createIndexes call per collection (faster & gentler on Atlas M0 than 30 parallel calls)
    const tasks: Array<Promise<unknown>> = [
      c.settings.createIndexes([{ key: { id: 1 }, unique: true }]),
      c.users.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { username: 1 }, unique: true },
      ]),
      c.parties.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { name: 1 } },
        { key: { deletedAt: 1 } },
      ]),
      c.items.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { name: 1 } },
        { key: { deletedAt: 1 } },
      ]),
      c.series.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { docType: 1, financialYear: 1, prefix: 1 }, unique: true },
      ]),
      c.invoices.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { billNo: 1, financialYear: 1 }, unique: true },
        { key: { billDate: -1 } },
        { key: { partyId: 1 } },
      ]),
      c.invoiceItems.createIndexes([{ key: { invoiceId: 1, lineOrder: 1 } }]),
      c.challans.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { billNo: 1, financialYear: 1 }, unique: true },
        { key: { billDate: -1 } },
        { key: { partyId: 1 } },
        { key: { status: 1 } },
      ]),
      c.challanItems.createIndexes([{ key: { challanId: 1, lineOrder: 1 } }]),
      c.stockLedger.createIndexes([{ key: { itemId: 1, createdAt: -1 } }]),
      c.partyLedger.createIndexes([{ key: { partyId: 1, txDate: 1, createdAt: 1 } }]),
      c.payments.createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { voucherNo: 1 }, unique: true },
        { key: { partyId: 1, paymentDate: -1 } },
      ]),
      c.auditLogs.createIndexes([{ key: { entityType: 1, entityId: 1, createdAt: -1 } }]),
      c.idempotency.createIndexes([
        { key: { key: 1, userId: 1, method: 1, path: 1 }, unique: true },
        { key: { createdAtDate: 1 }, expireAfterSeconds: 24 * 60 * 60 },
      ]),
    ];

    for (let i = 0; i < tasks.length; i += 5) {
      await Promise.all(tasks.slice(i, i + 5));
    }
  }

  async init(): Promise<void> {
    await this.ensureDb();
  }

  async close(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.close();
    } finally {
      this.client = null;
      this.db = null;
      this.connectedUri = null;
      this.connectedDbName = null;
    }
  }

  async healthCheck() {
    try {
      const db = await this.ensureDb();
      await db.command({ ping: 1 });
      return {
        ok: true,
        database: 'mongodb' as const,
        dbLabel: 'MongoDB',
        details: `Connected (${this.connectedDbName})`,
      };
    } catch (err) {
      return {
        ok: false,
        database: 'mongodb' as const,
        dbLabel: 'MongoDB',
        details: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async runStartupChecks(): Promise<void> {
    await this.ensureDb();
    const existing = (await this.listBackups()).backups;
    const latest = existing[0];
    const needsBackup =
      !latest || Date.now() - Date.parse(latest.createdAt) > AUTO_BACKUP_INTERVAL_MS;
    if (needsBackup) {
      try {
        await this.runBackup('startup');
      } catch (err) {
        console.error('[Backup][MongoDB] Startup backup failed:', err);
      }
    }
  }

  async runShutdownBackup(): Promise<void> {
    if (!this.db) return;
    await this.runBackup('shutdown');
  }

  // ---------- Helpers ----------
  private async getSettingsInternal(db: Db): Promise<ShopSettingsDTO> {
    const c = this.cols(db);
    let doc = await c.settings.findOne({ id: 'default' });
    if (!doc) {
      const fresh: AnyDoc = {
        id: 'default',
        shopName: 'SHRI BALAJI',
        addressLine1: 'Sahabganj, Main Market',
        addressLine2: 'Near Ghantaghar',
        city: 'GORAKHPUR',
        stateName: 'UTTAR PRADESH',
        stateCode: '09',
        gstin: '09ABCPB1234L1Z5',
        dlNo: 'UP-GKP-20B/21B-2411',
        phone: '9839000000',
        jurisdiction: 'GORAKHPUR',
        challanPrefix: 'A',
        invoicePrefix: 'INV',
        defaultIsGst: false,
        backupCopyDir: '',
        updatedAt: nowIso(),
      };
      await c.settings.updateOne({ id: 'default' }, { $setOnInsert: fresh }, { upsert: true });
      doc = await c.settings.findOne({ id: 'default' });
    }
    return {
      id: String(doc!.id),
      shopName: String(doc!.shopName),
      addressLine1: String(doc!.addressLine1 ?? ''),
      addressLine2: String(doc!.addressLine2 ?? ''),
      city: String(doc!.city ?? ''),
      stateName: String(doc!.stateName ?? ''),
      stateCode: String(doc!.stateCode ?? '09'),
      gstin: String(doc!.gstin ?? ''),
      dlNo: String(doc!.dlNo ?? ''),
      phone: String(doc!.phone ?? ''),
      jurisdiction: String(doc!.jurisdiction ?? 'GORAKHPUR'),
      challanPrefix: String(doc!.challanPrefix ?? 'A'),
      invoicePrefix: String(doc!.invoicePrefix ?? 'INV'),
      defaultIsGst: Boolean(doc!.defaultIsGst),
      backupCopyDir: String(doc!.backupCopyDir ?? ''),
    };
  }

  private async recordAuditInternal(db: Db, entry: AuditInput): Promise<void> {
    await this.cols(db).auditLogs.insertOne({
      id: newId(),
      userId: entry.userId ?? null,
      username: entry.username,
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      beforeJson: entry.before !== undefined ? JSON.stringify(entry.before) : null,
      afterJson: entry.after !== undefined ? JSON.stringify(entry.after) : null,
      createdAt: nowIso(),
    });
  }

  private async allocateBillNumber(
    db: Db,
    docType: DocType,
    financialYear: string,
    prefix: string
  ): Promise<{ seq: number; billNo: string }> {
    const col = this.cols(db).series;
    const existing = await col.findOne({ docType, financialYear, prefix });
    let seq: number;
    if (!existing) {
      seq = 1;
      await col.insertOne({
        id: newId(),
        docType,
        financialYear,
        prefix,
        nextSeq: 2,
        updatedAt: nowIso(),
      });
    } else {
      seq = Number(existing.nextSeq);
      await col.updateOne(
        { id: existing.id },
        { $set: { nextSeq: seq + 1, updatedAt: nowIso() } }
      );
    }
    return { seq, billNo: formatBillNumber(prefix, seq, 6) };
  }

  private async adjustItemStockInternal(
    db: Db,
    params: {
      itemId: string;
      qtyDeltaMilli: number;
      txType: StockTxType;
      refType?: string;
      refId?: string;
      refNo?: string;
      remarks?: string;
      createdById?: string;
    }
  ): Promise<number> {
    const c = this.cols(db);
    const item = await c.items.findOne({ id: params.itemId });
    if (!item) throw Object.assign(new Error('Item not found'), { status: 404 });
    const delta = Math.round(params.qtyDeltaMilli);
    const nextStock = Number(item.stockMilli) + delta;
    await c.items.updateOne(
      { id: params.itemId },
      { $set: { stockMilli: nextStock, updatedAt: nowIso() } }
    );
    await c.stockLedger.insertOne({
      id: newId(),
      itemId: params.itemId,
      txType: params.txType,
      qtyDeltaMilli: delta,
      balanceAfterMilli: nextStock,
      refType: params.refType ?? null,
      refId: params.refId ?? null,
      refNo: params.refNo ?? null,
      remarks: params.remarks ?? '',
      createdById: params.createdById ?? null,
      createdAt: nowIso(),
    });
    return nextStock;
  }

  private async appendPartyLedgerInternal(
    db: Db,
    params: {
      partyId: string;
      txDate: Date | string;
      txType: LedgerTxType;
      debitPaise?: number;
      creditPaise?: number;
      refType?: string;
      refId?: string;
      refNo?: string;
      remarks?: string;
      createdById?: string;
    }
  ): Promise<void> {
    const dateStr = params.txDate instanceof Date ? params.txDate.toISOString() : params.txDate;
    await this.cols(db).partyLedger.insertOne({
      id: newId(),
      partyId: params.partyId,
      txDate: dateStr,
      txType: params.txType,
      debitPaise: Math.round(params.debitPaise ?? 0),
      creditPaise: Math.round(params.creditPaise ?? 0),
      refType: params.refType ?? null,
      refId: params.refId ?? null,
      refNo: params.refNo ?? null,
      remarks: params.remarks ?? '',
      createdById: params.createdById ?? null,
      createdAt: nowIso(),
    });
  }

  private async getPartyLedgerSumMap(db: Db): Promise<Map<string, number>> {
    const agg = await this.cols(db)
      .partyLedger.aggregate<{ _id: string; net: number }>([
        {
          $group: {
            _id: '$partyId',
            net: { $sum: { $subtract: ['$debitPaise', '$creditPaise'] } },
          },
        },
      ])
      .toArray();
    return new Map(agg.map((a) => [String(a._id), Number(a.net ?? 0)]));
  }

  private async runIdempotent<T>(
    db: Db,
    params: {
      key: string | null;
      userId: string;
      method: string;
      path: string;
      statusCode: number;
    },
    fn: () => Promise<T>
  ): Promise<T> {
    const col = this.cols(db).idempotency;
    if (params.key) {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      await col.deleteMany({ createdAt: { $lt: cutoff } });
      const existing = await col.findOne({
        key: params.key,
        userId: params.userId,
        method: params.method,
        path: params.path,
      });
      if (existing && typeof existing.responseJson === 'string') {
        return JSON.parse(existing.responseJson) as T;
      }
    }

    const result = await fn();

    if (params.key) {
      await col.updateOne(
        {
          key: params.key,
          userId: params.userId,
          method: params.method,
          path: params.path,
        },
        {
          $setOnInsert: {
            key: params.key,
            userId: params.userId,
            method: params.method,
            path: params.path,
            statusCode: params.statusCode,
            responseJson: JSON.stringify(result),
            createdAt: nowIso(),
            createdAtDate: new Date(),
          },
        },
        { upsert: true }
      );
    }

    return result;
  }

  // ---------- Seed ----------
  async ensureSeeded(): Promise<void> {
    const db = await this.ensureDb();
    await this.runLocked(async () => {
      const c = this.cols(db);
      const count = await c.users.countDocuments({});
      if (count > 0) return;

      const ownerHash = await bcrypt.hash('owner123', 10);
      const operHash = await bcrypt.hash('oper123', 10);
      const ts = nowIso();

      await this.getSettingsInternal(db);

      const ownerId = newId();
      const operId = newId();
      await c.users.insertMany([
        {
          id: ownerId,
          username: 'owner',
          name: 'Rajesh Agrawal (Owner)',
          passwordHash: ownerHash,
          role: 'OWNER',
          isActive: true,
          mustChangePassword: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        },
        {
          id: operId,
          username: 'operator',
          name: 'Amit Verma (Operator)',
          passwordHash: operHash,
          role: 'OPERATOR',
          isActive: true,
          mustChangePassword: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        },
      ]);

      const kashyapId = newId();
      await c.parties.insertMany([
        {
          id: kashyapId,
          name: 'KASHYAP TRADERS',
          gstin: null,
          dlNo: null,
          stateCode: '09',
          address: 'Golghar, Gorakhpur (U.P.)',
          phone: '9415001122',
          creditLimitPaise: rupeesToPaise('100000'),
          openingBalancePaise: 0,
          isActive: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        },
        {
          id: newId(),
          name: 'GUPTA PHARMA & SURGICALS',
          gstin: '09AABCG1234F1Z5',
          dlNo: 'UP-LKO-20B-8812',
          stateCode: '09',
          address: 'Aminabad, Lucknow (U.P.)',
          phone: '9839112233',
          creditLimitPaise: rupeesToPaise('250000'),
          openingBalancePaise: rupeesToPaise('15000'),
          isActive: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        },
        {
          id: newId(),
          name: 'DELHI MEDITECH DISTRIBUTORS',
          gstin: '07AAACD9876K1Z2',
          dlNo: 'DL-ND-21B-4409',
          stateCode: '07',
          address: 'Bhagirath Place, Chandni Chowk, New Delhi',
          phone: '9811223344',
          creditLimitPaise: rupeesToPaise('500000'),
          openingBalancePaise: 0,
          isActive: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        },
      ]);

      const flSharpId = newId();
      const seedItems = [
        [flSharpId, 'FL SHARP (10*70) 2411', '3004', 'PCS', '2', rupeesToPaise('2.60'), 0, 0, 1200, 10000000, 1000000],
        [newId(), 'SURGICAL GLOVES 7.5', '4015', 'BOX', '50', rupeesToPaise('145.00'), rupeesToPaise('180.00'), rupeesToPaise('145.00'), 1200, 500000, 50000],
        [newId(), 'DISPOSABLE SYRINGE 5ML', '9018', 'BOX', '100', rupeesToPaise('210.00'), rupeesToPaise('280.00'), rupeesToPaise('210.00'), 1200, 300000, 40000],
        [newId(), 'COTTON ROLL 500GM', '3005', 'PCS', '1', rupeesToPaise('165.00'), rupeesToPaise('210.00'), rupeesToPaise('165.00'), 500, 250000, 30000],
        [newId(), 'PARACETAMOL 650MG TAB', '3004', 'BOX', '10*15', rupeesToPaise('18.50'), rupeesToPaise('30.00'), rupeesToPaise('18.50'), 1200, 1200000, 150000],
      ] as const;

      for (const [id, name, hsnCode, unit, packSize, defaultRatePaise, mrpPaise, invRatePaise, gstPctBps, stockMilli, minStockMilli] of seedItems) {
        await c.items.insertOne({
          id,
          name,
          hsnCode,
          unit,
          packSize,
          defaultRatePaise,
          mrpPaise,
          invRatePaise,
          gstPctBps,
          stockMilli,
          minStockMilli,
          isActive: true,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        });
        await c.stockLedger.insertOne({
          id: newId(),
          itemId: id,
          txType: 'OPENING',
          qtyDeltaMilli: stockMilli,
          balanceAfterMilli: stockMilli,
          refType: null,
          refId: null,
          refNo: null,
          remarks: 'Opening stock',
          createdById: ownerId,
          createdAt: ts,
        });
      }

      const billDate = new Date();
      const billDateIso = billDate.toISOString();
      const fy = getFinancialYear(billDate);
      const calc = calculateBill({
        sellerStateCode: '09',
        partyStateCode: '09',
        isGst: false,
        items: [
          {
            itemId: flSharpId,
            particulars: 'FL SHARP (10*70) 2411',
            pack: '2',
            hsnCode: '3004',
            qty: 4822,
            ratePaise: 260,
            discPctBps: 0,
            gstPctBps: 0,
            mrpPaise: 0,
            invRatePaise: 0,
          },
        ],
      });

      const challanId = newId();
      await c.challans.insertOne({
        id: challanId,
        billNo: 'A000696',
        seriesSeq: 696,
        financialYear: fy,
        billDate: billDateIso,
        billTime: '14:30',
        partyId: kashyapId,
        partyNameSnapshot: 'KASHYAP TRADERS',
        partyGstinSnapshot: null,
        partyDlNoSnapshot: null,
        partyStateCodeSnapshot: '09',
        partyAddressSnapshot: 'Golghar, Gorakhpur (U.P.)',
        isGst: false,
        gstType: calc.gstType,
        subTotalPaise: calc.subTotalPaise,
        lineDiscountTotalPaise: 0,
        extraDiscountPaise: 0,
        extraDiscountPctBps: 0,
        totalDiscountPaise: 0,
        taxableTotalPaise: calc.taxableTotalPaise,
        cgstTotalPaise: 0,
        sgstTotalPaise: 0,
        igstTotalPaise: 0,
        crDrNotePaise: 0,
        roundOffPaise: calc.roundOffPaise,
        netTotalPaise: calc.netTotalPaise,
        amountInWords: calc.amountInWords,
        notes: 'Sample reference challan',
        status: 'CONFIRMED',
        invoiceId: null,
        createdById: ownerId,
        cancelledById: null,
        cancelledAt: null,
        cancelReason: null,
        deletedAt: null,
        createdAt: ts,
        updatedAt: ts,
      });

      const line = calc.lines[0];
      await c.challanItems.insertOne({
        id: newId(),
        challanId,
        lineOrder: 1,
        itemId: flSharpId,
        particulars: line.particulars,
        pack: line.pack,
        hsnCode: line.hsnCode,
        qtyMilli: line.qtyMilli,
        ratePaise: line.ratePaise,
        grossAmountPaise: line.grossAmountPaise,
        discPctBps: 0,
        discAmountPaise: 0,
        taxableAmountPaise: line.taxableAmountPaise,
        gstPctBps: 0,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        lineTotalPaise: line.lineTotalPaise,
        mrpPaise: 0,
        invRatePaise: 0,
      });

      await this.adjustItemStockInternal(db, {
        itemId: flSharpId,
        qtyDeltaMilli: -4822000,
        txType: 'OUT',
        refType: 'CHALLAN',
        refId: challanId,
        refNo: 'A000696',
        remarks: 'Sample Challan A000696 to KASHYAP TRADERS',
        createdById: ownerId,
      });

      await this.appendPartyLedgerInternal(db, {
        partyId: kashyapId,
        txDate: billDateIso,
        txType: 'CHALLAN',
        debitPaise: calc.netTotalPaise,
        refType: 'CHALLAN',
        refId: challanId,
        refNo: 'A000696',
        remarks: 'Challan A000696',
        createdById: ownerId,
      });

      await c.series.insertMany([
        { id: newId(), docType: 'CHALLAN', financialYear: fy, prefix: 'A', nextSeq: 697, updatedAt: ts },
        { id: newId(), docType: 'INVOICE', financialYear: fy, prefix: 'INV', nextSeq: 1, updatedAt: ts },
      ]);

      console.log('[Shri Balaji] Initialized MongoDB with sample Challan A000696.');
    });
  }

  // ---------- Auth & Users ----------
  async countUsers(): Promise<number> {
    const db = await this.ensureDb();
    return this.cols(db).users.countDocuments({});
  }

  async completeInitialSetup(input: InitialSetupPayload) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const count = await c.users.countDocuments({});
      if (count > 0) {
        throw Object.assign(new Error('Setup has already been completed'), { status: 409 });
      }

      const ts = nowIso();
      const s = input.shop;
      await c.settings.updateOne(
        { id: 'default' },
        {
          $set: {
            id: 'default',
            shopName: s.shopName.trim(),
            addressLine1: s.addressLine1.trim(),
            addressLine2: s.addressLine2.trim(),
            city: s.city.trim(),
            stateName: s.stateName.trim(),
            stateCode: s.stateCode.trim().padStart(2, '0'),
            gstin: s.gstin.trim(),
            dlNo: s.dlNo.trim(),
            phone: s.phone.trim(),
            jurisdiction: s.jurisdiction.trim(),
            challanPrefix: s.challanPrefix.trim(),
            invoicePrefix: s.invoicePrefix.trim(),
            defaultIsGst: Boolean(s.defaultIsGst),
            backupCopyDir: (s.backupCopyDir ?? '').trim(),
            updatedAt: ts,
          },
        },
        { upsert: true }
      );

      const ownerId = newId();
      const username = input.owner.username.trim().toLowerCase();
      const userDoc: AnyDoc = {
        id: ownerId,
        username,
        name: input.owner.name.trim(),
        passwordHash: input.owner.passwordHash,
        role: 'OWNER',
        isActive: true,
        mustChangePassword: false,
        deletedAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      await c.users.insertOne(userDoc);

      const fy = getFinancialYear(new Date());
      await c.series.updateOne(
        { docType: 'CHALLAN', financialYear: fy, prefix: s.challanPrefix.trim() },
        { $setOnInsert: { id: newId(), docType: 'CHALLAN', financialYear: fy, prefix: s.challanPrefix.trim(), nextSeq: 1, updatedAt: ts } },
        { upsert: true }
      );
      await c.series.updateOne(
        { docType: 'INVOICE', financialYear: fy, prefix: s.invoicePrefix.trim() },
        { $setOnInsert: { id: newId(), docType: 'INVOICE', financialYear: fy, prefix: s.invoicePrefix.trim(), nextSeq: 1, updatedAt: ts } },
        { upsert: true }
      );

      const user = this.toUserDto(userDoc);
      const settings = await this.getSettingsInternal(db);

      await this.recordAuditInternal(db, {
        userId: ownerId,
        username,
        entityType: 'SETUP',
        entityId: 'default',
        action: 'CREATE',
        after: { shopName: settings.shopName, ownerUsername: username },
      });

      return { user, settings };
    });
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const db = await this.ensureDb();
    const row = await this.cols(db).users.findOne({ username: username.trim().toLowerCase() });
    if (!row) return null;
    return this.toUserRecord(row);
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const db = await this.ensureDb();
    const row = await this.cols(db).users.findOne({ id });
    if (!row) return null;
    return this.toUserRecord(row);
  }

  private toUserRecord(row: AnyDoc): UserRecord {
    return {
      id: String(row.id),
      username: String(row.username),
      name: String(row.name),
      passwordHash: String(row.passwordHash),
      role: String(row.role) as UserRecord['role'],
      isActive: Boolean(row.isActive),
      mustChangePassword: Boolean(row.mustChangePassword),
      deletedAt: row.deletedAt ? String(row.deletedAt) : null,
      createdAt: String(row.createdAt ?? ''),
      updatedAt: String(row.updatedAt ?? ''),
    };
  }

  private toUserDto(row: AnyDoc): UserDTO {
    return {
      id: String(row.id),
      username: String(row.username),
      name: String(row.name),
      role: String(row.role) as UserDTO['role'],
      isActive: Boolean(row.isActive),
      mustChangePassword: Boolean(row.mustChangePassword),
      createdAt: String(row.createdAt ?? ''),
    };
  }

  async listUsers(): Promise<UserDTO[]> {
    const db = await this.ensureDb();
    const rows = await this.cols(db)
      .users.find({ deletedAt: null })
      .sort({ createdAt: 1 })
      .toArray();
    return rows.map((r) => this.toUserDto(r));
  }

  async createUser(
    input: {
      username: string;
      name: string;
      passwordHash: string;
      role: UserDTO['role'];
      mustChangePassword: boolean;
    },
    actor: AuthActor
  ): Promise<UserDTO> {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const id = newId();
      const ts = nowIso();
      const doc: AnyDoc = {
        id,
        username: input.username.trim().toLowerCase(),
        name: input.name.trim(),
        passwordHash: input.passwordHash,
        role: input.role,
        isActive: true,
        mustChangePassword: input.mustChangePassword,
        deletedAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      await this.cols(db).users.insertOne(doc);
      const dto = this.toUserDto(doc);
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'USER',
        entityId: id,
        action: 'CREATE',
        after: dto,
      });
      return dto;
    });
  }

  async updateUser(
    id: string,
    patch: {
      name?: string;
      role?: UserDTO['role'];
      isActive?: boolean;
      passwordHash?: string;
      mustChangePassword?: boolean;
    },
    actor: AuthActor
  ): Promise<UserDTO> {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const existing = await c.users.findOne({ id, deletedAt: null });
      if (!existing) throw Object.assign(new Error('User not found'), { status: 404 });

      const nextRole = patch.role !== undefined ? patch.role : (String(existing.role) as UserDTO['role']);
      const nextIsActive = patch.isActive !== undefined ? patch.isActive : Boolean(existing.isActive);

      if (existing.role === 'OWNER' && Boolean(existing.isActive)) {
        if (nextRole !== 'OWNER' || !nextIsActive) {
          const otherOwners = await c.users.countDocuments({
            role: 'OWNER',
            isActive: true,
            deletedAt: null,
            id: { $ne: id },
          });
          if (otherOwners === 0) {
            throw Object.assign(
              new Error('Cannot deactivate or demote the last active owner'),
              { status: 400 }
            );
          }
        }
      }

      const updateFields: Record<string, unknown> = {
        name: patch.name !== undefined ? patch.name.trim() : String(existing.name),
        role: nextRole,
        isActive: nextIsActive,
        passwordHash: patch.passwordHash ?? String(existing.passwordHash),
        mustChangePassword:
          patch.mustChangePassword !== undefined
            ? patch.mustChangePassword
            : Boolean(existing.mustChangePassword),
        updatedAt: nowIso(),
      };
      await c.users.updateOne({ id }, { $set: updateFields });
      const updated = (await c.users.findOne({ id }))!;
      const dto = this.toUserDto(updated);
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'USER',
        entityId: id,
        action: 'UPDATE',
        before: {
          name: existing.name,
          role: existing.role,
          isActive: Boolean(existing.isActive),
          mustChangePassword: Boolean(existing.mustChangePassword),
        },
        after: dto,
      });
      return dto;
    });
  }

  async changeOwnPassword(userId: string, newPasswordHash: string, username: string): Promise<UserDTO> {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      await c.users.updateOne(
        { id: userId },
        { $set: { passwordHash: newPasswordHash, mustChangePassword: false, updatedAt: nowIso() } }
      );
      const updated = (await c.users.findOne({ id: userId }))!;
      await this.recordAuditInternal(db, {
        userId,
        username,
        entityType: 'USER',
        entityId: userId,
        action: 'UPDATE',
        after: { passwordChanged: true },
      });
      return this.toUserDto(updated);
    });
  }

  // ---------- Settings & BillSeries ----------
  async getOrCreateSettings() {
    const db = await this.ensureDb();
    return this.getSettingsInternal(db);
  }

  async updateSettings(input: Omit<ShopSettingsDTO, 'id'>, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const before = await this.getSettingsInternal(db);
      await this.cols(db).settings.updateOne(
        { id: 'default' },
        {
          $set: {
            shopName: input.shopName,
            addressLine1: input.addressLine1,
            addressLine2: input.addressLine2,
            city: input.city,
            stateName: input.stateName,
            stateCode: input.stateCode,
            gstin: input.gstin,
            dlNo: input.dlNo,
            phone: input.phone,
            jurisdiction: input.jurisdiction,
            challanPrefix: input.challanPrefix,
            invoicePrefix: input.invoicePrefix,
            defaultIsGst: Boolean(input.defaultIsGst),
            backupCopyDir: (input.backupCopyDir ?? '').trim(),
            updatedAt: nowIso(),
          },
        },
        { upsert: true }
      );
      const after = await this.getSettingsInternal(db);
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'SETTINGS',
        entityId: 'default',
        action: 'UPDATE',
        before,
        after,
      });
      return after;
    });
  }

  async listSeries() {
    const db = await this.ensureDb();
    const rows = await this.cols(db)
      .series.find({})
      .sort({ financialYear: -1, docType: 1 })
      .toArray();
    return stripMany(rows);
  }

  async createSeries(
    input: { docType: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const id = newId();
      const doc: AnyDoc = {
        id,
        docType: input.docType,
        financialYear: input.financialYear,
        prefix: input.prefix,
        nextSeq: input.nextSeq,
        updatedAt: nowIso(),
      };
      await this.cols(db).series.insertOne(doc);
      if (input.financialYear === getFinancialYear(new Date())) {
        const field = input.docType === 'INVOICE' ? 'invoicePrefix' : 'challanPrefix';
        await this.cols(db).settings.updateOne(
          { id: 'default' },
          { $set: { [field]: input.prefix, updatedAt: nowIso() } }
        );
      }
      const clean = stripMongoId(doc)!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'BILL_SERIES',
        entityId: id,
        action: 'CREATE',
        after: clean,
      });
      return clean;
    });
  }

  async updateSeries(
    id: string,
    input: { docType?: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const before = stripMongoId(await c.series.findOne({ id }));
      if (!before) throw Object.assign(new Error('Bill series not found'), { status: 404 });

      const nextDocType = input.docType ?? String(before.docType);
      await c.series.updateOne(
        { id },
        {
          $set: {
            docType: nextDocType,
            financialYear: input.financialYear,
            prefix: input.prefix,
            nextSeq: input.nextSeq,
            updatedAt: nowIso(),
          },
        }
      );
      if (input.financialYear === getFinancialYear(new Date())) {
        const field = nextDocType === 'INVOICE' ? 'invoicePrefix' : 'challanPrefix';
        await c.settings.updateOne(
          { id: 'default' },
          { $set: { [field]: input.prefix, updatedAt: nowIso() } }
        );
      }
      const after = stripMongoId(await c.series.findOne({ id }))!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'BILL_SERIES',
        entityId: id,
        action: 'UPDATE',
        before,
        after,
      });
      return after;
    });
  }

  // ---------- Audit ----------
  async recordAudit(entry: AuditInput): Promise<void> {
    const db = await this.ensureDb();
    await this.recordAuditInternal(db, entry);
  }

  async listAuditLogs(entityType?: string) {
    const db = await this.ensureDb();
    const filter = entityType ? { entityType } : {};
    const rows = await this.cols(db)
      .auditLogs.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    return stripMany(rows);
  }

  // ---------- Parties & Ledger ----------
  async listParties(q?: string) {
    const db = await this.ensureDb();
    const filter: Record<string, unknown> = { deletedAt: null };
    const trimmed = q?.trim() || '';
    if (trimmed) {
      const rx = new RegExp(escapeRegex(trimmed), 'i');
      filter.$or = [{ name: rx }, { phone: rx }, { gstin: rx }];
    }
    const [parties, sumMap] = await Promise.all([
      this.cols(db).parties.find(filter).sort({ name: 1 }).toArray(),
      this.getPartyLedgerSumMap(db),
    ]);
    return stripMany(parties).map((p) => ({
      ...p,
      isActive: Boolean(p.isActive),
      currentBalancePaise: Number(p.openingBalancePaise) + (sumMap.get(String(p.id)) ?? 0),
    }));
  }

  async getPartyDetail(id: string) {
    const db = await this.ensureDb();
    const party = stripMongoId(await this.cols(db).parties.findOne({ id, deletedAt: null }));
    if (!party) return null;
    const sumMap = await this.getPartyLedgerSumMap(db);
    return {
      ...party,
      isActive: Boolean(party.isActive),
      currentBalancePaise: Number(party.openingBalancePaise) + (sumMap.get(id) ?? 0),
    };
  }

  async getPartyLedger(id: string, range: DateRangeFilter) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const party = stripMongoId(await c.parties.findOne({ id, deletedAt: null }));
    if (!party) return null;

    let openingPaise = Number(party.openingBalancePaise);
    if (range.from) {
      const prior = await c.partyLedger
        .aggregate<{ _id: null; net: number }>([
          { $match: { partyId: id, txDate: { $lt: range.from } } },
          { $group: { _id: null, net: { $sum: { $subtract: ['$debitPaise', '$creditPaise'] } } } },
        ])
        .toArray();
      openingPaise += Number(prior[0]?.net ?? 0);
    }

    const filter: Record<string, unknown> = { partyId: id };
    if (range.from || range.to) {
      const txDate: Record<string, string> = {};
      if (range.from) txDate.$gte = range.from;
      if (range.to) txDate.$lte = range.to;
      filter.txDate = txDate;
    }

    const entries = stripMany(
      await c.partyLedger.find(filter).sort({ txDate: 1, createdAt: 1 }).toArray()
    );
    let running = openingPaise;
    const rows = entries.map((e) => {
      running += Number(e.debitPaise) - Number(e.creditPaise);
      return { ...e, runningBalancePaise: running };
    });

    return { party, openingPaise, closingPaise: running, entries: rows };
  }

  async createParty(input: PartyInput, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const id = newId();
      const ts = nowIso();
      const doc: AnyDoc = {
        id,
        name: input.name.trim(),
        gstin: input.gstin?.trim() || null,
        dlNo: input.dlNo?.trim() || null,
        stateCode: input.stateCode.padStart(2, '0'),
        address: input.address.trim(),
        phone: input.phone.trim(),
        creditLimitPaise: input.creditLimitPaise,
        openingBalancePaise: input.openingBalancePaise,
        isActive: true,
        deletedAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      await this.cols(db).parties.insertOne(doc);
      const clean = stripMongoId(doc)!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PARTY',
        entityId: id,
        action: 'CREATE',
        after: clean,
      });
      return clean;
    });
  }

  async updateParty(id: string, input: PartyInput, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const before = stripMongoId(await c.parties.findOne({ id, deletedAt: null }));
      if (!before) throw Object.assign(new Error('Party not found'), { status: 404 });
      await c.parties.updateOne(
        { id },
        {
          $set: {
            name: input.name.trim(),
            gstin: input.gstin?.trim() || null,
            dlNo: input.dlNo?.trim() || null,
            stateCode: input.stateCode.padStart(2, '0'),
            address: input.address.trim(),
            phone: input.phone.trim(),
            creditLimitPaise: input.creditLimitPaise,
            openingBalancePaise: input.openingBalancePaise,
            updatedAt: nowIso(),
          },
        }
      );
      const after = stripMongoId(await c.parties.findOne({ id }))!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PARTY',
        entityId: id,
        action: 'UPDATE',
        before,
        after,
      });
      return after;
    });
  }

  async deleteParty(id: string, actor: AuthActor): Promise<void> {
    const db = await this.ensureDb();
    await this.runLocked(async () => {
      const c = this.cols(db);
      const before = stripMongoId(await c.parties.findOne({ id, deletedAt: null }));
      if (!before) throw Object.assign(new Error('Party not found'), { status: 404 });
      await c.parties.updateOne(
        { id },
        { $set: { deletedAt: nowIso(), isActive: false, updatedAt: nowIso() } }
      );
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PARTY',
        entityId: id,
        action: 'DELETE',
        before,
      });
    });
  }

  // ---------- Items & Stock ----------
  async listItems(q?: string) {
    const db = await this.ensureDb();
    const filter: Record<string, unknown> = { deletedAt: null };
    const trimmed = q?.trim() || '';
    if (trimmed) {
      const rx = new RegExp(escapeRegex(trimmed), 'i');
      filter.$or = [{ name: rx }, { hsnCode: rx }];
    }
    const items = await this.cols(db).items.find(filter).sort({ name: 1 }).toArray();
    return stripMany(items).map((i) => ({ ...i, isActive: Boolean(i.isActive) }));
  }

  async getItemById(id: string) {
    const db = await this.ensureDb();
    const item = stripMongoId(await this.cols(db).items.findOne({ id, deletedAt: null }));
    return item ? { ...item, isActive: Boolean(item.isActive) } : null;
  }

  async getItemStockLedger(itemId: string) {
    const db = await this.ensureDb();
    const rows = await this.cols(db)
      .stockLedger.find({ itemId })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    return stripMany(rows);
  }

  async createItem(input: ItemInput, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const id = newId();
      const ts = nowIso();
      const doc: AnyDoc = {
        id,
        name: input.name.trim(),
        hsnCode: input.hsnCode?.trim() || null,
        unit: input.unit.trim().toUpperCase(),
        packSize: input.packSize.trim(),
        defaultRatePaise: input.defaultRatePaise,
        mrpPaise: input.mrpPaise,
        invRatePaise: input.invRatePaise,
        gstPctBps: input.gstPctBps,
        stockMilli: input.stockMilli,
        minStockMilli: input.minStockMilli,
        isActive: true,
        deletedAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      await c.items.insertOne(doc);
      if (input.stockMilli !== 0) {
        await c.stockLedger.insertOne({
          id: newId(),
          itemId: id,
          txType: 'OPENING',
          qtyDeltaMilli: input.stockMilli,
          balanceAfterMilli: input.stockMilli,
          refType: null,
          refId: null,
          refNo: null,
          remarks: 'Opening stock',
          createdById: actor.id,
          createdAt: ts,
        });
      }
      const clean = stripMongoId(doc)!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'ITEM',
        entityId: id,
        action: 'CREATE',
        after: clean,
      });
      return clean;
    });
  }

  async updateItem(id: string, input: Omit<ItemInput, 'stockMilli'>, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const before = stripMongoId(await c.items.findOne({ id, deletedAt: null }));
      if (!before) throw Object.assign(new Error('Item not found'), { status: 404 });
      await c.items.updateOne(
        { id },
        {
          $set: {
            name: input.name.trim(),
            hsnCode: input.hsnCode?.trim() || null,
            unit: input.unit.trim().toUpperCase(),
            packSize: input.packSize.trim(),
            defaultRatePaise: input.defaultRatePaise,
            mrpPaise: input.mrpPaise,
            invRatePaise: input.invRatePaise,
            gstPctBps: input.gstPctBps,
            minStockMilli: input.minStockMilli,
            updatedAt: nowIso(),
          },
        }
      );
      const after = stripMongoId(await c.items.findOne({ id }))!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'ITEM',
        entityId: id,
        action: 'UPDATE',
        before,
        after,
      });
      return after;
    });
  }

  async deleteItem(id: string, actor: AuthActor): Promise<void> {
    const db = await this.ensureDb();
    await this.runLocked(async () => {
      const c = this.cols(db);
      const before = stripMongoId(await c.items.findOne({ id, deletedAt: null }));
      if (!before) throw Object.assign(new Error('Item not found'), { status: 404 });
      await c.items.updateOne(
        { id },
        { $set: { deletedAt: nowIso(), isActive: false, updatedAt: nowIso() } }
      );
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'ITEM',
        entityId: id,
        action: 'DELETE',
        before,
      });
    });
  }

  async listStockLedger(itemId?: string) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const filter = itemId ? { itemId } : {};
    const rows = stripMany(
      await c.stockLedger.find(filter).sort({ createdAt: -1 }).limit(300).toArray()
    );
    const ids = Array.from(new Set(rows.map((r) => String(r.itemId))));
    const items = ids.length
      ? await c.items.find({ id: { $in: ids } }).toArray()
      : [];
    const itemMap = new Map(items.map((it) => [String(it.id), it]));

    return rows.map((r) => {
      const it = itemMap.get(String(r.itemId));
      return {
        ...r,
        itemName: it?.name ?? '',
        itemUnit: it?.unit ?? '',
        itemPackSize: it?.packSize ?? '',
        item: {
          id: r.itemId,
          name: it?.name ?? '',
          unit: it?.unit ?? '',
          packSize: it?.packSize ?? '',
        },
      };
    });
  }

  async adjustStock(
    input: { itemId: string; txType: StockTxType; qtyDeltaMilli: number; remarks: string },
    actor: AuthActor
  ) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const nextStock = await this.adjustItemStockInternal(db, {
        itemId: input.itemId,
        qtyDeltaMilli: input.qtyDeltaMilli,
        txType: input.txType,
        refType: 'MANUAL',
        remarks: input.remarks,
        createdById: actor.id,
      });
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'ITEM_STOCK',
        entityId: input.itemId,
        action: 'UPDATE',
        after: { txType: input.txType, qtyDeltaMilli: input.qtyDeltaMilli, balanceAfterMilli: nextStock },
      });
      return { itemId: input.itemId, stockMilli: nextStock };
    });
  }

  // ---------- Challans ----------
  async listChallans(filters: {
    q?: string;
    partyId?: string;
    status?: string;
    excludeCancelled?: boolean;
    from?: string;
    to?: string;
  }) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const filter: Record<string, unknown> = { deletedAt: null };
    if (filters.partyId) filter.partyId = filters.partyId;
    if (filters.status) filter.status = filters.status;
    else if (filters.excludeCancelled) filter.status = { $ne: 'CANCELLED' };
    if (filters.from || filters.to) {
      const bd: Record<string, string> = {};
      if (filters.from) bd.$gte = filters.from;
      if (filters.to) bd.$lte = filters.to;
      filter.billDate = bd;
    }
    if (filters.q) {
      const rx = new RegExp(escapeRegex(filters.q), 'i');
      filter.$or = [{ billNo: rx }, { partyNameSnapshot: rx }];
    }

    const challans = stripMany(
      await c.challans.find(filter).sort({ billDate: -1, createdAt: -1 }).limit(200).toArray()
    );
    const chIds = challans.map((ch) => String(ch.id));
    const invIds = Array.from(
      new Set(challans.map((ch) => (ch.invoiceId ? String(ch.invoiceId) : '')).filter(Boolean))
    );

    const [items, invoices] = await Promise.all([
      chIds.length
        ? c.challanItems.find({ challanId: { $in: chIds } }, { projection: { id: 1, challanId: 1, lineOrder: 1 } }).sort({ lineOrder: 1 }).toArray()
        : Promise.resolve([]),
      invIds.length
        ? c.invoices.find({ id: { $in: invIds } }, { projection: { id: 1, billNo: 1 } }).toArray()
        : Promise.resolve([]),
    ]);

    const itemByCh = new Map<string, Array<{ id: string }>>();
    for (const it of items) {
      const k = String(it.challanId);
      const list = itemByCh.get(k) ?? [];
      list.push({ id: String(it.id) });
      itemByCh.set(k, list);
    }
    const invMap = new Map(invoices.map((i) => [String(i.id), String(i.billNo)]));

    return challans.map((ch) => ({
      ...ch,
      isGst: Boolean(ch.isGst),
      invoiceBillNo: ch.invoiceId ? invMap.get(String(ch.invoiceId)) ?? null : null,
      invoice: ch.invoiceId ? { id: ch.invoiceId, billNo: invMap.get(String(ch.invoiceId)) ?? null } : null,
      items: itemByCh.get(String(ch.id)) ?? [],
    }));
  }

  async getChallanDetail(id: string) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const challan = stripMongoId(await c.challans.findOne({ id, deletedAt: null }));
    if (!challan) return null;
    const [items, party, invoice] = await Promise.all([
      c.challanItems.find({ challanId: id }).sort({ lineOrder: 1 }).toArray(),
      c.parties.findOne({ id: String(challan.partyId) }),
      challan.invoiceId
        ? c.invoices.findOne({ id: String(challan.invoiceId) }, { projection: { _id: 0, id: 1, billNo: 1 } })
        : Promise.resolve(null),
    ]);
    return {
      ...challan,
      isGst: Boolean(challan.isGst),
      items: stripMany(items),
      party: stripMongoId(party),
      invoice,
    };
  }

  private calculateOrThrow(params: Parameters<typeof calculateBill>[0]): BillCalculationResult {
    try {
      return calculateBill(params);
    } catch (err) {
      throw Object.assign(
        new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
        { status: 400 }
      );
    }
  }

  private buildBillLines(parentKey: 'challanId' | 'invoiceId', parentId: string, calc: BillCalculationResult) {
    return calc.lines.map((line, idx) => ({
      id: newId(),
      [parentKey]: parentId,
      lineOrder: idx + 1,
      itemId: line.itemId || null,
      particulars: line.particulars,
      pack: line.pack,
      hsnCode: line.hsnCode,
      qtyMilli: line.qtyMilli,
      ratePaise: line.ratePaise,
      grossAmountPaise: line.grossAmountPaise,
      discPctBps: line.discPctBps,
      discAmountPaise: line.discAmountPaise,
      taxableAmountPaise: line.taxableAmountPaise,
      gstPctBps: line.gstPctBps,
      cgstPaise: line.cgstPaise,
      sgstPaise: line.sgstPaise,
      igstPaise: line.igstPaise,
      lineTotalPaise: line.lineTotalPaise,
      mrpPaise: line.mrpPaise,
      invRatePaise: line.invRatePaise,
    }));
  }

  async createChallan(input: CreateChallanPayload, actor: AuthActor, idempotencyKey: string | null) {
    if (Number.isNaN(input.billDate.getTime())) {
      throw Object.assign(new Error('Invalid billDate'), { status: 400 });
    }
    const db = await this.ensureDb();
    return this.runLocked(() =>
      this.runIdempotent(
        db,
        { key: idempotencyKey, userId: actor.id, method: 'POST', path: '/api/challans', statusCode: 201 },
        async () => {
          const c = this.cols(db);
          const settings = await this.getSettingsInternal(db);
          const party = stripMongoId(await c.parties.findOne({ id: input.partyId, deletedAt: null }));
          if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });

          const calc = this.calculateOrThrow({
            items: input.items,
            sellerStateCode: settings.stateCode,
            partyStateCode: String(party.stateCode),
            isGst: input.isGst,
            extraDiscountPaise: input.extraDiscountPaise,
            extraDiscountPctBps: input.extraDiscountPctBps,
            crDrNotePaise: input.crDrNotePaise,
          });

          const fy = getFinancialYear(input.billDate);
          const { seq, billNo } = await this.allocateBillNumber(db, 'CHALLAN', fy, settings.challanPrefix);
          const challanId = newId();
          const billDateIso = input.billDate.toISOString();
          const ts = nowIso();

          const doc: AnyDoc = {
            id: challanId,
            billNo,
            seriesSeq: seq,
            financialYear: fy,
            billDate: billDateIso,
            billTime: input.billTime,
            partyId: String(party.id),
            partyNameSnapshot: String(party.name),
            partyGstinSnapshot: party.gstin ? String(party.gstin) : null,
            partyDlNoSnapshot: party.dlNo ? String(party.dlNo) : null,
            partyStateCodeSnapshot: String(party.stateCode),
            partyAddressSnapshot: String(party.address ?? ''),
            isGst: Boolean(input.isGst),
            gstType: calc.gstType,
            subTotalPaise: calc.subTotalPaise,
            lineDiscountTotalPaise: calc.lineDiscountTotalPaise,
            extraDiscountPaise: calc.extraDiscountPaise,
            extraDiscountPctBps: calc.extraDiscountPctBps,
            totalDiscountPaise: calc.totalDiscountPaise,
            taxableTotalPaise: calc.taxableTotalPaise,
            cgstTotalPaise: calc.cgstTotalPaise,
            sgstTotalPaise: calc.sgstTotalPaise,
            igstTotalPaise: calc.igstTotalPaise,
            crDrNotePaise: calc.crDrNotePaise,
            roundOffPaise: calc.roundOffPaise,
            netTotalPaise: calc.netTotalPaise,
            amountInWords: calc.amountInWords,
            notes: input.notes ?? '',
            status: 'CONFIRMED',
            invoiceId: null,
            createdById: actor.id,
            cancelledById: null,
            cancelledAt: null,
            cancelReason: null,
            deletedAt: null,
            createdAt: ts,
            updatedAt: ts,
          };

          await c.challans.insertOne(doc);
          const lineDocs = this.buildBillLines('challanId', challanId, calc);
          if (lineDocs.length) await c.challanItems.insertMany(lineDocs);

          for (const line of calc.lines) {
            if (line.itemId && line.qtyMilli > 0) {
              await this.adjustItemStockInternal(db, {
                itemId: line.itemId,
                qtyDeltaMilli: -line.qtyMilli,
                txType: 'OUT',
                refType: 'CHALLAN',
                refId: challanId,
                refNo: billNo,
                remarks: `Challan ${billNo} to ${String(party.name)}`,
                createdById: actor.id,
              });
            }
          }

          await this.appendPartyLedgerInternal(db, {
            partyId: String(party.id),
            txDate: billDateIso,
            txType: 'CHALLAN',
            debitPaise: calc.netTotalPaise,
            refType: 'CHALLAN',
            refId: challanId,
            refNo: billNo,
            remarks: `Challan ${billNo}`,
            createdById: actor.id,
          });

          await this.recordAuditInternal(db, {
            userId: actor.id,
            username: actor.username,
            entityType: 'CHALLAN',
            entityId: challanId,
            action: 'CREATE',
            after: { billNo, partyId: party.id, netTotalPaise: calc.netTotalPaise },
          });

          return { ...stripMongoId(doc)!, items: stripMany(lineDocs), party };
        }
      )
    );
  }

  async cancelChallan(id: string, reason: string, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const challan = await c.challans.findOne({ id, deletedAt: null });
      if (!challan) throw Object.assign(new Error('Challan not found'), { status: 404 });
      if (challan.status === 'CANCELLED') {
        throw Object.assign(new Error('Challan is already cancelled'), { status: 400 });
      }
      if (challan.status === 'INVOICED') {
        throw Object.assign(new Error('Cannot cancel a challan already converted to an invoice'), { status: 400 });
      }

      const lines = stripMany(await c.challanItems.find({ challanId: id }).sort({ lineOrder: 1 }).toArray());
      await c.challans.updateOne(
        { id },
        {
          $set: {
            status: 'CANCELLED',
            cancelledById: actor.id,
            cancelledAt: nowIso(),
            cancelReason: reason,
            updatedAt: nowIso(),
          },
        }
      );

      for (const line of lines) {
        if (line.itemId && Number(line.qtyMilli) > 0) {
          await this.adjustItemStockInternal(db, {
            itemId: String(line.itemId),
            qtyDeltaMilli: Number(line.qtyMilli),
            txType: 'CANCEL_REVERSAL',
            refType: 'CHALLAN',
            refId: id,
            refNo: String(challan.billNo),
            remarks: `Cancelled Challan ${String(challan.billNo)}: ${reason}`,
            createdById: actor.id,
          });
        }
      }

      await this.appendPartyLedgerInternal(db, {
        partyId: String(challan.partyId),
        txDate: nowIso(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: Number(challan.netTotalPaise),
        refType: 'CHALLAN',
        refId: id,
        refNo: String(challan.billNo),
        remarks: `Cancel reversal for Challan ${String(challan.billNo)}: ${reason}`,
        createdById: actor.id,
      });

      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'CHALLAN',
        entityId: id,
        action: 'CANCEL',
        before: { status: challan.status },
        after: { status: 'CANCELLED', cancelReason: reason },
      });

      const updated = stripMongoId(await c.challans.findOne({ id }))!;
      return { ...updated, isGst: Boolean(updated.isGst), items: lines };
    });
  }

  async updateChallan(id: string, input: UpdateChallanPayload, actor: AuthActor) {
    if (Number.isNaN(input.billDate.getTime())) {
      throw Object.assign(new Error('Invalid billDate'), { status: 400 });
    }
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const existing = await c.challans.findOne({ id, deletedAt: null });
      if (!existing) throw Object.assign(new Error('Challan not found'), { status: 404 });
      if (existing.status === 'CANCELLED') {
        throw Object.assign(new Error(`Challan ${String(existing.billNo)} is cancelled and cannot be edited`), { status: 400 });
      }
      const settings = await this.getSettingsInternal(db);
      const partyId = String(existing.partyId);
      const party = stripMongoId(await c.parties.findOne({ id: partyId }));
      if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });

      const oldItems = await c.challanItems.find({ challanId: id }).sort({ lineOrder: 1 }).toArray();
      const calc = this.calculateOrThrow({
        items: input.items,
        sellerStateCode: settings.stateCode,
        partyStateCode: String(party.stateCode),
        isGst: input.isGst,
        extraDiscountPaise: input.extraDiscountPaise,
        extraDiscountPctBps: input.extraDiscountPctBps,
        crDrNotePaise: input.crDrNotePaise,
      });

      const billNo = String(existing.billNo);
      const billDateIso = input.billDate.toISOString();

      await this.applyEditStockDelta(db, oldItems, calc, 'CHALLAN_EDIT', id, billNo, `Edited Challan ${billNo}`, actor.id);

      await c.challans.updateOne(
        { id },
        {
          $set: {
            billDate: billDateIso,
            billTime: input.billTime,
            isGst: Boolean(input.isGst),
            gstType: calc.gstType,
            subTotalPaise: calc.subTotalPaise,
            lineDiscountTotalPaise: calc.lineDiscountTotalPaise,
            extraDiscountPaise: calc.extraDiscountPaise,
            extraDiscountPctBps: calc.extraDiscountPctBps,
            totalDiscountPaise: calc.totalDiscountPaise,
            taxableTotalPaise: calc.taxableTotalPaise,
            cgstTotalPaise: calc.cgstTotalPaise,
            sgstTotalPaise: calc.sgstTotalPaise,
            igstTotalPaise: calc.igstTotalPaise,
            crDrNotePaise: calc.crDrNotePaise,
            roundOffPaise: calc.roundOffPaise,
            netTotalPaise: calc.netTotalPaise,
            amountInWords: calc.amountInWords,
            notes: input.notes ?? '',
            updatedAt: nowIso(),
          },
        }
      );

      await c.challanItems.deleteMany({ challanId: id });
      const newLineDocs = this.buildBillLines('challanId', id, calc);
      if (newLineDocs.length) await c.challanItems.insertMany(newLineDocs);

      const oldNetTotalPaise = Number(existing.netTotalPaise);
      if (oldNetTotalPaise !== calc.netTotalPaise || String(existing.billDate) !== billDateIso) {
        await this.appendPartyLedgerInternal(db, {
          partyId,
          txDate: nowIso(),
          txType: 'CANCEL_REVERSAL',
          creditPaise: oldNetTotalPaise,
          refType: 'CHALLAN',
          refId: id,
          refNo: billNo,
          remarks: `Challan ${billNo} edit reversal`,
          createdById: actor.id,
        });
        await this.appendPartyLedgerInternal(db, {
          partyId,
          txDate: billDateIso,
          txType: 'CHALLAN',
          debitPaise: calc.netTotalPaise,
          refType: 'CHALLAN',
          refId: id,
          refNo: billNo,
          remarks: `Edited Challan ${billNo}`,
          createdById: actor.id,
        });
      }

      const updated = stripMongoId(await c.challans.findOne({ id }))!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'CHALLAN',
        entityId: id,
        action: 'UPDATE',
        before: {
          billDate: existing.billDate,
          isGst: Boolean(existing.isGst),
          netTotalPaise: oldNetTotalPaise,
          itemsCount: oldItems.length,
        },
        after: {
          billDate: updated.billDate,
          isGst: Boolean(updated.isGst),
          netTotalPaise: calc.netTotalPaise,
          itemsCount: newLineDocs.length,
        },
      });
      return { ...updated, isGst: Boolean(updated.isGst), items: stripMany(newLineDocs), party };
    });
  }

  private async applyEditStockDelta(
    db: Db,
    oldItems: Array<Record<string, unknown>>,
    calc: BillCalculationResult,
    refType: string,
    refId: string,
    billNo: string,
    remarks: string,
    actorId: string
  ) {
    const oldQty = new Map<string, number>();
    for (const it of oldItems) {
      if (it.itemId) {
        const iid = String(it.itemId);
        oldQty.set(iid, (oldQty.get(iid) ?? 0) + Number(it.qtyMilli));
      }
    }
    const newQty = new Map<string, number>();
    for (const line of calc.lines) {
      if (line.itemId) {
        newQty.set(line.itemId, (newQty.get(line.itemId) ?? 0) + line.qtyMilli);
      }
    }
    const allIds = new Set([...oldQty.keys(), ...newQty.keys()]);
    for (const iid of allIds) {
      const delta = (oldQty.get(iid) ?? 0) - (newQty.get(iid) ?? 0);
      if (delta !== 0) {
        await this.adjustItemStockInternal(db, {
          itemId: iid,
          qtyDeltaMilli: delta,
          txType: 'ADJUSTMENT',
          refType,
          refId,
          refNo: billNo,
          remarks,
          createdById: actorId,
        });
      }
    }
  }

  async deleteChallan(id: string, actor: AuthActor): Promise<{ ok: true }> {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const challan = await c.challans.findOne({ id, deletedAt: null });
      if (!challan) throw Object.assign(new Error('Challan not found'), { status: 404 });

      if (challan.status !== 'CANCELLED') {
        const lines = await c.challanItems.find({ challanId: id }).sort({ lineOrder: 1 }).toArray();
        for (const line of lines) {
          if (line.itemId && Number(line.qtyMilli) > 0) {
            await this.adjustItemStockInternal(db, {
              itemId: String(line.itemId),
              qtyDeltaMilli: Number(line.qtyMilli),
              txType: 'CANCEL_REVERSAL',
              refType: 'CHALLAN',
              refId: id,
              refNo: String(challan.billNo),
              remarks: `Deleted Challan ${String(challan.billNo)}`,
              createdById: actor.id,
            });
          }
        }
        await this.appendPartyLedgerInternal(db, {
          partyId: String(challan.partyId),
          txDate: nowIso(),
          txType: 'CANCEL_REVERSAL',
          creditPaise: Number(challan.netTotalPaise),
          refType: 'CHALLAN',
          refId: id,
          refNo: String(challan.billNo),
          remarks: `Deleted Challan ${String(challan.billNo)}`,
          createdById: actor.id,
        });
      }

      const ts = nowIso();
      await c.challans.updateOne(
        { id },
        {
          $set: {
            deletedAt: ts,
            invoiceId: null,
            status: 'CANCELLED',
            cancelledById: challan.cancelledById ?? actor.id,
            cancelledAt: challan.cancelledAt ?? ts,
            cancelReason: challan.cancelReason ?? 'Deleted by owner',
            updatedAt: ts,
          },
        }
      );
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'CHALLAN',
        entityId: id,
        action: 'DELETE',
        before: { billNo: challan.billNo, status: challan.status, netTotalPaise: challan.netTotalPaise },
      });
      return { ok: true as const };
    });
  }

  async mergeChallans(input: MergeChallansPayload, actor: AuthActor, idempotencyKey: string | null) {
    const uniqueIds = Array.from(new Set(input.challanIds));
    if (uniqueIds.length < 2) {
      throw Object.assign(new Error('Select at least 2 challans to merge'), { status: 400 });
    }
    if (Number.isNaN(input.billDate.getTime())) {
      throw Object.assign(new Error('Invalid billDate'), { status: 400 });
    }
    const db = await this.ensureDb();
    return this.runLocked(() =>
      this.runIdempotent(
        db,
        { key: idempotencyKey, userId: actor.id, method: 'POST', path: '/api/challans/merge', statusCode: 201 },
        async () => {
          const c = this.cols(db);
          const settings = await this.getSettingsInternal(db);
          const challans = await c.challans
            .find({ id: { $in: uniqueIds }, deletedAt: null })
            .sort({ billDate: 1, createdAt: 1 })
            .toArray();
          if (challans.length !== uniqueIds.length) {
            throw Object.assign(new Error('One or more challans not found'), { status: 404 });
          }
          const partyIds = new Set(challans.map((ch) => String(ch.partyId)));
          if (partyIds.size > 1) {
            throw Object.assign(new Error('All selected challans must belong to the same party'), { status: 400 });
          }
          for (const ch of challans) {
            if (ch.status !== 'CONFIRMED') {
              throw Object.assign(new Error(`Challan ${String(ch.billNo)} cannot be merged (status: ${String(ch.status)})`), { status: 400 });
            }
          }

          const partyId = String(challans[0].partyId);
          const party = stripMongoId(await c.parties.findOne({ id: partyId, deletedAt: null }));
          if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });

          const isGst = input.isGst !== undefined ? input.isGst : challans.some((ch) => Boolean(ch.isGst));
          const fy = getFinancialYear(input.billDate);
          const { seq, billNo } = await this.allocateBillNumber(db, 'CHALLAN', fy, settings.challanPrefix);

          type AccLine = LineItemInput & { qtyMilli: number };
          const combinedMap = new Map<string, AccLine>();
          const orderedKeys: string[] = [];
          let extraDiscountPaise = 0;
          let crDrNotePaise = 0;
          const itemsByChallan = new Map<string, Array<Record<string, unknown>>>();

          for (const ch of challans) {
            extraDiscountPaise += Number(ch.extraDiscountPaise ?? 0);
            crDrNotePaise += Number(ch.crDrNotePaise ?? 0);
            const cItems = await c.challanItems.find({ challanId: String(ch.id) }).sort({ lineOrder: 1 }).toArray();
            itemsByChallan.set(String(ch.id), cItems);
            for (const it of cItems) {
              const itemId = it.itemId ? String(it.itemId) : null;
              const mergeKey = itemId
                ? [itemId, String(it.particulars), String(it.pack ?? ''), String(it.hsnCode ?? ''), Number(it.ratePaise), Number(it.discPctBps), Number(it.gstPctBps), Number(it.mrpPaise), Number(it.invRatePaise)].join('|')
                : `custom_${newId()}`;
              const prev = combinedMap.get(mergeKey);
              if (prev) {
                prev.qtyMilli += Number(it.qtyMilli);
                prev.qty = formatQtyMilli(prev.qtyMilli);
              } else {
                const qtyMilli = Number(it.qtyMilli);
                combinedMap.set(mergeKey, {
                  itemId,
                  particulars: String(it.particulars),
                  pack: String(it.pack ?? ''),
                  hsnCode: it.hsnCode ? String(it.hsnCode) : null,
                  qtyMilli,
                  qty: formatQtyMilli(qtyMilli),
                  ratePaise: Number(it.ratePaise),
                  discPctBps: Number(it.discPctBps),
                  gstPctBps: Number(it.gstPctBps),
                  mrpPaise: Number(it.mrpPaise),
                  invRatePaise: Number(it.invRatePaise),
                });
                orderedKeys.push(mergeKey);
              }
            }
          }

          const lineInputs: LineItemInput[] = orderedKeys.map((k) => {
            const { qtyMilli: _q, ...rest } = combinedMap.get(k)!;
            return rest;
          });
          if (lineInputs.length === 0) {
            throw Object.assign(new Error('Selected challans contain no items'), { status: 400 });
          }

          const calc = this.calculateOrThrow({
            items: lineInputs,
            sellerStateCode: settings.stateCode,
            partyStateCode: String(party.stateCode),
            isGst,
            extraDiscountPaise,
            crDrNotePaise,
          });

          const sourceBillNos = challans.map((ch) => String(ch.billNo));
          for (const ch of challans) {
            const cid = String(ch.id);
            const cBillNo = String(ch.billNo);
            await c.challans.updateOne(
              { id: cid },
              {
                $set: {
                  status: 'CANCELLED',
                  cancelledById: actor.id,
                  cancelledAt: nowIso(),
                  cancelReason: `Merged into Challan ${billNo}`,
                  updatedAt: nowIso(),
                },
              }
            );
            for (const it of itemsByChallan.get(cid) ?? []) {
              if (it.itemId && Number(it.qtyMilli) > 0) {
                await this.adjustItemStockInternal(db, {
                  itemId: String(it.itemId),
                  qtyDeltaMilli: Number(it.qtyMilli),
                  txType: 'CANCEL_REVERSAL',
                  refType: 'CHALLAN',
                  refId: cid,
                  refNo: cBillNo,
                  remarks: `Merged Challan ${cBillNo} -> ${billNo}`,
                  createdById: actor.id,
                });
              }
            }
            await this.appendPartyLedgerInternal(db, {
              partyId,
              txDate: nowIso(),
              txType: 'CANCEL_REVERSAL',
              creditPaise: Number(ch.netTotalPaise),
              refType: 'CHALLAN',
              refId: cid,
              refNo: cBillNo,
              remarks: `Merged Challan ${cBillNo} -> ${billNo}`,
              createdById: actor.id,
            });
            await this.recordAuditInternal(db, {
              userId: actor.id,
              username: actor.username,
              entityType: 'CHALLAN',
              entityId: cid,
              action: 'CANCEL',
              before: { status: ch.status },
              after: { status: 'CANCELLED', mergedInto: billNo },
            });
          }

          const mergedId = newId();
          const billDateIso = input.billDate.toISOString();
          const sourceText = `Merged from: ${sourceBillNos.join(', ')}`;
          const notesText = input.notes?.trim() ? `${input.notes.trim()} (${sourceText})` : sourceText;
          const ts = nowIso();
          const mergedDoc: AnyDoc = {
            id: mergedId,
            billNo,
            seriesSeq: seq,
            financialYear: fy,
            billDate: billDateIso,
            billTime: input.billTime,
            partyId,
            partyNameSnapshot: String(party.name),
            partyGstinSnapshot: party.gstin ? String(party.gstin) : null,
            partyDlNoSnapshot: party.dlNo ? String(party.dlNo) : null,
            partyStateCodeSnapshot: String(party.stateCode),
            partyAddressSnapshot: String(party.address ?? ''),
            isGst,
            gstType: calc.gstType,
            subTotalPaise: calc.subTotalPaise,
            lineDiscountTotalPaise: calc.lineDiscountTotalPaise,
            extraDiscountPaise: calc.extraDiscountPaise,
            extraDiscountPctBps: calc.extraDiscountPctBps,
            totalDiscountPaise: calc.totalDiscountPaise,
            taxableTotalPaise: calc.taxableTotalPaise,
            cgstTotalPaise: calc.cgstTotalPaise,
            sgstTotalPaise: calc.sgstTotalPaise,
            igstTotalPaise: calc.igstTotalPaise,
            crDrNotePaise: calc.crDrNotePaise,
            roundOffPaise: calc.roundOffPaise,
            netTotalPaise: calc.netTotalPaise,
            amountInWords: calc.amountInWords,
            notes: notesText,
            status: 'CONFIRMED',
            invoiceId: null,
            createdById: actor.id,
            cancelledById: null,
            cancelledAt: null,
            cancelReason: null,
            deletedAt: null,
            createdAt: ts,
            updatedAt: ts,
          };
          await c.challans.insertOne(mergedDoc);
          const lineDocs = this.buildBillLines('challanId', mergedId, calc);
          if (lineDocs.length) await c.challanItems.insertMany(lineDocs);

          for (const line of calc.lines) {
            if (line.itemId && line.qtyMilli > 0) {
              await this.adjustItemStockInternal(db, {
                itemId: line.itemId,
                qtyDeltaMilli: -line.qtyMilli,
                txType: 'OUT',
                refType: 'CHALLAN',
                refId: mergedId,
                refNo: billNo,
                remarks: `Merged Challan ${billNo} (${sourceBillNos.join(', ')})`,
                createdById: actor.id,
              });
            }
          }
          await this.appendPartyLedgerInternal(db, {
            partyId,
            txDate: billDateIso,
            txType: 'CHALLAN',
            debitPaise: calc.netTotalPaise,
            refType: 'CHALLAN',
            refId: mergedId,
            refNo: billNo,
            remarks: `Merged Challan ${billNo} (${sourceBillNos.join(', ')})`,
            createdById: actor.id,
          });
          await this.recordAuditInternal(db, {
            userId: actor.id,
            username: actor.username,
            entityType: 'CHALLAN',
            entityId: mergedId,
            action: 'CREATE',
            after: { billNo, partyId, mergedFrom: sourceBillNos, netTotalPaise: calc.netTotalPaise },
          });

          return {
            ...stripMongoId(mergedDoc)!,
            items: stripMany(lineDocs),
            party,
            mergedFrom: sourceBillNos,
          };
        }
      )
    );
  }

  async loadPrintableChallan(id: string): Promise<PrintableDocumentData> {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const doc = stripMongoId(await c.challans.findOne({ id, deletedAt: null }));
    if (!doc) throw Object.assign(new Error('Challan not found'), { status: 404 });
    const items = stripMany(await c.challanItems.find({ challanId: id }).sort({ lineOrder: 1 }).toArray());
    const settings = await this.getSettingsInternal(db);
    return mapPrintableDoc('CHALLAN', doc, items, settings);
  }

  // ---------- Invoices ----------
  async listInvoices(filters: { q?: string; excludeCancelled?: boolean; from?: string; to?: string }) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const filter: Record<string, unknown> = { deletedAt: null };
    if (filters.excludeCancelled) filter.status = { $ne: 'CANCELLED' };
    if (filters.from || filters.to) {
      const bd: Record<string, string> = {};
      if (filters.from) bd.$gte = filters.from;
      if (filters.to) bd.$lte = filters.to;
      filter.billDate = bd;
    }
    if (filters.q) {
      const rx = new RegExp(escapeRegex(filters.q), 'i');
      filter.$or = [{ billNo: rx }, { partyNameSnapshot: rx }];
    }
    const invoices = stripMany(
      await c.invoices.find(filter).sort({ billDate: -1, createdAt: -1 }).limit(200).toArray()
    );
    const invIds = invoices.map((i) => String(i.id));
    const [items, linkedChallans] = await Promise.all([
      invIds.length
        ? c.invoiceItems.find({ invoiceId: { $in: invIds } }, { projection: { id: 1, invoiceId: 1, lineOrder: 1 } }).sort({ lineOrder: 1 }).toArray()
        : Promise.resolve([]),
      invIds.length
        ? c.challans.find({ invoiceId: { $in: invIds } }, { projection: { id: 1, billNo: 1, invoiceId: 1 } }).toArray()
        : Promise.resolve([]),
    ]);
    const itemByInv = new Map<string, Array<{ id: string }>>();
    for (const it of items) {
      const k = String(it.invoiceId);
      const list = itemByInv.get(k) ?? [];
      list.push({ id: String(it.id) });
      itemByInv.set(k, list);
    }
    const chByInv = new Map<string, Array<{ id: string; billNo: string }>>();
    for (const ch of linkedChallans) {
      const k = String(ch.invoiceId);
      const list = chByInv.get(k) ?? [];
      list.push({ id: String(ch.id), billNo: String(ch.billNo) });
      chByInv.set(k, list);
    }
    return invoices.map((inv) => ({
      ...inv,
      isGst: Boolean(inv.isGst),
      items: itemByInv.get(String(inv.id)) ?? [],
      challans: chByInv.get(String(inv.id)) ?? [],
    }));
  }

  async getInvoiceDetail(id: string) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const invoice = stripMongoId(await c.invoices.findOne({ id, deletedAt: null }));
    if (!invoice) return null;
    const [items, challans, party] = await Promise.all([
      c.invoiceItems.find({ invoiceId: id }).sort({ lineOrder: 1 }).toArray(),
      c.challans.find({ invoiceId: id }, { projection: { _id: 0, id: 1, billNo: 1, billDate: 1 } }).toArray(),
      c.parties.findOne({ id: String(invoice.partyId) }),
    ]);
    return {
      ...invoice,
      isGst: Boolean(invoice.isGst),
      items: stripMany(items),
      challans,
      party: stripMongoId(party),
    };
  }

  async convertChallansToInvoice(
    input: ConvertInvoicePayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ) {
    if (input.challanIds.length === 0) {
      throw Object.assign(new Error('Select at least one challan'), { status: 400 });
    }
    if (Number.isNaN(input.billDate.getTime())) {
      throw Object.assign(new Error('Invalid billDate'), { status: 400 });
    }
    const db = await this.ensureDb();
    return this.runLocked(() =>
      this.runIdempotent(
        db,
        { key: idempotencyKey, userId: actor.id, method: 'POST', path: '/api/invoices/convert', statusCode: 201 },
        async () => {
          const c = this.cols(db);
          const settings = await this.getSettingsInternal(db);
          const challans = await c.challans.find({ id: { $in: input.challanIds }, deletedAt: null }).toArray();
          if (challans.length !== input.challanIds.length) {
            throw Object.assign(new Error('One or more challans not found'), { status: 404 });
          }
          const partyIds = new Set(challans.map((ch) => String(ch.partyId)));
          if (partyIds.size > 1) {
            throw Object.assign(new Error('All selected challans must belong to the same party'), { status: 400 });
          }
          for (const ch of challans) {
            if (ch.status !== 'CONFIRMED') {
              throw Object.assign(new Error(`Challan ${String(ch.billNo)} cannot be converted (status: ${String(ch.status)})`), { status: 400 });
            }
          }

          const partyId = String(challans[0].partyId);
          const party = stripMongoId(await c.parties.findOne({ id: partyId }))!;
          const fy = getFinancialYear(input.billDate);
          const { seq, billNo } = await this.allocateBillNumber(db, 'INVOICE', fy, settings.invoicePrefix);

          const lineInputs: LineItemInput[] = [];
          for (const ch of challans) {
            const cItems = await c.challanItems.find({ challanId: String(ch.id) }).sort({ lineOrder: 1 }).toArray();
            for (const it of cItems) {
              let masterGst = 0;
              let masterHsn: string | null = null;
              if (it.itemId) {
                const m = await c.items.findOne({ id: String(it.itemId) });
                if (m) {
                  masterGst = Number(m.gstPctBps);
                  masterHsn = m.hsnCode ? String(m.hsnCode) : null;
                }
              }
              const gstPctBps = Number(it.gstPctBps) > 0 ? Number(it.gstPctBps) : masterGst;
              lineInputs.push({
                itemId: it.itemId ? String(it.itemId) : null,
                particulars: String(it.particulars),
                pack: String(it.pack ?? ''),
                hsnCode: it.hsnCode ? String(it.hsnCode) : masterHsn,
                qty: Number(it.qtyMilli) / 1000,
                ratePaise: Number(it.ratePaise),
                discPctBps: Number(it.discPctBps),
                gstPctBps,
                mrpPaise: Number(it.mrpPaise),
                invRatePaise: Number(it.invRatePaise),
              });
            }
          }

          const calc = this.calculateOrThrow({
            items: lineInputs,
            sellerStateCode: settings.stateCode,
            partyStateCode: String(party.stateCode),
            isGst: input.isGst,
            extraDiscountPaise: input.extraDiscountPaise,
            extraDiscountPctBps: input.extraDiscountPctBps,
            crDrNotePaise: input.crDrNotePaise,
          });

          const sourceBills = challans.map((ch) => String(ch.billNo)).join(', ');
          const notesText = input.notes?.trim()
            ? `${input.notes.trim()} (Against Challan: ${sourceBills})`
            : `Against Challan: ${sourceBills}`;
          const invoiceId = newId();
          const billDateIso = input.billDate.toISOString();
          const ts = nowIso();

          const doc: AnyDoc = {
            id: invoiceId,
            billNo,
            seriesSeq: seq,
            financialYear: fy,
            billDate: billDateIso,
            billTime: input.billTime,
            partyId,
            partyNameSnapshot: String(party.name),
            partyGstinSnapshot: party.gstin ? String(party.gstin) : null,
            partyDlNoSnapshot: party.dlNo ? String(party.dlNo) : null,
            partyStateCodeSnapshot: String(party.stateCode),
            partyAddressSnapshot: String(party.address ?? ''),
            isGst: Boolean(input.isGst),
            gstType: calc.gstType,
            subTotalPaise: calc.subTotalPaise,
            lineDiscountTotalPaise: calc.lineDiscountTotalPaise,
            extraDiscountPaise: calc.extraDiscountPaise,
            extraDiscountPctBps: calc.extraDiscountPctBps,
            totalDiscountPaise: calc.totalDiscountPaise,
            taxableTotalPaise: calc.taxableTotalPaise,
            cgstTotalPaise: calc.cgstTotalPaise,
            sgstTotalPaise: calc.sgstTotalPaise,
            igstTotalPaise: calc.igstTotalPaise,
            crDrNotePaise: calc.crDrNotePaise,
            roundOffPaise: calc.roundOffPaise,
            netTotalPaise: calc.netTotalPaise,
            amountInWords: calc.amountInWords,
            notes: notesText,
            status: 'CONFIRMED',
            createdById: actor.id,
            cancelledById: null,
            cancelledAt: null,
            cancelReason: null,
            deletedAt: null,
            createdAt: ts,
            updatedAt: ts,
          };
          await c.invoices.insertOne(doc);
          const lineDocs = this.buildBillLines('invoiceId', invoiceId, calc);
          if (lineDocs.length) await c.invoiceItems.insertMany(lineDocs);

          for (const ch of challans) {
            await c.challans.updateOne(
              { id: String(ch.id) },
              { $set: { status: 'INVOICED', invoiceId, updatedAt: nowIso() } }
            );
            await this.appendPartyLedgerInternal(db, {
              partyId,
              txDate: billDateIso,
              txType: 'CANCEL_REVERSAL',
              creditPaise: Number(ch.netTotalPaise),
              refType: 'CHALLAN_INVOICED',
              refId: String(ch.id),
              refNo: String(ch.billNo),
              remarks: `Challan ${String(ch.billNo)} converted to Invoice ${billNo}`,
              createdById: actor.id,
            });
          }

          await this.appendPartyLedgerInternal(db, {
            partyId,
            txDate: billDateIso,
            txType: 'INVOICE',
            debitPaise: calc.netTotalPaise,
            refType: 'INVOICE',
            refId: invoiceId,
            refNo: billNo,
            remarks: `Invoice ${billNo} (Challans: ${sourceBills})`,
            createdById: actor.id,
          });
          await this.recordAuditInternal(db, {
            userId: actor.id,
            username: actor.username,
            entityType: 'INVOICE',
            entityId: invoiceId,
            action: 'CONVERT',
            after: { invoiceNo: billNo, challanIds: input.challanIds, netTotalPaise: calc.netTotalPaise },
          });
          return { ...stripMongoId(doc)!, items: stripMany(lineDocs), party };
        }
      )
    );
  }

  async updateInvoice(id: string, input: UpdateChallanPayload, actor: AuthActor) {
    if (Number.isNaN(input.billDate.getTime())) {
      throw Object.assign(new Error('Invalid billDate'), { status: 400 });
    }
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const existing = await c.invoices.findOne({ id, deletedAt: null });
      if (!existing) throw Object.assign(new Error('Invoice not found'), { status: 404 });
      if (existing.status === 'CANCELLED') {
        throw Object.assign(new Error('Cannot edit a cancelled invoice'), { status: 400 });
      }
      const settings = await this.getSettingsInternal(db);
      const partyId = String(existing.partyId);
      const party = stripMongoId(await c.parties.findOne({ id: partyId }));
      if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });

      const oldItems = await c.invoiceItems.find({ invoiceId: id }).sort({ lineOrder: 1 }).toArray();
      const calc = this.calculateOrThrow({
        items: input.items,
        sellerStateCode: settings.stateCode,
        partyStateCode: String(party.stateCode),
        isGst: input.isGst,
        extraDiscountPaise: input.extraDiscountPaise,
        extraDiscountPctBps: input.extraDiscountPctBps,
        crDrNotePaise: input.crDrNotePaise,
      });

      const billNo = String(existing.billNo);
      const billDateIso = input.billDate.toISOString();

      await this.applyEditStockDelta(db, oldItems, calc, 'INVOICE_EDIT', id, billNo, `Edited Invoice ${billNo}`, actor.id);

      await c.invoices.updateOne(
        { id },
        {
          $set: {
            billDate: billDateIso,
            billTime: input.billTime,
            isGst: Boolean(input.isGst),
            gstType: calc.gstType,
            subTotalPaise: calc.subTotalPaise,
            lineDiscountTotalPaise: calc.lineDiscountTotalPaise,
            extraDiscountPaise: calc.extraDiscountPaise,
            extraDiscountPctBps: calc.extraDiscountPctBps,
            totalDiscountPaise: calc.totalDiscountPaise,
            taxableTotalPaise: calc.taxableTotalPaise,
            cgstTotalPaise: calc.cgstTotalPaise,
            sgstTotalPaise: calc.sgstTotalPaise,
            igstTotalPaise: calc.igstTotalPaise,
            crDrNotePaise: calc.crDrNotePaise,
            roundOffPaise: calc.roundOffPaise,
            netTotalPaise: calc.netTotalPaise,
            amountInWords: calc.amountInWords,
            notes: input.notes ?? '',
            updatedAt: nowIso(),
          },
        }
      );

      await c.invoiceItems.deleteMany({ invoiceId: id });
      const newLineDocs = this.buildBillLines('invoiceId', id, calc);
      if (newLineDocs.length) await c.invoiceItems.insertMany(newLineDocs);

      const oldNetTotalPaise = Number(existing.netTotalPaise);
      if (oldNetTotalPaise !== calc.netTotalPaise || String(existing.billDate) !== billDateIso) {
        await this.appendPartyLedgerInternal(db, {
          partyId,
          txDate: nowIso(),
          txType: 'CANCEL_REVERSAL',
          creditPaise: oldNetTotalPaise,
          refType: 'INVOICE',
          refId: id,
          refNo: billNo,
          remarks: `Invoice ${billNo} edit reversal`,
          createdById: actor.id,
        });
        await this.appendPartyLedgerInternal(db, {
          partyId,
          txDate: billDateIso,
          txType: 'INVOICE',
          debitPaise: calc.netTotalPaise,
          refType: 'INVOICE',
          refId: id,
          refNo: billNo,
          remarks: `Edited Invoice ${billNo}`,
          createdById: actor.id,
        });
      }

      const updated = stripMongoId(await c.invoices.findOne({ id }))!;
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'INVOICE',
        entityId: id,
        action: 'UPDATE',
        before: {
          billDate: existing.billDate,
          isGst: Boolean(existing.isGst),
          netTotalPaise: oldNetTotalPaise,
          itemsCount: oldItems.length,
        },
        after: {
          billDate: updated.billDate,
          isGst: Boolean(updated.isGst),
          netTotalPaise: calc.netTotalPaise,
          itemsCount: newLineDocs.length,
        },
      });
      return { ...updated, isGst: Boolean(updated.isGst), items: stripMany(newLineDocs), party };
    });
  }

  private async reverseInvoiceEditStock(db: Db, invoiceId: string, billNo: string, actorId: string) {
    const adjs = await this.cols(db)
      .stockLedger.aggregate<{ _id: string; netDelta: number }>([
        { $match: { refType: 'INVOICE_EDIT', refId: invoiceId } },
        { $group: { _id: '$itemId', netDelta: { $sum: '$qtyDeltaMilli' } } },
      ])
      .toArray();
    for (const adj of adjs) {
      if (adj._id && Number(adj.netDelta) !== 0) {
        await this.adjustItemStockInternal(db, {
          itemId: String(adj._id),
          qtyDeltaMilli: -Number(adj.netDelta),
          txType: 'CANCEL_REVERSAL',
          refType: 'INVOICE',
          refId: invoiceId,
          refNo: billNo,
          remarks: `Reversed invoice edit stock delta on ${billNo}`,
          createdById: actorId,
        });
      }
    }
  }

  async cancelInvoice(id: string, reason: string, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const inv = await c.invoices.findOne({ id, deletedAt: null });
      if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
      if (inv.status === 'CANCELLED') {
        throw Object.assign(new Error('Invoice already cancelled'), { status: 400 });
      }
      const challans = await c.challans.find({ invoiceId: id }).toArray();
      await c.invoices.updateOne(
        { id },
        { $set: { status: 'CANCELLED', cancelledById: actor.id, cancelledAt: nowIso(), cancelReason: reason, updatedAt: nowIso() } }
      );
      await this.reverseInvoiceEditStock(db, id, String(inv.billNo), actor.id);
      await this.appendPartyLedgerInternal(db, {
        partyId: String(inv.partyId),
        txDate: nowIso(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: Number(inv.netTotalPaise),
        refType: 'INVOICE',
        refId: id,
        refNo: String(inv.billNo),
        remarks: `Cancelled Invoice ${String(inv.billNo)}: ${reason}`,
        createdById: actor.id,
      });
      for (const ch of challans) {
        await c.challans.updateOne(
          { id: String(ch.id) },
          { $set: { status: 'CONFIRMED', invoiceId: null, updatedAt: nowIso() } }
        );
        await this.appendPartyLedgerInternal(db, {
          partyId: String(inv.partyId),
          txDate: String(ch.billDate),
          txType: 'CHALLAN',
          debitPaise: Number(ch.netTotalPaise),
          refType: 'CHALLAN',
          refId: String(ch.id),
          refNo: String(ch.billNo),
          remarks: `Restored Challan ${String(ch.billNo)} after Invoice ${String(inv.billNo)} cancellation`,
          createdById: actor.id,
        });
      }
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'INVOICE',
        entityId: id,
        action: 'CANCEL',
        before: { status: inv.status },
        after: { status: 'CANCELLED', cancelReason: reason },
      });
      return stripMongoId(await c.invoices.findOne({ id }))!;
    });
  }

  async deleteInvoice(id: string, actor: AuthActor): Promise<{ ok: true }> {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const inv = await c.invoices.findOne({ id, deletedAt: null });
      if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
      if (inv.status === 'CONFIRMED') {
        await this.reverseInvoiceEditStock(db, id, String(inv.billNo), actor.id);
        const challans = await c.challans.find({ invoiceId: id }).toArray();
        await this.appendPartyLedgerInternal(db, {
          partyId: String(inv.partyId),
          txDate: nowIso(),
          txType: 'CANCEL_REVERSAL',
          creditPaise: Number(inv.netTotalPaise),
          refType: 'INVOICE',
          refId: id,
          refNo: String(inv.billNo),
          remarks: `Deleted Invoice ${String(inv.billNo)}`,
          createdById: actor.id,
        });
        for (const ch of challans) {
          await c.challans.updateOne(
            { id: String(ch.id) },
            { $set: { status: 'CONFIRMED', invoiceId: null, updatedAt: nowIso() } }
          );
          await this.appendPartyLedgerInternal(db, {
            partyId: String(inv.partyId),
            txDate: String(ch.billDate),
            txType: 'CHALLAN',
            debitPaise: Number(ch.netTotalPaise),
            refType: 'CHALLAN',
            refId: String(ch.id),
            refNo: String(ch.billNo),
            remarks: `Restored Challan ${String(ch.billNo)} after Invoice ${String(inv.billNo)} deletion`,
            createdById: actor.id,
          });
        }
      }
      const ts = nowIso();
      await c.invoices.updateOne(
        { id },
        {
          $set: {
            deletedAt: ts,
            status: 'CANCELLED',
            cancelledById: inv.cancelledById ?? actor.id,
            cancelledAt: inv.cancelledAt ?? ts,
            cancelReason: inv.cancelReason ?? 'Deleted by owner',
            updatedAt: ts,
          },
        }
      );
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'INVOICE',
        entityId: id,
        action: 'DELETE',
        before: { billNo: inv.billNo, status: inv.status, netTotalPaise: inv.netTotalPaise },
      });
      return { ok: true as const };
    });
  }

  async loadPrintableInvoice(id: string): Promise<PrintableDocumentData> {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const doc = stripMongoId(await c.invoices.findOne({ id, deletedAt: null }));
    if (!doc) throw Object.assign(new Error('Invoice not found'), { status: 404 });
    const items = stripMany(await c.invoiceItems.find({ invoiceId: id }).sort({ lineOrder: 1 }).toArray());
    const settings = await this.getSettingsInternal(db);
    return mapPrintableDoc('INVOICE', doc, items, settings);
  }

  // ---------- Payments ----------
  async listPayments(filters: { partyId?: string; from?: string; to?: string }) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const filter: Record<string, unknown> = { deletedAt: null };
    if (filters.partyId) filter.partyId = filters.partyId;
    if (filters.from || filters.to) {
      const pd: Record<string, string> = {};
      if (filters.from) pd.$gte = filters.from;
      if (filters.to) pd.$lte = filters.to;
      filter.paymentDate = pd;
    }
    const rows = stripMany(
      await c.payments.find(filter).sort({ paymentDate: -1, createdAt: -1 }).limit(200).toArray()
    );
    const pIds = Array.from(new Set(rows.map((r) => String(r.partyId))));
    const parties = pIds.length ? await c.parties.find({ id: { $in: pIds } }).toArray() : [];
    const partyMap = new Map(parties.map((p) => [String(p.id), String(p.name)]));
    return rows.map((r) => ({
      ...r,
      partyName: partyMap.get(String(r.partyId)) ?? '',
      party: { id: r.partyId, name: partyMap.get(String(r.partyId)) ?? '' },
    }));
  }

  async createPayment(input: CreatePaymentPayload, actor: AuthActor, idempotencyKey: string | null) {
    const db = await this.ensureDb();
    return this.runLocked(() =>
      this.runIdempotent(
        db,
        { key: idempotencyKey, userId: actor.id, method: 'POST', path: '/api/payments', statusCode: 201 },
        async () => {
          const c = this.cols(db);
          const party = stripMongoId(await c.parties.findOne({ id: input.partyId, deletedAt: null }));
          if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });
          const count = await c.payments.countDocuments({});
          const voucherNo = `${input.direction === 'RECEIPT' ? 'RCP' : 'PMT'}${String(count + 1).padStart(6, '0')}`;
          const payDate = new Date(input.paymentDate);
          if (Number.isNaN(payDate.getTime())) {
            throw Object.assign(new Error('Invalid paymentDate'), { status: 400 });
          }
          const payDateIso = payDate.toISOString();
          const id = newId();
          const ts = nowIso();
          const doc: AnyDoc = {
            id,
            voucherNo,
            partyId: input.partyId,
            paymentDate: payDateIso,
            direction: input.direction,
            mode: input.mode,
            amountPaise: input.amountPaise,
            referenceNo: input.referenceNo.trim(),
            remarks: input.remarks.trim(),
            status: 'CONFIRMED',
            createdById: actor.id,
            deletedAt: null,
            createdAt: ts,
            updatedAt: ts,
          };
          await c.payments.insertOne(doc);
          await this.appendPartyLedgerInternal(db, {
            partyId: input.partyId,
            txDate: payDateIso,
            txType: input.direction,
            debitPaise: input.direction === 'PAYMENT' ? input.amountPaise : 0,
            creditPaise: input.direction === 'RECEIPT' ? input.amountPaise : 0,
            refType: 'PAYMENT',
            refId: id,
            refNo: voucherNo,
            remarks: `${input.mode} ${input.referenceNo || ''} ${input.remarks}`.trim(),
            createdById: actor.id,
          });
          const clean = stripMongoId(doc)!;
          await this.recordAuditInternal(db, {
            userId: actor.id,
            username: actor.username,
            entityType: 'PAYMENT',
            entityId: id,
            action: 'CREATE',
            after: clean,
          });
          return { ...clean, party: { id: party.id, name: party.name } };
        }
      )
    );
  }

  async cancelPayment(id: string, actor: AuthActor) {
    const db = await this.ensureDb();
    return this.runLocked(async () => {
      const c = this.cols(db);
      const p = await c.payments.findOne({ id, deletedAt: null });
      if (!p) throw Object.assign(new Error('Payment not found'), { status: 404 });
      if (p.status === 'CANCELLED') throw Object.assign(new Error('Already cancelled'), { status: 400 });
      await c.payments.updateOne({ id }, { $set: { status: 'CANCELLED', updatedAt: nowIso() } });
      await this.appendPartyLedgerInternal(db, {
        partyId: String(p.partyId),
        txDate: nowIso(),
        txType: 'CANCEL_REVERSAL',
        debitPaise: p.direction === 'RECEIPT' ? Number(p.amountPaise) : 0,
        creditPaise: p.direction === 'PAYMENT' ? Number(p.amountPaise) : 0,
        refType: 'PAYMENT',
        refId: id,
        refNo: String(p.voucherNo),
        remarks: `Cancelled ${String(p.voucherNo)}`,
        createdById: actor.id,
      });
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PAYMENT',
        entityId: id,
        action: 'CANCEL',
        before: { status: p.status },
        after: { status: 'CANCELLED' },
      });
      return stripMongoId(await c.payments.findOne({ id }))!;
    });
  }

  // ---------- Reports ----------
  async getDashboardReport() {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    const [todayAgg, monthAgg, parties, sumMap, items, recentChallans] = await Promise.all([
      c.challans.aggregate<{ total: number; cnt: number }>([
        { $match: { deletedAt: null, status: { $ne: 'CANCELLED' }, billDate: { $gte: startOfToday } } },
        { $group: { _id: null, total: { $sum: '$netTotalPaise' }, cnt: { $sum: 1 } } },
      ]).toArray(),
      c.challans.aggregate<{ total: number; cnt: number }>([
        { $match: { deletedAt: null, status: { $ne: 'CANCELLED' }, billDate: { $gte: startOfMonth } } },
        { $group: { _id: null, total: { $sum: '$netTotalPaise' }, cnt: { $sum: 1 } } },
      ]).toArray(),
      c.parties.find({ deletedAt: null }, { projection: { _id: 0, id: 1, openingBalancePaise: 1 } }).toArray(),
      this.getPartyLedgerSumMap(db),
      c.items.find({ deletedAt: null }, { projection: { _id: 0, id: 1, name: 1, unit: 1, stockMilli: 1, minStockMilli: 1 } }).toArray(),
      c.challans.find(
        { deletedAt: null, status: { $ne: 'CANCELLED' } },
        { projection: { _id: 0, id: 1, billNo: 1, billDate: 1, partyNameSnapshot: 1, netTotalPaise: 1, status: 1 } }
      ).sort({ billDate: -1, createdAt: -1 }).limit(8).toArray(),
    ]);

    let totalReceivablePaise = 0;
    let totalPayablePaise = 0;
    for (const p of parties) {
      const bal = Number(p.openingBalancePaise) + (sumMap.get(String(p.id)) ?? 0);
      if (bal > 0) totalReceivablePaise += bal;
      else if (bal < 0) totalPayablePaise += Math.abs(bal);
    }
    const lowStockItems = items.filter((it) => Number(it.stockMilli) <= Number(it.minStockMilli));

    return {
      todaySalesPaise: Number(todayAgg[0]?.total ?? 0),
      todayCount: Number(todayAgg[0]?.cnt ?? 0),
      monthSalesPaise: Number(monthAgg[0]?.total ?? 0),
      monthCount: Number(monthAgg[0]?.cnt ?? 0),
      totalReceivablePaise,
      totalPayablePaise,
      totalParties: parties.length,
      totalItems: items.length,
      lowStockCount: lowStockItems.length,
      lowStockItems: lowStockItems.slice(0, 5),
      recentChallans,
    };
  }

  async getSalesReport(docType: 'CHALLAN' | 'INVOICE', range: DateRangeFilter) {
    const db = await this.ensureDb();
    const col: Collection<AnyDoc> =
      docType === 'INVOICE' ? this.cols(db).invoices : this.cols(db).challans;
    const filter: Record<string, unknown> = { deletedAt: null };
    if (range.from || range.to) {
      const bd: Record<string, string> = {};
      if (range.from) bd.$gte = range.from;
      if (range.to) bd.$lte = range.to;
      filter.billDate = bd;
    }
    const rows = stripMany(await col.find(filter).sort({ billDate: -1, createdAt: -1 }).toArray());
    const active = rows.filter((r) => r.status !== 'CANCELLED');
    const summary = {
      count: active.length,
      subTotalPaise: 0,
      discountPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      netTotalPaise: 0,
    };
    for (const r of active) {
      summary.subTotalPaise += Number(r.subTotalPaise);
      summary.discountPaise += Number(r.totalDiscountPaise);
      summary.cgstPaise += Number(r.cgstTotalPaise);
      summary.sgstPaise += Number(r.sgstTotalPaise);
      summary.igstPaise += Number(r.igstTotalPaise);
      summary.netTotalPaise += Number(r.netTotalPaise);
    }
    return { summary, rows };
  }

  async getPartyWiseReport(range: DateRangeFilter) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const chFilter: Record<string, unknown> = { deletedAt: null, status: { $ne: 'CANCELLED' } };
    if (range.from || range.to) {
      const bd: Record<string, string> = {};
      if (range.from) bd.$gte = range.from;
      if (range.to) bd.$lte = range.to;
      chFilter.billDate = bd;
    }
    const [parties, challanAgg, sumMap] = await Promise.all([
      c.parties.find({ deletedAt: null }).sort({ name: 1 }).toArray(),
      c.challans.aggregate<{ _id: string; cnt: number; billed: number }>([
        { $match: chFilter },
        { $group: { _id: '$partyId', cnt: { $sum: 1 }, billed: { $sum: '$netTotalPaise' } } },
      ]).toArray(),
      this.getPartyLedgerSumMap(db),
    ]);
    const chMap = new Map(
      challanAgg.map((a) => [String(a._id), { count: Number(a.cnt), billedPaise: Number(a.billed) }])
    );
    return parties.map((p) => {
      const ch = chMap.get(String(p.id)) ?? { count: 0, billedPaise: 0 };
      const outstandingPaise = Number(p.openingBalancePaise) + (sumMap.get(String(p.id)) ?? 0);
      return {
        partyId: p.id,
        name: p.name,
        gstin: p.gstin,
        stateCode: p.stateCode,
        phone: p.phone,
        billCount: ch.count,
        billedPaise: ch.billedPaise,
        outstandingPaise,
      };
    });
  }

  async getItemWiseReport(range: DateRangeFilter) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const chFilter: Record<string, unknown> = { deletedAt: null, status: { $ne: 'CANCELLED' } };
    if (range.from || range.to) {
      const bd: Record<string, string> = {};
      if (range.from) bd.$gte = range.from;
      if (range.to) bd.$lte = range.to;
      chFilter.billDate = bd;
    }
    const activeChIds = (
      await c.challans.find(chFilter, { projection: { _id: 0, id: 1 } }).toArray()
    ).map((ch) => String(ch.id));
    if (activeChIds.length === 0) return [];
    const lines = await c.challanItems.find({ challanId: { $in: activeChIds } }).toArray();
    const grouped = new Map<
      string,
      {
        particulars: string;
        pack: string;
        qtyMilli: number;
        grossAmountPaise: number;
        discAmountPaise: number;
        taxableAmountPaise: number;
      }
    >();
    for (const l of lines) {
      const key = l.itemId ? String(l.itemId) : String(l.particulars).toUpperCase();
      const prev = grouped.get(key) ?? {
        particulars: String(l.particulars),
        pack: String(l.pack ?? ''),
        qtyMilli: 0,
        grossAmountPaise: 0,
        discAmountPaise: 0,
        taxableAmountPaise: 0,
      };
      prev.qtyMilli += Number(l.qtyMilli);
      prev.grossAmountPaise += Number(l.grossAmountPaise);
      prev.discAmountPaise += Number(l.discAmountPaise);
      prev.taxableAmountPaise += Number(l.taxableAmountPaise);
      grouped.set(key, prev);
    }
    return Array.from(grouped.values()).sort((a, b) => b.taxableAmountPaise - a.taxableAmountPaise);
  }

  async getStockReport() {
    const db = await this.ensureDb();
    const items = stripMany(await this.cols(db).items.find({ deletedAt: null }).sort({ name: 1 }).toArray());
    return items.map((it) => ({
      ...it,
      valuationPaise: Math.round((Number(it.stockMilli) * Number(it.defaultRatePaise)) / 1000),
      isLowStock: Number(it.stockMilli) <= Number(it.minStockMilli),
    }));
  }

  async getGstSummaryReport(range: DateRangeFilter) {
    const db = await this.ensureDb();
    const c = this.cols(db);
    const baseFilter: Record<string, unknown> = { deletedAt: null, status: 'CONFIRMED', isGst: true };
    if (range.from || range.to) {
      const bd: Record<string, string> = {};
      if (range.from) bd.$gte = range.from;
      if (range.to) bd.$lte = range.to;
      baseFilter.billDate = bd;
    }
    const [chIds, invIds] = await Promise.all([
      c.challans.find(baseFilter, { projection: { _id: 0, id: 1 } }).toArray(),
      c.invoices.find(baseFilter, { projection: { _id: 0, id: 1 } }).toArray(),
    ]);
    const [chLines, invLines] = await Promise.all([
      chIds.length ? c.challanItems.find({ challanId: { $in: chIds.map((x) => String(x.id)) } }).toArray() : Promise.resolve([]),
      invIds.length ? c.invoiceItems.find({ invoiceId: { $in: invIds.map((x) => String(x.id)) } }).toArray() : Promise.resolve([]),
    ]);

    const slabs = new Map<
      number,
      {
        gstPctBps: number;
        taxablePaise: number;
        cgstPaise: number;
        sgstPaise: number;
        igstPaise: number;
        totalTaxPaise: number;
      }
    >();
    for (const l of [...chLines, ...invLines]) {
      const bps = Number(l.gstPctBps);
      const slab = slabs.get(bps) ?? {
        gstPctBps: bps,
        taxablePaise: 0,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: 0,
        totalTaxPaise: 0,
      };
      const cgst = Number(l.cgstPaise);
      const sgst = Number(l.sgstPaise);
      const igst = Number(l.igstPaise);
      slab.taxablePaise += Number(l.taxableAmountPaise);
      slab.cgstPaise += cgst;
      slab.sgstPaise += sgst;
      slab.igstPaise += igst;
      slab.totalTaxPaise += cgst + sgst + igst;
      slabs.set(bps, slab);
    }
    return Array.from(slabs.values()).sort((a, b) => a.gstPctBps - b.gstPctBps);
  }

  // ---------- Backups (JSON Snapshot) ----------
  async listBackups(): Promise<{ backupDir: string | null; backups: BackupFileDTO[]; engine: 'mongodb' }> {
    const dir = getMongoBackupDir();
    fs.mkdirSync(dir, { recursive: true });
    const entries = fs.readdirSync(dir).filter((name) => MONGO_BACKUP_REGEX.test(name));
    const infos: BackupFileDTO[] = [];
    for (const name of entries) {
      try {
        const stat = fs.statSync(path.join(dir, name));
        if (stat.isFile()) {
          infos.push({ file: name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() });
        }
      } catch {
        // skip unreadable
      }
    }
    infos.sort((a, b) => {
      const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      return diff !== 0 ? diff : b.file.localeCompare(a.file);
    });
    return { backupDir: dir, backups: infos, engine: 'mongodb' };
  }

  async runBackup(reason: string, actor?: AuthActor): Promise<BackupRunDTO> {
    const db = await this.ensureDb();
    const dir = getMongoBackupDir();
    fs.mkdirSync(dir, { recursive: true });

    const c = this.cols(db);
    const snapshot = {
      engine: 'mongodb',
      dbName: this.connectedDbName,
      reason,
      createdAt: nowIso(),
      collections: {
        shop_settings: stripMany(await c.settings.find({}).toArray()),
        users: stripMany(await c.users.find({}).toArray()),
        parties: stripMany(await c.parties.find({}).toArray()),
        items: stripMany(await c.items.find({}).toArray()),
        bill_series: stripMany(await c.series.find({}).toArray()),
        invoices: stripMany(await c.invoices.find({}).toArray()),
        invoice_items: stripMany(await c.invoiceItems.find({}).toArray()),
        challans: stripMany(await c.challans.find({}).toArray()),
        challan_items: stripMany(await c.challanItems.find({}).toArray()),
        stock_ledger: stripMany(await c.stockLedger.find({}).toArray()),
        party_ledger: stripMany(await c.partyLedger.find({}).toArray()),
        payments: stripMany(await c.payments.find({}).toArray()),
        audit_logs: stripMany(await c.auditLogs.find({}).toArray()),
      },
    };

    const stamp = formatBackupTimestamp(new Date());
    let file = `backup-${stamp}.json`;
    let targetPath = path.join(dir, file);
    let suffix = 1;
    while (fs.existsSync(targetPath)) {
      file = `backup-${stamp}-${suffix}.json`;
      targetPath = path.join(dir, file);
      suffix += 1;
    }

    fs.writeFileSync(targetPath, JSON.stringify(snapshot, null, 2), 'utf8');
    const stat = fs.statSync(targetPath);

    // Prune old JSON backups
    const all = (await this.listBackups()).backups;
    for (const old of all.slice(MAX_BACKUPS_TO_KEEP)) {
      try {
        fs.unlinkSync(path.join(dir, old.file));
      } catch {
        // ignore
      }
    }

    let copiedTo: string | undefined;
    let copyWarning: string | undefined;
    try {
      const settings = await this.getSettingsInternal(db);
      const extraDir = String(settings.backupCopyDir ?? '').trim();
      if (extraDir) {
        fs.mkdirSync(extraDir, { recursive: true });
        const copyPath = path.join(extraDir, file);
        fs.copyFileSync(targetPath, copyPath);
        copiedTo = copyPath;
      }
    } catch (err) {
      copyWarning = `Extra copy failed: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (actor) {
      await this.recordAuditInternal(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'BACKUP',
        entityId: file,
        action: 'CREATE',
        after: { file, sizeBytes: stat.size, engine: 'mongodb', copiedTo: copiedTo ?? null },
      });
    }

    console.log(`[Backup][MongoDB] Created ${file} (${reason}, ${stat.size} bytes)`);
    return {
      file,
      sizeBytes: stat.size,
      createdAt: stat.mtime.toISOString(),
      copiedTo,
      copyWarning,
    };
  }

  resolveBackupFile(filename: string): string | null {
    if (!MONGO_BACKUP_REGEX.test(filename)) return null;
    const dir = getMongoBackupDir();
    const resolved = path.resolve(dir, filename);
    if (!resolved.startsWith(path.resolve(dir) + path.sep)) return null;
    if (!fs.existsSync(resolved)) return null;
    return resolved;
  }
}
