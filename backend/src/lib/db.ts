import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type DatabaseSync = DatabaseSyncType;

const { DatabaseSync: SqliteDatabaseSync } = process.getBuiltinModule(
  'node:sqlite'
) as typeof import('node:sqlite');

export function queryOne<T = Record<string, unknown>>(
  db: DatabaseSync,
  sql: string,
  ...params: unknown[]
): T | undefined {
  return db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
}

export function queryAll<T = Record<string, unknown>>(
  db: DatabaseSync,
  sql: string,
  ...params: unknown[]
): T[] {
  return db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
}

export function runSql(
  db: DatabaseSync,
  sql: string,
  ...params: unknown[]
) {
  return db.prepare(sql).run(...(params as SQLInputValue[]));
}

let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

export function resolveDbPath(): string {
  const raw = (process.env.DATABASE_URL || 'file:./data/balaji-billing.db').trim();
  if (raw === ':memory:' || raw === 'file::memory:') {
    return ':memory:';
  }
  const cleaned = raw.startsWith('file:') ? raw.slice(5) : raw;
  return path.isAbsolute(cleaned)
    ? cleaned
    : path.resolve(process.cwd(), cleaned);
}

export function getDataDir(): string | null {
  const dbPath = resolveDbPath();
  if (dbPath === ':memory:') return null;
  return path.dirname(dbPath);
}

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

export function getDb(): DatabaseSync {
  const dbPath = resolveDbPath();
  if (dbInstance && dbInstancePath === dbPath) return dbInstance;
  if (dbInstance) {
    closeDb();
  }

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new SqliteDatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  ensureSchema(db);
  dbInstance = db;
  dbInstancePath = dbPath;
  return db;
}

export function closeDb(): void {
  if (!dbInstance) return;
  try {
    if (dbInstancePath && dbInstancePath !== ':memory:') {
      dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    }
  } catch (err) {
    console.error('[DB Checkpoint Error]', err);
  }
  try {
    dbInstance.close();
  } finally {
    dbInstance = null;
    dbInstancePath = null;
  }
}

export function checkDbIntegrity(db: DatabaseSync = getDb()): { ok: boolean; result: string } {
  const rows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: string }>;
  const messages = rows.map((r) => String(r.integrity_check ?? '')).filter(Boolean);
  const result = messages.join('; ') || 'unknown';
  return { ok: result.toLowerCase() === 'ok', result };
}

/**
 * Runs a function inside a serialized SQLite BEGIN IMMEDIATE transaction (ACID).
 */
