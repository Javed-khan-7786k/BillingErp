import { CopyType, LineItemInput, ShopSettingsDTO, UserRole } from '@balaji/shared';
import type { PrintableDocumentData } from '../services/print.service';
import type { LedgerTxType, StockTxType } from '../services/stock-ledger.service';
import type { DbEngine } from './db-config';

export interface AuthActor {
  id: string;
  username: string;
}

export interface UserRecord {
  id: string;
  username: string;
  name: string;
  passwordHash: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserDTO {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt?: string;
}

export interface BackupFileDTO {
  file: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupRunDTO {
  file: string;
  sizeBytes: number;
  createdAt: string;
  copiedTo?: string;
  copyWarning?: string;
}

export interface AuditInput {
  userId?: string | null;
  username: string;
  entityType: string;
  entityId: string;
  action: 'CREATE' | 'UPDATE' | 'CANCEL' | 'DELETE' | 'CONVERT' | 'LOGIN';
  before?: unknown;
  after?: unknown;
}

export interface PartyInput {
  name: string;
  gstin?: string | null;
  dlNo?: string | null;
  stateCode: string;
  address: string;
  phone: string;
  creditLimitPaise: number;
  openingBalancePaise: number;
}

export interface ItemInput {
  name: string;
  hsnCode?: string | null;
  unit: string;
  packSize: string;
  defaultRatePaise: number;
  mrpPaise: number;
  invRatePaise: number;
  gstPctBps: number;
  stockMilli: number;
  minStockMilli: number;
}

export interface CreateChallanPayload {
  partyId: string;
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
  items: LineItemInput[];
}

export interface UpdateChallanPayload {
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
  items: LineItemInput[];
}

export interface MergeChallansPayload {
  challanIds: string[];
  billDate: Date;
  billTime: string;
  isGst?: boolean;
  notes?: string;
}

export interface ConvertInvoicePayload {
  challanIds: string[];
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
}

export interface CreatePaymentPayload {
  partyId: string;
  paymentDate: string;
  direction: 'RECEIPT' | 'PAYMENT';
  mode: 'CASH' | 'BANK' | 'UPI' | 'CHEQUE';
  amountPaise: number;
  referenceNo: string;
  remarks: string;
}

export interface InitialSetupPayload {
  shop: Omit<ShopSettingsDTO, 'id' | 'backupCopyDir'> & { backupCopyDir?: string };
  owner: {
    username: string;
    name: string;
    passwordHash: string;
  };
}

export interface DateRangeFilter {
  from?: string;
  to?: string;
}

export interface IDataStore {
  readonly engine: DbEngine;
  init(): Promise<void>;
  close(): Promise<void>;
  ensureSeeded(): Promise<void>;
  runStartupChecks(): Promise<void>;
  runShutdownBackup(): Promise<void>;
  healthCheck(): Promise<{ ok: boolean; database: DbEngine; dbLabel: string; details?: string }>;

  // Auth & Users
  countUsers(): Promise<number>;
  completeInitialSetup(input: InitialSetupPayload): Promise<{ user: UserDTO; settings: ShopSettingsDTO }>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  listUsers(): Promise<UserDTO[]>;
  createUser(
    input: {
      username: string;
      name: string;
      passwordHash: string;
      role: UserRole;
      mustChangePassword: boolean;
    },
    actor: AuthActor
  ): Promise<UserDTO>;
  updateUser(
    id: string,
    patch: {
      name?: string;
      role?: UserRole;
      isActive?: boolean;
      passwordHash?: string;
      mustChangePassword?: boolean;
    },
    actor: AuthActor
  ): Promise<UserDTO>;
  changeOwnPassword(userId: string, newPasswordHash: string, username: string): Promise<UserDTO>;

