import { getFinancialYear } from '@balaji/shared';
import type { PrintableDocumentData } from '../services/print.service';
import {
  cancelChallanTx,
  convertChallansToInvoiceTx,
  createChallanTx,
  deleteChallanTx,
  deleteInvoiceTx,
  getOrCreateShopSettings,
  mergeChallansTx,
  updateChallanTx,
  updateInvoiceTx,
} from '../services/billing.service';
import { adjustItemStock, appendPartyLedger, getPartyOutstandingPaise } from '../services/stock-ledger.service';
import { recordAuditLog } from './audit';
import {
  createBackup,
  getBackupsDir,
  listBackups,
  resolveSafeBackupFilePath,
  runStartupBackupAndIntegrityCheck,
} from './backup';
import { checkDbIntegrity, closeDb, getDataDir, getDb, newId, queryAll, queryOne, withTx } from './db';
import { runIdempotentTx } from './idempotency';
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
import { ensureSqliteSeeded } from './seed';

function mapUserRow(row: Record<string, unknown>): UserRecord {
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

export class SqliteDataStore implements IDataStore {
  readonly engine = 'sqlite' as const;

  async init(): Promise<void> {
    getDb();
  }

  async close(): Promise<void> {
    closeDb();
  }

  async ensureSeeded(): Promise<void> {
    await ensureSqliteSeeded();
  }

  async runStartupChecks(): Promise<void> {
    runStartupBackupAndIntegrityCheck();
  }

  async runShutdownBackup(): Promise<void> {
    if (getDataDir()) {
      createBackup('shutdown');
    }
  }

  async healthCheck() {
    const res = checkDbIntegrity(getDb());
    return {
      ok: res.ok,
      database: 'sqlite' as const,
      dbLabel: 'SQLite',
      details: res.result,
    };
  }

  // ---------- Auth & Users ----------
  async countUsers(): Promise<number> {
    const row = queryOne<{ cnt: number }>(getDb(), 'SELECT COUNT(*) AS cnt FROM User');
    return Number(row?.cnt ?? 0);
  }

  async completeInitialSetup(input: InitialSetupPayload) {
    return withTx((tx) => {
      const check = queryOne<{ cnt: number }>(tx, 'SELECT COUNT(*) AS cnt FROM User');
      if (check && Number(check.cnt) > 0) {
        throw Object.assign(new Error('Setup has already been completed'), { status: 409 });
      }

      const s = input.shop;
      tx.prepare(
        `INSERT INTO ShopSettings (
          id, shopName, addressLine1, addressLine2, city, stateName, stateCode,
          gstin, dlNo, phone, jurisdiction, challanPrefix, invoicePrefix, defaultIsGst, backupCopyDir, updatedAt
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET
          shopName = excluded.shopName,
          addressLine1 = excluded.addressLine1,
          addressLine2 = excluded.addressLine2,
          city = excluded.city,
          stateName = excluded.stateName,
          stateCode = excluded.stateCode,
          gstin = excluded.gstin,
          dlNo = excluded.dlNo,
          phone = excluded.phone,
          jurisdiction = excluded.jurisdiction,
          challanPrefix = excluded.challanPrefix,
          invoicePrefix = excluded.invoicePrefix,
          defaultIsGst = excluded.defaultIsGst,
          backupCopyDir = excluded.backupCopyDir,
          updatedAt = datetime('now')`
      ).run(
        s.shopName.trim(),
        s.addressLine1.trim(),
        s.addressLine2.trim(),
        s.city.trim(),
        s.stateName.trim(),
        s.stateCode.trim().padStart(2, '0'),
        s.gstin.trim(),
        s.dlNo.trim(),
        s.phone.trim(),
        s.jurisdiction.trim(),
        s.challanPrefix.trim(),
        s.invoicePrefix.trim(),
        s.defaultIsGst ? 1 : 0,
        (s.backupCopyDir ?? '').trim()
      );

      const ownerId = newId();
      const username = input.owner.username.trim().toLowerCase();
      tx.prepare(
        `INSERT INTO User (id, username, name, passwordHash, role, isActive, mustChangePassword)
         VALUES (?, ?, ?, ?, 'OWNER', 1, 0)`
      ).run(ownerId, username, input.owner.name.trim(), input.owner.passwordHash);

      const fy = getFinancialYear(new Date());
      tx.prepare(
        `INSERT OR IGNORE INTO BillSeries (id, docType, financialYear, prefix, nextSeq)
         VALUES (?, 'CHALLAN', ?, ?, 1)`
      ).run(newId(), fy, s.challanPrefix.trim());
      tx.prepare(
        `INSERT OR IGNORE INTO BillSeries (id, docType, financialYear, prefix, nextSeq)
         VALUES (?, 'INVOICE', ?, ?, 1)`
      ).run(newId(), fy, s.invoicePrefix.trim());

      const userRow = queryOne<Record<string, unknown>>(
        tx,
        'SELECT id, username, name, role, isActive, mustChangePassword, createdAt FROM User WHERE id = ?',
        ownerId
      )!;
      const user: UserDTO = {
        id: String(userRow.id),
        username: String(userRow.username),
        name: String(userRow.name),
        role: String(userRow.role) as UserDTO['role'],
        isActive: Boolean(userRow.isActive),
        mustChangePassword: Boolean(userRow.mustChangePassword),
        createdAt: String(userRow.createdAt ?? ''),
      };
      const settings = getOrCreateShopSettings(tx);

      recordAuditLog(tx, {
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
    const row = queryOne<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM User WHERE username = ?',
      username.trim().toLowerCase()
    );
    return row ? mapUserRow(row) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const row = queryOne<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM User WHERE id = ?',
      id
    );
    return row ? mapUserRow(row) : null;
  }

  async listUsers(): Promise<UserDTO[]> {
    return queryAll<Record<string, unknown>>(
      getDb(),
      'SELECT id, username, name, role, isActive, mustChangePassword, createdAt FROM User WHERE deletedAt IS NULL ORDER BY createdAt ASC'
    ).map((u) => ({
      id: String(u.id),
      username: String(u.username),
      name: String(u.name),
      role: String(u.role) as UserDTO['role'],
      isActive: Boolean(u.isActive),
      mustChangePassword: Boolean(u.mustChangePassword),
      createdAt: String(u.createdAt ?? ''),
    }));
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
    return withTx((tx) => {
      const id = newId();
      tx.prepare(
        'INSERT INTO User (id, username, name, passwordHash, role, mustChangePassword) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        id,
        input.username.trim().toLowerCase(),
        input.name.trim(),
        input.passwordHash,
        input.role,
        input.mustChangePassword ? 1 : 0
      );
      const u = queryOne<Record<string, unknown>>(
        tx,
        'SELECT id, username, name, role, isActive, mustChangePassword, createdAt FROM User WHERE id = ?',
        id
      )!;
      const dto: UserDTO = {
        id: String(u.id),
        username: String(u.username),
        name: String(u.name),
        role: String(u.role) as UserDTO['role'],
        isActive: Boolean(u.isActive),
        mustChangePassword: Boolean(u.mustChangePassword),
        createdAt: String(u.createdAt ?? ''),
      };
      recordAuditLog(tx, {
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
    return withTx((tx) => {
      const existing = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM User WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!existing) throw Object.assign(new Error('User not found'), { status: 404 });

      const nextRole = patch.role !== undefined ? patch.role : String(existing.role);
      const nextIsActive = patch.isActive !== undefined ? patch.isActive : Boolean(existing.isActive);

      if (String(existing.role) === 'OWNER' && Boolean(existing.isActive)) {
        if (nextRole !== 'OWNER' || !nextIsActive) {
          const otherOwners = queryOne<{ cnt: number }>(
            tx,
            "SELECT COUNT(*) AS cnt FROM User WHERE role = 'OWNER' AND isActive = 1 AND deletedAt IS NULL AND id != ?",
            id
          );
          if (!otherOwners || Number(otherOwners.cnt) === 0) {
            throw Object.assign(
              new Error('Cannot deactivate or demote the last active owner'),
              { status: 400 }
            );
          }
        }
      }

      const nextMustChange =
        patch.mustChangePassword !== undefined
          ? patch.mustChangePassword
            ? 1
            : 0
          : Number(existing.mustChangePassword ?? 0);

      tx.prepare(
        `UPDATE User
         SET name = ?, role = ?, isActive = ?, passwordHash = ?, mustChangePassword = ?, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(
        patch.name !== undefined ? patch.name.trim() : String(existing.name),
        nextRole,
        nextIsActive ? 1 : 0,
        patch.passwordHash ?? String(existing.passwordHash),
        nextMustChange,
        id
      );

      const u = queryOne<Record<string, unknown>>(
        tx,
        'SELECT id, username, name, role, isActive, mustChangePassword FROM User WHERE id = ?',
        id
      )!;
      const dto: UserDTO = {
        id: String(u.id),
        username: String(u.username),
        name: String(u.name),
        role: String(u.role) as UserDTO['role'],
        isActive: Boolean(u.isActive),
        mustChangePassword: Boolean(u.mustChangePassword),
      };
      recordAuditLog(tx, {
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
    return withTx((tx) => {
      tx.prepare(
        `UPDATE User
         SET passwordHash = ?, mustChangePassword = 0, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(newPasswordHash, userId);

      const u = queryOne<Record<string, unknown>>(
        tx,
        'SELECT id, username, name, role, isActive, mustChangePassword FROM User WHERE id = ?',
        userId
      )!;
      recordAuditLog(tx, {
        userId,
        username,
        entityType: 'USER',
        entityId: userId,
        action: 'UPDATE',
        after: { passwordChanged: true },
      });
      return {
        id: String(u.id),
        username: String(u.username),
        name: String(u.name),
        role: String(u.role) as UserDTO['role'],
        isActive: Boolean(u.isActive),
        mustChangePassword: Boolean(u.mustChangePassword),
      };
    });
  }

  // ---------- Settings & BillSeries ----------
  async getOrCreateSettings() {
    return withTx((tx) => getOrCreateShopSettings(tx));
  }

  async updateSettings(input: Omit<import('@balaji/shared').ShopSettingsDTO, 'id'>, actor: AuthActor) {
    return withTx((tx) => {
      const before = getOrCreateShopSettings(tx);
      tx.prepare(
        `UPDATE ShopSettings
         SET shopName = ?, addressLine1 = ?, addressLine2 = ?, city = ?, stateName = ?, stateCode = ?,
             gstin = ?, dlNo = ?, phone = ?, jurisdiction = ?, challanPrefix = ?, invoicePrefix = ?,
             defaultIsGst = ?, backupCopyDir = ?, updatedAt = datetime('now')
         WHERE id = 'default'`
      ).run(
        input.shopName,
        input.addressLine1,
        input.addressLine2,
        input.city,
        input.stateName,
        input.stateCode,
        input.gstin,
        input.dlNo,
        input.phone,
        input.jurisdiction,
        input.challanPrefix,
        input.invoicePrefix,
        input.defaultIsGst ? 1 : 0,
        (input.backupCopyDir ?? '').trim()
      );
      const after = getOrCreateShopSettings(tx);
      recordAuditLog(tx, {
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
    return queryAll<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM BillSeries ORDER BY financialYear DESC, docType ASC'
    );
  }

  async createSeries(
    input: { docType: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ) {
    return withTx((tx) => {
      const id = newId();
      tx.prepare(
        `INSERT INTO BillSeries (id, docType, financialYear, prefix, nextSeq)
         VALUES (?, ?, ?, ?, ?)`
      ).run(id, input.docType, input.financialYear, input.prefix, input.nextSeq);

      if (input.financialYear === getFinancialYear(new Date())) {
        const col = input.docType === 'INVOICE' ? 'invoicePrefix' : 'challanPrefix';
        tx.prepare(
          `UPDATE ShopSettings SET ${col} = ?, updatedAt = datetime('now') WHERE id = 'default'`
        ).run(input.prefix);
      }

      const row = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM BillSeries WHERE id = ?', id)!;
      recordAuditLog(tx, {
        userId: actor.id,
        username: actor.username,
        entityType: 'BILL_SERIES',
        entityId: id,
        action: 'CREATE',
        after: row,
      });
      return row;
    });
  }

  async updateSeries(
    id: string,
    input: { docType?: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ) {
    return withTx((tx) => {
      const before = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM BillSeries WHERE id = ?', id);
      if (!before) throw Object.assign(new Error('Bill series not found'), { status: 404 });

      const nextDocType = input.docType ?? String(before.docType);
      tx.prepare(
        `UPDATE BillSeries
         SET docType = ?, financialYear = ?, prefix = ?, nextSeq = ?, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(nextDocType, input.financialYear, input.prefix, input.nextSeq, id);

      if (input.financialYear === getFinancialYear(new Date())) {
        const col = nextDocType === 'INVOICE' ? 'invoicePrefix' : 'challanPrefix';
        tx.prepare(
          `UPDATE ShopSettings SET ${col} = ?, updatedAt = datetime('now') WHERE id = 'default'`
        ).run(input.prefix);
      }

      const after = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM BillSeries WHERE id = ?', id)!;
      recordAuditLog(tx, {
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
    withTx((tx) => {
      recordAuditLog(tx, entry);
    });
  }

  async listAuditLogs(entityType?: string) {
    const db = getDb();
    return entityType
      ? queryAll<Record<string, unknown>>(
          db,
          'SELECT * FROM AuditLog WHERE entityType = ? ORDER BY createdAt DESC LIMIT 200',
          entityType
        )
      : queryAll<Record<string, unknown>>(db, 'SELECT * FROM AuditLog ORDER BY createdAt DESC LIMIT 200');
  }

  // ---------- Parties & Ledger ----------
  async listParties(q?: string) {
    const db = getDb();
    const trimmed = q?.trim() || '';
    const parties = trimmed
      ? queryAll<Record<string, unknown>>(
          db,
          `SELECT * FROM Party
           WHERE deletedAt IS NULL AND (name LIKE ? OR phone LIKE ? OR gstin LIKE ?)
           ORDER BY name ASC`,
          `%${trimmed}%`,
          `%${trimmed}%`,
          `%${trimmed}%`
        )
      : queryAll<Record<string, unknown>>(
          db,
          'SELECT * FROM Party WHERE deletedAt IS NULL ORDER BY name ASC'
        );

    const sums = queryAll<{ partyId: string; net: number }>(
      db,
      'SELECT partyId, COALESCE(SUM(debitPaise), 0) - COALESCE(SUM(creditPaise), 0) AS net FROM PartyLedger GROUP BY partyId'
    );
    const sumMap = new Map(sums.map((s) => [s.partyId, Number(s.net)]));

    return parties.map((p) => ({
      ...p,
      isActive: Boolean(p.isActive),
      currentBalancePaise: Number(p.openingBalancePaise) + (sumMap.get(String(p.id)) ?? 0),
    }));
  }

  async getPartyDetail(id: string) {
    const db = getDb();
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!party) return null;
    const currentBalancePaise = getPartyOutstandingPaise(db, String(party.id));
    return { ...party, isActive: Boolean(party.isActive), currentBalancePaise };
  }

  async getPartyLedger(id: string, range: DateRangeFilter) {
    const db = getDb();
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!party) return null;

    let openingPaise = Number(party.openingBalancePaise);
    if (range.from) {
      const prior = queryOne<{ net: number }>(
        db,
        'SELECT COALESCE(SUM(debitPaise), 0) - COALESCE(SUM(creditPaise), 0) AS net FROM PartyLedger WHERE partyId = ? AND txDate < ?',
        String(party.id),
        range.from
      );
      openingPaise += Number(prior?.net ?? 0);
    }

    const conditions = ['partyId = ?'];
    const params: unknown[] = [String(party.id)];
    if (range.from) {
      conditions.push('txDate >= ?');
      params.push(range.from);
    }
    if (range.to) {
      conditions.push('txDate <= ?');
      params.push(range.to);
    }

    const entries = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM PartyLedger WHERE ${conditions.join(' AND ')} ORDER BY txDate ASC, createdAt ASC`,
      ...params
    );

    let running = openingPaise;
    const rows = entries.map((e) => {
      running += Number(e.debitPaise) - Number(e.creditPaise);
      return { ...e, runningBalancePaise: running };
    });

    return { party, openingPaise, closingPaise: running, entries: rows };
  }

  async createParty(input: PartyInput, actor: AuthActor) {
    return withTx((tx) => {
      const id = newId();
      tx.prepare(
        `INSERT INTO Party (id, name, gstin, dlNo, stateCode, address, phone, creditLimitPaise, openingBalancePaise)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.name.trim(),
        input.gstin?.trim() || null,
        input.dlNo?.trim() || null,
        input.stateCode.padStart(2, '0'),
        input.address.trim(),
        input.phone.trim(),
        input.creditLimitPaise,
        input.openingBalancePaise
      );
      const p = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Party WHERE id = ?', id)!;
      recordAuditLog(tx, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PARTY',
        entityId: id,
        action: 'CREATE',
        after: p,
      });
      return p;
    });
  }

  async updateParty(id: string, input: PartyInput, actor: AuthActor) {
    return withTx((tx) => {
      const before = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!before) throw Object.assign(new Error('Party not found'), { status: 404 });

      tx.prepare(
        `UPDATE Party
         SET name = ?, gstin = ?, dlNo = ?, stateCode = ?, address = ?, phone = ?,
             creditLimitPaise = ?, openingBalancePaise = ?, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(
        input.name.trim(),
        input.gstin?.trim() || null,
        input.dlNo?.trim() || null,
        input.stateCode.padStart(2, '0'),
        input.address.trim(),
        input.phone.trim(),
        input.creditLimitPaise,
        input.openingBalancePaise,
        id
      );

      const after = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Party WHERE id = ?', id)!;
      recordAuditLog(tx, {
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
    withTx((tx) => {
      const before = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!before) throw Object.assign(new Error('Party not found'), { status: 404 });

      tx.prepare(
        "UPDATE Party SET deletedAt = datetime('now'), isActive = 0, updatedAt = datetime('now') WHERE id = ?"
      ).run(id);
      recordAuditLog(tx, {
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
    const db = getDb();
    const trimmed = q?.trim() || '';
    const items = trimmed
      ? queryAll<Record<string, unknown>>(
          db,
          `SELECT * FROM Item WHERE deletedAt IS NULL AND (name LIKE ? OR hsnCode LIKE ?) ORDER BY name ASC`,
          `%${trimmed}%`,
          `%${trimmed}%`
        )
      : queryAll<Record<string, unknown>>(
          db,
          'SELECT * FROM Item WHERE deletedAt IS NULL ORDER BY name ASC'
        );
    return items.map((i) => ({ ...i, isActive: Boolean(i.isActive) }));
  }

  async getItemById(id: string) {
    const item = queryOne<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM Item WHERE id = ? AND deletedAt IS NULL',
      id
    );
    return item ? { ...item, isActive: Boolean(item.isActive) } : null;
  }

  async getItemStockLedger(itemId: string) {
    return queryAll<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM StockLedger WHERE itemId = ? ORDER BY createdAt DESC LIMIT 200',
      itemId
    );
  }

  async createItem(input: ItemInput, actor: AuthActor) {
    return withTx((tx) => {
      const id = newId();
      tx.prepare(
        `INSERT INTO Item (id, name, hsnCode, unit, packSize, defaultRatePaise, mrpPaise, invRatePaise, gstPctBps, stockMilli, minStockMilli)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.name.trim(),
        input.hsnCode?.trim() || null,
        input.unit.trim().toUpperCase(),
        input.packSize.trim(),
        input.defaultRatePaise,
        input.mrpPaise,
        input.invRatePaise,
        input.gstPctBps,
        input.stockMilli,
        input.minStockMilli
      );
      if (input.stockMilli !== 0) {
        tx.prepare(
          `INSERT INTO StockLedger (id, itemId, txType, qtyDeltaMilli, balanceAfterMilli, remarks, createdById)
           VALUES (?, ?, 'OPENING', ?, ?, 'Opening stock', ?)`
        ).run(newId(), id, input.stockMilli, input.stockMilli, actor.id);
      }
      const item = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Item WHERE id = ?', id)!;
      recordAuditLog(tx, {
        userId: actor.id,
        username: actor.username,
        entityType: 'ITEM',
        entityId: id,
        action: 'CREATE',
        after: item,
      });
      return item;
    });
  }

  async updateItem(id: string, input: Omit<ItemInput, 'stockMilli'>, actor: AuthActor) {
    return withTx((tx) => {
      const before = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Item WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!before) throw Object.assign(new Error('Item not found'), { status: 404 });

      tx.prepare(
        `UPDATE Item
         SET name = ?, hsnCode = ?, unit = ?, packSize = ?, defaultRatePaise = ?,
             mrpPaise = ?, invRatePaise = ?, gstPctBps = ?, minStockMilli = ?, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(
        input.name.trim(),
        input.hsnCode?.trim() || null,
        input.unit.trim().toUpperCase(),
        input.packSize.trim(),
        input.defaultRatePaise,
        input.mrpPaise,
        input.invRatePaise,
        input.gstPctBps,
        input.minStockMilli,
        id
      );

      const after = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Item WHERE id = ?', id)!;
      recordAuditLog(tx, {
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
    withTx((tx) => {
      const before = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Item WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!before) throw Object.assign(new Error('Item not found'), { status: 404 });

      tx.prepare(
        "UPDATE Item SET deletedAt = datetime('now'), isActive = 0, updatedAt = datetime('now') WHERE id = ?"
      ).run(id);
      recordAuditLog(tx, {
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
    const db = getDb();
    const rows = itemId
      ? queryAll<Record<string, unknown>>(
          db,
          `SELECT sl.*, i.name AS itemName, i.unit AS itemUnit, i.packSize AS itemPackSize
           FROM StockLedger sl JOIN Item i ON i.id = sl.itemId
           WHERE sl.itemId = ?
           ORDER BY sl.createdAt DESC LIMIT 300`,
          itemId
        )
      : queryAll<Record<string, unknown>>(
          db,
          `SELECT sl.*, i.name AS itemName, i.unit AS itemUnit, i.packSize AS itemPackSize
           FROM StockLedger sl JOIN Item i ON i.id = sl.itemId
           ORDER BY sl.createdAt DESC LIMIT 300`
        );

    return rows.map((r) => ({
      ...r,
      item: {
        id: r.itemId,
        name: r.itemName,
        unit: r.itemUnit,
        packSize: r.itemPackSize,
      },
    }));
  }

  async adjustStock(
    input: { itemId: string; txType: 'OPENING' | 'IN' | 'OUT' | 'ADJUSTMENT' | 'CANCEL_REVERSAL'; qtyDeltaMilli: number; remarks: string },
    actor: AuthActor
  ) {
    return withTx((tx) => {
      const nextStock = adjustItemStock(tx, {
        itemId: input.itemId,
        qtyDeltaMilli: input.qtyDeltaMilli,
        txType: input.txType,
        refType: 'MANUAL',
        remarks: input.remarks,
        createdById: actor.id,
      });
      recordAuditLog(tx, {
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
    const db = getDb();
    const where: string[] = ['c.deletedAt IS NULL'];
    const params: unknown[] = [];
    if (filters.partyId) {
      where.push('c.partyId = ?');
      params.push(filters.partyId);
    }
    if (filters.status) {
      where.push('c.status = ?');
      params.push(filters.status);
    } else if (filters.excludeCancelled) {
      where.push("c.status != 'CANCELLED'");
    }
    if (filters.from) {
      where.push('c.billDate >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      where.push('c.billDate <= ?');
      params.push(filters.to);
    }
    if (filters.q) {
      where.push('(c.billNo LIKE ? OR c.partyNameSnapshot LIKE ?)');
      params.push(`%${filters.q}%`, `%${filters.q}%`);
    }

    const challans = queryAll<Record<string, unknown>>(
      db,
      `SELECT c.*, i.billNo AS invoiceBillNo
       FROM Challan c
       LEFT JOIN Invoice i ON i.id = c.invoiceId
       WHERE ${where.join(' AND ')}
       ORDER BY c.billDate DESC, c.createdAt DESC
       LIMIT 200`,
      ...params
    );

    const itemStmt = db.prepare('SELECT id FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC');
    return challans.map((c) => ({
      ...c,
      isGst: Boolean(c.isGst),
      invoice: c.invoiceId ? { id: c.invoiceId, billNo: c.invoiceBillNo } : null,
      items: itemStmt.all(String(c.id)),
    }));
  }

  async getChallanDetail(id: string) {
    const db = getDb();
    const challan = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!challan) return null;
    const items = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
      id
    );
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ?',
      String(challan.partyId)
    );
    const invoice = challan.invoiceId
      ? queryOne<Record<string, unknown>>(db, 'SELECT id, billNo FROM Invoice WHERE id = ?', String(challan.invoiceId))
      : null;

    return { ...challan, isGst: Boolean(challan.isGst), items, party, invoice };
  }

  async createChallan(input: CreateChallanPayload, actor: AuthActor, idempotencyKey: string | null) {
    return createChallanTx(input, actor, idempotencyKey) as Record<string, unknown>;
  }

  async mergeChallans(input: MergeChallansPayload, actor: AuthActor, idempotencyKey: string | null) {
    return mergeChallansTx(input, actor, idempotencyKey) as Record<string, unknown>;
  }

  async updateChallan(id: string, input: UpdateChallanPayload, actor: AuthActor) {
    return updateChallanTx(id, input, actor) as Record<string, unknown>;
  }

  async cancelChallan(id: string, reason: string, actor: AuthActor) {
    return cancelChallanTx(id, reason, actor) as Record<string, unknown>;
  }

  async deleteChallan(id: string, actor: AuthActor) {
    return deleteChallanTx(id, actor) as { ok: true };
  }

  async loadPrintableChallan(id: string): Promise<PrintableDocumentData> {
    const db = getDb();
    const challan = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!challan) throw Object.assign(new Error('Challan not found'), { status: 404 });
    const items = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
      id
    );
    const settings = getOrCreateShopSettings(db);
    return mapPrintableDoc('CHALLAN', challan, items, settings);
  }

  // ---------- Invoices ----------
  async listInvoices(filters: { q?: string; excludeCancelled?: boolean; from?: string; to?: string }) {
    const db = getDb();
    const where: string[] = ['deletedAt IS NULL'];
    const params: unknown[] = [];
    if (filters.excludeCancelled) {
      where.push("status != 'CANCELLED'");
    }
    if (filters.from) {
      where.push('billDate >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      where.push('billDate <= ?');
      params.push(filters.to);
    }
    if (filters.q) {
      where.push('(billNo LIKE ? OR partyNameSnapshot LIKE ?)');
      params.push(`%${filters.q}%`, `%${filters.q}%`);
    }
    const invoices = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM Invoice WHERE ${where.join(' AND ')} ORDER BY billDate DESC, createdAt DESC LIMIT 200`,
      ...params
    );
    const itemStmt = db.prepare('SELECT id FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC');
    const challanStmt = db.prepare('SELECT id, billNo FROM Challan WHERE invoiceId = ?');
    return invoices.map((inv) => ({
      ...inv,
      isGst: Boolean(inv.isGst),
      items: itemStmt.all(String(inv.id)),
      challans: challanStmt.all(String(inv.id)),
    }));
  }

  async getInvoiceDetail(id: string) {
    const db = getDb();
    const invoice = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Invoice WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!invoice) return null;
    const items = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC',
      id
    );
    const challans = queryAll<Record<string, unknown>>(
      db,
      'SELECT id, billNo, billDate FROM Challan WHERE invoiceId = ?',
      id
    );
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ?',
      String(invoice.partyId)
    );
    return { ...invoice, isGst: Boolean(invoice.isGst), items, challans, party };
  }

  async convertChallansToInvoice(
    input: ConvertInvoicePayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ) {
    return convertChallansToInvoiceTx(input, actor, idempotencyKey) as Record<string, unknown>;
  }

  async updateInvoice(id: string, input: UpdateChallanPayload, actor: AuthActor) {
    return updateInvoiceTx(id, input, actor) as Record<string, unknown>;
  }

  async cancelInvoice(id: string, reason: string, actor: AuthActor) {
    return withTx((tx) => {
      const inv = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Invoice WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
      if (inv.status === 'CANCELLED') {
        throw Object.assign(new Error('Invoice already cancelled'), { status: 400 });
      }
      const challans = queryAll<Record<string, unknown>>(
        tx,
        'SELECT * FROM Challan WHERE invoiceId = ?',
        id
      );
      tx.prepare(
        `UPDATE Invoice
         SET status = 'CANCELLED', cancelledById = ?, cancelledAt = datetime('now'), cancelReason = ?, updatedAt = datetime('now')
         WHERE id = ?`
      ).run(actor.id, reason, id);

      const editAdjustments = queryAll<{ itemId: string; netDelta: number }>(
        tx,
        "SELECT itemId, COALESCE(SUM(qtyDeltaMilli), 0) AS netDelta FROM StockLedger WHERE refType = 'INVOICE_EDIT' AND refId = ? GROUP BY itemId",
        id
      );
      for (const adj of editAdjustments) {
        if (adj.itemId && Number(adj.netDelta) !== 0) {
          adjustItemStock(tx, {
            itemId: String(adj.itemId),
            qtyDeltaMilli: -Number(adj.netDelta),
            txType: 'CANCEL_REVERSAL',
            refType: 'INVOICE',
            refId: id,
            refNo: String(inv.billNo),
            remarks: `Reversed invoice edit stock delta on cancel of ${String(inv.billNo)}`,
            createdById: actor.id,
          });
        }
      }

      appendPartyLedger(tx, {
        partyId: String(inv.partyId),
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: Number(inv.netTotalPaise),
        refType: 'INVOICE',
        refId: id,
        refNo: String(inv.billNo),
        remarks: `Cancelled Invoice ${String(inv.billNo)}: ${reason}`,
        createdById: actor.id,
      });

      for (const ch of challans) {
        tx.prepare(
          "UPDATE Challan SET status = 'CONFIRMED', invoiceId = NULL, updatedAt = datetime('now') WHERE id = ?"
        ).run(String(ch.id));
        appendPartyLedger(tx, {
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

      recordAuditLog(tx, {
        userId: actor.id,
        username: actor.username,
        entityType: 'INVOICE',
        entityId: id,
        action: 'CANCEL',
        before: { status: inv.status },
        after: { status: 'CANCELLED', cancelReason: reason },
      });

      return queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Invoice WHERE id = ?', id)!;
    });
  }

  async deleteInvoice(id: string, actor: AuthActor) {
    return deleteInvoiceTx(id, actor) as { ok: true };
  }

  async loadPrintableInvoice(id: string): Promise<PrintableDocumentData> {
    const db = getDb();
    const invoice = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Invoice WHERE id = ? AND deletedAt IS NULL',
      id
    );
    if (!invoice) throw Object.assign(new Error('Invoice not found'), { status: 404 });
    const items = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC',
      id
    );
    const settings = getOrCreateShopSettings(db);
    return mapPrintableDoc('INVOICE', invoice, items, settings);
  }

  // ---------- Payments ----------
  async listPayments(filters: { partyId?: string; from?: string; to?: string }) {
    const db = getDb();
    const where: string[] = ['p.deletedAt IS NULL'];
    const params: unknown[] = [];
    if (filters.partyId) {
      where.push('p.partyId = ?');
      params.push(filters.partyId);
    }
    if (filters.from) {
      where.push('p.paymentDate >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      where.push('p.paymentDate <= ?');
      params.push(filters.to);
    }
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT p.*, pt.name AS partyName
       FROM Payment p JOIN Party pt ON pt.id = p.partyId
       WHERE ${where.join(' AND ')}
       ORDER BY p.paymentDate DESC, p.createdAt DESC LIMIT 200`,
      ...params
    );
    return rows.map((r) => ({ ...r, party: { id: r.partyId, name: r.partyName } }));
  }

  async createPayment(input: CreatePaymentPayload, actor: AuthActor, idempotencyKey: string | null) {
    return runIdempotentTx(
      {
        key: idempotencyKey,
        userId: actor.id,
        method: 'POST',
        path: '/api/payments',
        statusCode: 201,
      },
      (tx) => {
        const party = queryOne<{ id: string; name: string }>(
          tx,
          'SELECT id, name FROM Party WHERE id = ? AND deletedAt IS NULL',
          input.partyId
        );
        if (!party) throw Object.assign(new Error('Party not found'), { status: 404 });

        const countRow = queryOne<{ cnt: number }>(tx, 'SELECT COUNT(*) AS cnt FROM Payment');
        const seq = Number(countRow?.cnt ?? 0) + 1;
        const voucherNo = `${input.direction === 'RECEIPT' ? 'RCP' : 'PMT'}${String(seq).padStart(6, '0')}`;
        const payDate = new Date(input.paymentDate);
        if (Number.isNaN(payDate.getTime())) {
          throw Object.assign(new Error('Invalid paymentDate'), { status: 400 });
        }
        const payDateIso = payDate.toISOString();
        const id = newId();

        tx.prepare(
          `INSERT INTO Payment (id, voucherNo, partyId, paymentDate, direction, mode, amountPaise, referenceNo, remarks, status, createdById)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
        ).run(
          id,
          voucherNo,
          input.partyId,
          payDateIso,
          input.direction,
          input.mode,
          input.amountPaise,
          input.referenceNo.trim(),
          input.remarks.trim(),
          actor.id
        );

        appendPartyLedger(tx, {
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

        const payment = queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Payment WHERE id = ?', id)!;
        recordAuditLog(tx, {
          userId: actor.id,
          username: actor.username,
          entityType: 'PAYMENT',
          entityId: id,
          action: 'CREATE',
          after: payment,
        });
        return { ...payment, party };
      }
    ).body;
  }

  async cancelPayment(id: string, actor: AuthActor) {
    return withTx((tx) => {
      const p = queryOne<Record<string, unknown>>(
        tx,
        'SELECT * FROM Payment WHERE id = ? AND deletedAt IS NULL',
        id
      );
      if (!p) throw Object.assign(new Error('Payment not found'), { status: 404 });
      if (p.status === 'CANCELLED') {
        throw Object.assign(new Error('Already cancelled'), { status: 400 });
      }
      tx.prepare("UPDATE Payment SET status = 'CANCELLED', updatedAt = datetime('now') WHERE id = ?").run(id);
      appendPartyLedger(tx, {
        partyId: String(p.partyId),
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        debitPaise: p.direction === 'RECEIPT' ? Number(p.amountPaise) : 0,
        creditPaise: p.direction === 'PAYMENT' ? Number(p.amountPaise) : 0,
        refType: 'PAYMENT',
        refId: id,
        refNo: String(p.voucherNo),
        remarks: `Cancelled ${String(p.voucherNo)}`,
        createdById: actor.id,
      });
      recordAuditLog(tx, {
        userId: actor.id,
        username: actor.username,
        entityType: 'PAYMENT',
        entityId: id,
        action: 'CANCEL',
        before: { status: p.status },
        after: { status: 'CANCELLED' },
      });
      return queryOne<Record<string, unknown>>(tx, 'SELECT * FROM Payment WHERE id = ?', id)!;
    });
  }

  // ---------- Reports ----------
  async getDashboardReport() {
    const db = getDb();
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    const todayAgg = queryOne<{ total: number; cnt: number }>(
      db,
      `SELECT COALESCE(SUM(netTotalPaise), 0) AS total, COUNT(*) AS cnt
       FROM Challan WHERE deletedAt IS NULL AND status != 'CANCELLED' AND billDate >= ?`,
      startOfToday
    );
    const monthAgg = queryOne<{ total: number; cnt: number }>(
      db,
      `SELECT COALESCE(SUM(netTotalPaise), 0) AS total, COUNT(*) AS cnt
       FROM Challan WHERE deletedAt IS NULL AND status != 'CANCELLED' AND billDate >= ?`,
      startOfMonth
    );
    const parties = queryAll<{ id: string; openingBalancePaise: number }>(
      db,
      'SELECT id, openingBalancePaise FROM Party WHERE deletedAt IS NULL'
    );
    const ledgerSums = queryAll<{ partyId: string; net: number }>(
      db,
      'SELECT partyId, COALESCE(SUM(debitPaise), 0) - COALESCE(SUM(creditPaise), 0) AS net FROM PartyLedger GROUP BY partyId'
    );
    const sumMap = new Map(ledgerSums.map((s) => [s.partyId, Number(s.net)]));
    let totalReceivablePaise = 0;
    let totalPayablePaise = 0;
    for (const p of parties) {
      const bal = Number(p.openingBalancePaise) + (sumMap.get(p.id) ?? 0);
      if (bal > 0) totalReceivablePaise += bal;
      else if (bal < 0) totalPayablePaise += Math.abs(bal);
    }

    const items = queryAll<{ id: string; name: string; unit: string; stockMilli: number; minStockMilli: number }>(
      db,
      'SELECT id, name, unit, stockMilli, minStockMilli FROM Item WHERE deletedAt IS NULL'
    );
    const lowStockItems = items.filter((it) => Number(it.stockMilli) <= Number(it.minStockMilli));
    const recentChallans = queryAll<Record<string, unknown>>(
      db,
      "SELECT id, billNo, billDate, partyNameSnapshot, netTotalPaise, status FROM Challan WHERE deletedAt IS NULL AND status != 'CANCELLED' ORDER BY billDate DESC, createdAt DESC LIMIT 8"
    );

    return {
      todaySalesPaise: Number(todayAgg?.total ?? 0),
      todayCount: Number(todayAgg?.cnt ?? 0),
      monthSalesPaise: Number(monthAgg?.total ?? 0),
      monthCount: Number(monthAgg?.cnt ?? 0),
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
    const db = getDb();
    const table = docType === 'INVOICE' ? 'Invoice' : 'Challan';
    const where: string[] = ['deletedAt IS NULL'];
    const params: unknown[] = [];
    if (range.from) {
      where.push('billDate >= ?');
      params.push(range.from);
    }
    if (range.to) {
      where.push('billDate <= ?');
      params.push(range.to);
    }
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM ${table} WHERE ${where.join(' AND ')} ORDER BY billDate DESC, createdAt DESC`,
      ...params
    );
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
    const db = getDb();
    const parties = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE deletedAt IS NULL ORDER BY name ASC'
    );
    const where: string[] = ['deletedAt IS NULL', "status != 'CANCELLED'"];
    const params: unknown[] = [];
    if (range.from) {
      where.push('billDate >= ?');
      params.push(range.from);
    }
    if (range.to) {
      where.push('billDate <= ?');
      params.push(range.to);
    }
    const challanAgg = queryAll<{ partyId: string; cnt: number; billed: number }>(
      db,
      `SELECT partyId, COUNT(*) AS cnt, COALESCE(SUM(netTotalPaise), 0) AS billed
       FROM Challan WHERE ${where.join(' AND ')} GROUP BY partyId`,
      ...params
    );
    const ledgerAgg = queryAll<{ partyId: string; net: number }>(
      db,
      'SELECT partyId, COALESCE(SUM(debitPaise), 0) - COALESCE(SUM(creditPaise), 0) AS net FROM PartyLedger GROUP BY partyId'
    );
    const challanMap = new Map(
      challanAgg.map((c) => [c.partyId, { count: Number(c.cnt), billedPaise: Number(c.billed) }])
    );
    const ledgerMap = new Map(ledgerAgg.map((l) => [l.partyId, Number(l.net)]));
    return parties.map((p) => {
      const ch = challanMap.get(String(p.id)) ?? { count: 0, billedPaise: 0 };
      const outstandingPaise = Number(p.openingBalancePaise) + (ledgerMap.get(String(p.id)) ?? 0);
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
    const db = getDb();
    const where: string[] = ['c.deletedAt IS NULL', "c.status != 'CANCELLED'"];
    const params: unknown[] = [];
    if (range.from) {
      where.push('c.billDate >= ?');
      params.push(range.from);
    }
    if (range.to) {
      where.push('c.billDate <= ?');
      params.push(range.to);
    }
    const lines = queryAll<Record<string, unknown>>(
      db,
      `SELECT ci.* FROM ChallanItem ci
       JOIN Challan c ON c.id = ci.challanId
       WHERE ${where.join(' AND ')}`,
      ...params
    );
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
    const items = queryAll<Record<string, unknown>>(
      getDb(),
      'SELECT * FROM Item WHERE deletedAt IS NULL ORDER BY name ASC'
    );
    return items.map((it) => ({
      ...it,
      valuationPaise: Math.round((Number(it.stockMilli) * Number(it.defaultRatePaise)) / 1000),
      isLowStock: Number(it.stockMilli) <= Number(it.minStockMilli),
    }));
  }

  async getGstSummaryReport(range: DateRangeFilter) {
    const db = getDb();
    const chWhere: string[] = ['c.deletedAt IS NULL', "c.status = 'CONFIRMED'", 'c.isGst = 1'];
    const invWhere: string[] = ['i.deletedAt IS NULL', "i.status = 'CONFIRMED'", 'i.isGst = 1'];
    const chParams: unknown[] = [];
    const invParams: unknown[] = [];
    if (range.from) {
      chWhere.push('c.billDate >= ?');
      chParams.push(range.from);
      invWhere.push('i.billDate >= ?');
      invParams.push(range.from);
    }
    if (range.to) {
      chWhere.push('c.billDate <= ?');
      chParams.push(range.to);
      invWhere.push('i.billDate <= ?');
      invParams.push(range.to);
    }
    const challanLines = queryAll<Record<string, unknown>>(
      db,
      `SELECT ci.* FROM ChallanItem ci JOIN Challan c ON c.id = ci.challanId WHERE ${chWhere.join(' AND ')}`,
      ...chParams
    );
    const invoiceLines = queryAll<Record<string, unknown>>(
      db,
      `SELECT ii.* FROM InvoiceItem ii JOIN Invoice i ON i.id = ii.invoiceId WHERE ${invWhere.join(' AND ')}`,
      ...invParams
    );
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
    for (const l of [...challanLines, ...invoiceLines]) {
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

  // ---------- Backups ----------
  async listBackups(): Promise<{ backupDir: string | null; backups: BackupFileDTO[]; engine: 'sqlite' }> {
    return {
      backupDir: getBackupsDir(),
      backups: listBackups(),
      engine: 'sqlite',
    };
  }

  async runBackup(reason: string, actor?: AuthActor): Promise<BackupRunDTO> {
    const result = createBackup(reason);
    if (actor) {
      withTx((tx) => {
        recordAuditLog(tx, {
          userId: actor.id,
          username: actor.username,
          entityType: 'BACKUP',
          entityId: result.file,
          action: 'CREATE',
          after: {
            file: result.file,
            sizeBytes: result.sizeBytes,
            copiedTo: result.copiedTo ?? null,
          },
        });
      });
    }
    return {
      file: result.file,
      sizeBytes: result.sizeBytes,
      createdAt: result.createdAt,
      copiedTo: result.copiedTo,
      copyWarning: result.copyWarning,
    };
  }

  resolveBackupFile(filename: string): string | null {
    return resolveSafeBackupFilePath(filename);
  }
}

export function mapPrintableDoc(
  docType: 'CHALLAN' | 'INVOICE',
  doc: Record<string, unknown>,
  items: Array<Record<string, unknown>>,
  settings: import('@balaji/shared').ShopSettingsDTO
): PrintableDocumentData {
  return {
    docType,
    billNo: String(doc.billNo),
    billDate: new Date(String(doc.billDate)),
    billTime: String(doc.billTime),
    status: String(doc.status),
    isGst: Boolean(doc.isGst),
    gstType: String(doc.gstType),
    seller: {
      shopName: settings.shopName,
      addressLine1: settings.addressLine1,
      addressLine2: settings.addressLine2,
      city: settings.city,
      stateName: settings.stateName,
      stateCode: settings.stateCode,
      gstin: settings.gstin,
      dlNo: settings.dlNo,
      phone: settings.phone,
      jurisdiction: settings.jurisdiction,
    },
    party: {
      name: String(doc.partyNameSnapshot),
      address: String(doc.partyAddressSnapshot ?? ''),
      stateCode: String(doc.partyStateCodeSnapshot),
      gstin: doc.partyGstinSnapshot ? String(doc.partyGstinSnapshot) : null,
      dlNo: doc.partyDlNoSnapshot ? String(doc.partyDlNoSnapshot) : null,
    },
    items: items.map((it) => ({
      particulars: String(it.particulars),
      pack: String(it.pack ?? ''),
      hsnCode: it.hsnCode ? String(it.hsnCode) : null,
      qtyMilli: Number(it.qtyMilli),
      ratePaise: Number(it.ratePaise),
      grossAmountPaise: Number(it.grossAmountPaise),
      discPctBps: Number(it.discPctBps),
      discAmountPaise: Number(it.discAmountPaise),
      gstPctBps: Number(it.gstPctBps),
      cgstPaise: Number(it.cgstPaise),
      sgstPaise: Number(it.sgstPaise),
      igstPaise: Number(it.igstPaise),
      mrpPaise: Number(it.mrpPaise),
      invRatePaise: Number(it.invRatePaise),
    })),
    subTotalPaise: Number(doc.subTotalPaise),
    totalDiscountPaise: Number(doc.totalDiscountPaise),
    sgstTotalPaise: Number(doc.sgstTotalPaise),
    cgstTotalPaise: Number(doc.cgstTotalPaise),
    igstTotalPaise: Number(doc.igstTotalPaise),
    crDrNotePaise: Number(doc.crDrNotePaise),
    roundOffPaise: Number(doc.roundOffPaise),
    netTotalPaise: Number(doc.netTotalPaise),
    amountInWords: String(doc.amountInWords),
    notes: String(doc.notes ?? ''),
  };
}