export function withTx<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function ensureSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ShopSettings (
      id TEXT PRIMARY KEY DEFAULT 'default',
      shopName TEXT NOT NULL DEFAULT 'SHRI BALAJI',
      addressLine1 TEXT NOT NULL DEFAULT 'Sahabganj, Main Market',
      addressLine2 TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT 'GORAKHPUR',
      stateName TEXT NOT NULL DEFAULT 'UTTAR PRADESH',
      stateCode TEXT NOT NULL DEFAULT '09',
      gstin TEXT NOT NULL DEFAULT '09XXXXX0000X1ZX',
      dlNo TEXT NOT NULL DEFAULT 'UP-GKP-20B/21B-0001',
      phone TEXT NOT NULL DEFAULT '',
      jurisdiction TEXT NOT NULL DEFAULT 'GORAKHPUR',
      challanPrefix TEXT NOT NULL DEFAULT 'A',
      invoicePrefix TEXT NOT NULL DEFAULT 'INV',
      defaultIsGst INTEGER NOT NULL DEFAULT 0,
      backupCopyDir TEXT NOT NULL DEFAULT '',
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS User (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'OPERATOR',
      isActive INTEGER NOT NULL DEFAULT 1,
      mustChangePassword INTEGER NOT NULL DEFAULT 0,
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS Party (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      gstin TEXT,
      dlNo TEXT,
      stateCode TEXT NOT NULL DEFAULT '09',
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      creditLimitPaise INTEGER NOT NULL DEFAULT 0,
      openingBalancePaise INTEGER NOT NULL DEFAULT 0,
      isActive INTEGER NOT NULL DEFAULT 1,
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_party_name ON Party(name);
    CREATE INDEX IF NOT EXISTS idx_party_deleted ON Party(deletedAt);

    CREATE TABLE IF NOT EXISTS Item (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      hsnCode TEXT,
      unit TEXT NOT NULL DEFAULT 'PCS',
      packSize TEXT NOT NULL DEFAULT '1',
      defaultRatePaise INTEGER NOT NULL DEFAULT 0,
      mrpPaise INTEGER NOT NULL DEFAULT 0,
      invRatePaise INTEGER NOT NULL DEFAULT 0,
      gstPctBps INTEGER NOT NULL DEFAULT 0,
      stockMilli INTEGER NOT NULL DEFAULT 0,
      minStockMilli INTEGER NOT NULL DEFAULT 0,
      isActive INTEGER NOT NULL DEFAULT 1,
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_item_name ON Item(name);
    CREATE INDEX IF NOT EXISTS idx_item_deleted ON Item(deletedAt);

    CREATE TABLE IF NOT EXISTS BillSeries (
      id TEXT PRIMARY KEY,
      docType TEXT NOT NULL,
      financialYear TEXT NOT NULL,
      prefix TEXT NOT NULL,
      nextSeq INTEGER NOT NULL DEFAULT 1,
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(docType, financialYear, prefix)
    );

    CREATE TABLE IF NOT EXISTS Invoice (
      id TEXT PRIMARY KEY,
      billNo TEXT NOT NULL,
      seriesSeq INTEGER NOT NULL,
      financialYear TEXT NOT NULL,
      billDate TEXT NOT NULL,
      billTime TEXT NOT NULL,
      partyId TEXT NOT NULL REFERENCES Party(id),
      partyNameSnapshot TEXT NOT NULL,
      partyGstinSnapshot TEXT,
      partyDlNoSnapshot TEXT,
      partyStateCodeSnapshot TEXT NOT NULL,
      partyAddressSnapshot TEXT NOT NULL DEFAULT '',
      isGst INTEGER NOT NULL DEFAULT 1,
      gstType TEXT NOT NULL DEFAULT 'CGST_SGST',
      subTotalPaise INTEGER NOT NULL,
      lineDiscountTotalPaise INTEGER NOT NULL DEFAULT 0,
      extraDiscountPaise INTEGER NOT NULL DEFAULT 0,
      totalDiscountPaise INTEGER NOT NULL DEFAULT 0,
      taxableTotalPaise INTEGER NOT NULL,
      cgstTotalPaise INTEGER NOT NULL DEFAULT 0,
      sgstTotalPaise INTEGER NOT NULL DEFAULT 0,
      igstTotalPaise INTEGER NOT NULL DEFAULT 0,
      crDrNotePaise INTEGER NOT NULL DEFAULT 0,
      roundOffPaise INTEGER NOT NULL DEFAULT 0,
      netTotalPaise INTEGER NOT NULL,
      amountInWords TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'CONFIRMED',
      createdById TEXT NOT NULL REFERENCES User(id),
      cancelledById TEXT REFERENCES User(id),
      cancelledAt TEXT,
      cancelReason TEXT,
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(billNo, financialYear)
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_date ON Invoice(billDate);
    CREATE INDEX IF NOT EXISTS idx_invoice_party ON Invoice(partyId);

    CREATE TABLE IF NOT EXISTS InvoiceItem (
      id TEXT PRIMARY KEY,
      invoiceId TEXT NOT NULL REFERENCES Invoice(id) ON DELETE CASCADE,
      lineOrder INTEGER NOT NULL,
      itemId TEXT REFERENCES Item(id),
      particulars TEXT NOT NULL,
      pack TEXT NOT NULL DEFAULT '',
      hsnCode TEXT,
      qtyMilli INTEGER NOT NULL,
      ratePaise INTEGER NOT NULL,
      grossAmountPaise INTEGER NOT NULL,
      discPctBps INTEGER NOT NULL DEFAULT 0,
      discAmountPaise INTEGER NOT NULL DEFAULT 0,
      taxableAmountPaise INTEGER NOT NULL,
      gstPctBps INTEGER NOT NULL DEFAULT 0,
      cgstPaise INTEGER NOT NULL DEFAULT 0,
      sgstPaise INTEGER NOT NULL DEFAULT 0,
      igstPaise INTEGER NOT NULL DEFAULT 0,
      lineTotalPaise INTEGER NOT NULL,
      mrpPaise INTEGER NOT NULL DEFAULT 0,
      invRatePaise INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_item_parent ON InvoiceItem(invoiceId);

    CREATE TABLE IF NOT EXISTS Challan (
      id TEXT PRIMARY KEY,
      billNo TEXT NOT NULL,
      seriesSeq INTEGER NOT NULL,
      financialYear TEXT NOT NULL,
      billDate TEXT NOT NULL,
      billTime TEXT NOT NULL,
      partyId TEXT NOT NULL REFERENCES Party(id),
      partyNameSnapshot TEXT NOT NULL,
      partyGstinSnapshot TEXT,
      partyDlNoSnapshot TEXT,
      partyStateCodeSnapshot TEXT NOT NULL,
      partyAddressSnapshot TEXT NOT NULL DEFAULT '',
      isGst INTEGER NOT NULL DEFAULT 0,
      gstType TEXT NOT NULL DEFAULT 'NONE',
      subTotalPaise INTEGER NOT NULL,
      lineDiscountTotalPaise INTEGER NOT NULL DEFAULT 0,
      extraDiscountPaise INTEGER NOT NULL DEFAULT 0,
      totalDiscountPaise INTEGER NOT NULL DEFAULT 0,
      taxableTotalPaise INTEGER NOT NULL,
      cgstTotalPaise INTEGER NOT NULL DEFAULT 0,
      sgstTotalPaise INTEGER NOT NULL DEFAULT 0,
      igstTotalPaise INTEGER NOT NULL DEFAULT 0,
      crDrNotePaise INTEGER NOT NULL DEFAULT 0,
      roundOffPaise INTEGER NOT NULL DEFAULT 0,
      netTotalPaise INTEGER NOT NULL,
      amountInWords TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'CONFIRMED',
      invoiceId TEXT REFERENCES Invoice(id),
      createdById TEXT NOT NULL REFERENCES User(id),
      cancelledById TEXT REFERENCES User(id),
      cancelledAt TEXT,
      cancelReason TEXT,
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(billNo, financialYear)
    );
    CREATE INDEX IF NOT EXISTS idx_challan_date ON Challan(billDate);
    CREATE INDEX IF NOT EXISTS idx_challan_party ON Challan(partyId);
    CREATE INDEX IF NOT EXISTS idx_challan_status ON Challan(status);

    CREATE TABLE IF NOT EXISTS ChallanItem (
      id TEXT PRIMARY KEY,
      challanId TEXT NOT NULL REFERENCES Challan(id) ON DELETE CASCADE,
      lineOrder INTEGER NOT NULL,
      itemId TEXT REFERENCES Item(id),
      particulars TEXT NOT NULL,
      pack TEXT NOT NULL DEFAULT '',
      hsnCode TEXT,
      qtyMilli INTEGER NOT NULL,
      ratePaise INTEGER NOT NULL,
      grossAmountPaise INTEGER NOT NULL,
      discPctBps INTEGER NOT NULL DEFAULT 0,
      discAmountPaise INTEGER NOT NULL DEFAULT 0,
      taxableAmountPaise INTEGER NOT NULL,
      gstPctBps INTEGER NOT NULL DEFAULT 0,
      cgstPaise INTEGER NOT NULL DEFAULT 0,
      sgstPaise INTEGER NOT NULL DEFAULT 0,
      igstPaise INTEGER NOT NULL DEFAULT 0,
      lineTotalPaise INTEGER NOT NULL,
      mrpPaise INTEGER NOT NULL DEFAULT 0,
      invRatePaise INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_challan_item_parent ON ChallanItem(challanId);

    CREATE TABLE IF NOT EXISTS StockLedger (
      id TEXT PRIMARY KEY,
      itemId TEXT NOT NULL REFERENCES Item(id),
      txType TEXT NOT NULL,
      qtyDeltaMilli INTEGER NOT NULL,
      balanceAfterMilli INTEGER NOT NULL,
      refType TEXT,
      refId TEXT,
      refNo TEXT,
      remarks TEXT NOT NULL DEFAULT '',
      createdById TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_stock_ledger_item ON StockLedger(itemId, createdAt);

    CREATE TABLE IF NOT EXISTS PartyLedger (
      id TEXT PRIMARY KEY,
      partyId TEXT NOT NULL REFERENCES Party(id),
      txDate TEXT NOT NULL,
      txType TEXT NOT NULL,
      debitPaise INTEGER NOT NULL DEFAULT 0,
      creditPaise INTEGER NOT NULL DEFAULT 0,
      refType TEXT,
      refId TEXT,
      refNo TEXT,
      remarks TEXT NOT NULL DEFAULT '',
      createdById TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_party_ledger_party ON PartyLedger(partyId, txDate, createdAt);

    CREATE TABLE IF NOT EXISTS Payment (
      id TEXT PRIMARY KEY,
      voucherNo TEXT NOT NULL UNIQUE,
      partyId TEXT NOT NULL REFERENCES Party(id),
      paymentDate TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'RECEIPT',
      mode TEXT NOT NULL DEFAULT 'CASH',
      amountPaise INTEGER NOT NULL,
      referenceNo TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'CONFIRMED',
      createdById TEXT NOT NULL REFERENCES User(id),
      deletedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_payment_party ON Payment(partyId, paymentDate);

    CREATE TABLE IF NOT EXISTS AuditLog (
      id TEXT PRIMARY KEY,
      userId TEXT REFERENCES User(id),
      username TEXT NOT NULL,
      entityType TEXT NOT NULL,
      entityId TEXT NOT NULL,
      action TEXT NOT NULL,
      beforeJson TEXT,
      afterJson TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON AuditLog(entityType, entityId);

    CREATE TABLE IF NOT EXISTS IdempotencyKey (
      key TEXT NOT NULL,
      userId TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      statusCode INTEGER NOT NULL,
      responseJson TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (key, userId, method, path)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_created ON IdempotencyKey(createdAt);
  `);

  ensureColumn(db, 'User', 'mustChangePassword', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'ShopSettings', 'backupCopyDir', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'Challan', 'extraDiscountPctBps', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'Invoice', 'extraDiscountPctBps', 'INTEGER NOT NULL DEFAULT 0');
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