  // Settings & BillSeries
  getOrCreateSettings(): Promise<ShopSettingsDTO>;
  updateSettings(input: Omit<ShopSettingsDTO, 'id'>, actor: AuthActor): Promise<ShopSettingsDTO>;
  listSeries(): Promise<Array<Record<string, unknown>>>;
  createSeries(
    input: { docType: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ): Promise<Record<string, unknown>>;
  updateSeries(
    id: string,
    input: { docType?: 'CHALLAN' | 'INVOICE'; financialYear: string; prefix: string; nextSeq: number },
    actor: AuthActor
  ): Promise<Record<string, unknown>>;

  // Audit
  recordAudit(entry: AuditInput): Promise<void>;
  listAuditLogs(entityType?: string): Promise<Array<Record<string, unknown>>>;

  // Parties & Party Ledger
  listParties(q?: string): Promise<Array<Record<string, unknown>>>;
  getPartyDetail(id: string): Promise<Record<string, unknown> | null>;
  getPartyLedger(id: string, range: DateRangeFilter): Promise<{
    party: Record<string, unknown>;
    openingPaise: number;
    closingPaise: number;
    entries: Array<Record<string, unknown>>;
  } | null>;
  createParty(input: PartyInput, actor: AuthActor): Promise<Record<string, unknown>>;
  updateParty(id: string, input: PartyInput, actor: AuthActor): Promise<Record<string, unknown>>;
  deleteParty(id: string, actor: AuthActor): Promise<void>;

  // Items & Stock
  listItems(q?: string): Promise<Array<Record<string, unknown>>>;
  getItemById(id: string): Promise<Record<string, unknown> | null>;
  getItemStockLedger(itemId: string): Promise<Array<Record<string, unknown>>>;
  createItem(input: ItemInput, actor: AuthActor): Promise<Record<string, unknown>>;
  updateItem(id: string, input: Omit<ItemInput, 'stockMilli'>, actor: AuthActor): Promise<Record<string, unknown>>;
  deleteItem(id: string, actor: AuthActor): Promise<void>;
  listStockLedger(itemId?: string): Promise<Array<Record<string, unknown>>>;
  adjustStock(
    input: {
      itemId: string;
      txType: StockTxType;
      qtyDeltaMilli: number;
      remarks: string;
    },
    actor: AuthActor
  ): Promise<{ itemId: string; stockMilli: number }>;

  // Challans
  listChallans(filters: {
    q?: string;
    partyId?: string;
    status?: string;
    excludeCancelled?: boolean;
    from?: string;
    to?: string;
  }): Promise<Array<Record<string, unknown>>>;
  getChallanDetail(id: string): Promise<Record<string, unknown> | null>;
  createChallan(
    input: CreateChallanPayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ): Promise<Record<string, unknown>>;
  mergeChallans(
    input: MergeChallansPayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ): Promise<Record<string, unknown>>;
  updateChallan(
    id: string,
    input: UpdateChallanPayload,
    actor: AuthActor
  ): Promise<Record<string, unknown>>;
  cancelChallan(id: string, reason: string, actor: AuthActor): Promise<Record<string, unknown>>;
  deleteChallan(id: string, actor: AuthActor): Promise<{ ok: true }>;
  loadPrintableChallan(id: string): Promise<PrintableDocumentData>;

  // Invoices
  listInvoices(filters: {
    q?: string;
    excludeCancelled?: boolean;
    from?: string;
    to?: string;
  }): Promise<Array<Record<string, unknown>>>;
  getInvoiceDetail(id: string): Promise<Record<string, unknown> | null>;
  convertChallansToInvoice(
    input: ConvertInvoicePayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ): Promise<Record<string, unknown>>;
  updateInvoice(
    id: string,
    input: UpdateChallanPayload,
    actor: AuthActor
  ): Promise<Record<string, unknown>>;
  cancelInvoice(id: string, reason: string, actor: AuthActor): Promise<Record<string, unknown>>;
  deleteInvoice(id: string, actor: AuthActor): Promise<{ ok: true }>;
  loadPrintableInvoice(id: string): Promise<PrintableDocumentData>;

  // Payments
  listPayments(filters: {
    partyId?: string;
    from?: string;
    to?: string;
  }): Promise<Array<Record<string, unknown>>>;
  createPayment(
    input: CreatePaymentPayload,
    actor: AuthActor,
    idempotencyKey: string | null
  ): Promise<Record<string, unknown>>;
  cancelPayment(id: string, actor: AuthActor): Promise<Record<string, unknown>>;

  // Reports
  getDashboardReport(): Promise<Record<string, unknown>>;
  getSalesReport(docType: 'CHALLAN' | 'INVOICE', range: DateRangeFilter): Promise<Record<string, unknown>>;
  getPartyWiseReport(range: DateRangeFilter): Promise<Array<Record<string, unknown>>>;
  getItemWiseReport(range: DateRangeFilter): Promise<Array<Record<string, unknown>>>;
  getStockReport(): Promise<Array<Record<string, unknown>>>;
  getGstSummaryReport(range: DateRangeFilter): Promise<Array<Record<string, unknown>>>;

  // Backups
  listBackups(): Promise<{ backupDir: string | null; backups: BackupFileDTO[]; engine: DbEngine }>;
  runBackup(reason: string, actor?: AuthActor): Promise<BackupRunDTO>;
  resolveBackupFile(filename: string): string | null;
}

export type _UnusedHelperRefs = CopyType | LedgerTxType;

import { getDbEngine } from './db-config';
import { MongoDataStore } from './mongo-store';
import { SqliteDataStore } from './sqlite-store';

let activeStore: IDataStore | null = null;
let activeEngine: DbEngine | null = null;

export function getDataStore(): IDataStore {
  const desired = getDbEngine();
  if (activeStore && activeEngine === desired) {
    return activeStore;
  }
  if (desired === 'mongodb') {
    activeStore = new MongoDataStore();
  } else {
    activeStore = new SqliteDataStore();
  }
  activeEngine = desired;
  return activeStore;
}

export async function initDataStore(): Promise<IDataStore> {
  const store = getDataStore();
  await store.init();
  return store;
}

export async function closeDataStore(): Promise<void> {
  if (!activeStore) return;
  try {
    await activeStore.close();
  } finally {
    activeStore = null;
    activeEngine = null;
  }
}

export async function resetDataStoreForTests(): Promise<void> {
  await closeDataStore();
}
