import { DatabaseSync } from 'node:sqlite';
import { newId, queryOne, runSql } from '../lib/db';

export type StockTxType = 'OPENING' | 'IN' | 'OUT' | 'ADJUSTMENT' | 'CANCEL_REVERSAL';
export type LedgerTxType =
  | 'OPENING'
  | 'CHALLAN'
  | 'INVOICE'
  | 'RECEIPT'
  | 'PAYMENT'
  | 'CREDIT_NOTE'
  | 'DEBIT_NOTE'
  | 'CANCEL_REVERSAL';

export function adjustItemStock(
  db: DatabaseSync,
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
): number {
  const item = queryOne<{ stockMilli: number }>(
    db,
    'SELECT stockMilli FROM Item WHERE id = ?',
    params.itemId
  );
  if (!item) {
    throw Object.assign(new Error('Item not found'), { status: 404 });
  }

  const delta = Math.round(params.qtyDeltaMilli);
  const nextStock = Number(item.stockMilli) + delta;

  db.prepare("UPDATE Item SET stockMilli = ?, updatedAt = datetime('now') WHERE id = ?").run(
    nextStock,
    params.itemId
  );

  db.prepare(
    `INSERT INTO StockLedger (id, itemId, txType, qtyDeltaMilli, balanceAfterMilli, refType, refId, refNo, remarks, createdById)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId(),
    params.itemId,
    params.txType,
    delta,
    nextStock,
    params.refType ?? null,
    params.refId ?? null,
    params.refNo ?? null,
    params.remarks ?? '',
    params.createdById ?? null
  );

  return nextStock;
}

export function appendPartyLedger(
  db: DatabaseSync,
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
): void {
  const dateStr =
    params.txDate instanceof Date ? params.txDate.toISOString() : params.txDate;

  db.prepare(
    `INSERT INTO PartyLedger (id, partyId, txDate, txType, debitPaise, creditPaise, refType, refId, refNo, remarks, createdById)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId(),
    params.partyId,
    dateStr,
    params.txType,
    Math.round(params.debitPaise ?? 0),
    Math.round(params.creditPaise ?? 0),
    params.refType ?? null,
    params.refId ?? null,
    params.refNo ?? null,
    params.remarks ?? '',
    params.createdById ?? null
  );
}

export function getPartyOutstandingPaise(db: DatabaseSync, partyId: string): number {
  const party = queryOne<{ openingBalancePaise: number }>(
    db,
    'SELECT openingBalancePaise FROM Party WHERE id = ?',
    partyId
  );
  if (!party) {
    throw Object.assign(new Error('Party not found'), { status: 404 });
  }
  const agg = queryOne<{ debit: number; credit: number }>(
    db,
    'SELECT COALESCE(SUM(debitPaise), 0) AS debit, COALESCE(SUM(creditPaise), 0) AS credit FROM PartyLedger WHERE partyId = ?',
    partyId
  );

  return Number(party.openingBalancePaise) + Number(agg?.debit ?? 0) - Number(agg?.credit ?? 0);
}
