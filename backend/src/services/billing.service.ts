import { DatabaseSync } from 'node:sqlite';
import {
  BillCalculationResult,
  DocType,
  LineItemInput,
  ShopSettingsDTO,
  calculateBill,
  formatBillNumber,
  formatQtyMilli,
  getFinancialYear,
} from '@balaji/shared';
import { newId, queryAll, queryOne, withTx } from '../lib/db';
import { recordAuditLog } from '../lib/audit';
import { runIdempotentTx } from '../lib/idempotency';
import { adjustItemStock, appendPartyLedger } from './stock-ledger.service';

export interface CreateChallanInput {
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

export function mapSettingsRow(row: Record<string, unknown>): ShopSettingsDTO {
  return {
    id: String(row.id),
    shopName: String(row.shopName),
    addressLine1: String(row.addressLine1 ?? ''),
    addressLine2: String(row.addressLine2 ?? ''),
    city: String(row.city ?? ''),
    stateName: String(row.stateName ?? ''),
    stateCode: String(row.stateCode ?? '09'),
    gstin: String(row.gstin ?? ''),
    dlNo: String(row.dlNo ?? ''),
    phone: String(row.phone ?? ''),
    jurisdiction: String(row.jurisdiction ?? 'GORAKHPUR'),
    challanPrefix: String(row.challanPrefix ?? 'A'),
    invoicePrefix: String(row.invoicePrefix ?? 'INV'),
    defaultIsGst: Boolean(row.defaultIsGst),
    backupCopyDir: String(row.backupCopyDir ?? ''),
  };
}

export function getOrCreateShopSettings(db: DatabaseSync): ShopSettingsDTO {
  let row = queryOne<Record<string, unknown>>(
    db,
    'SELECT * FROM ShopSettings WHERE id = ?',
    'default'
  );
  if (!row) {
    db.prepare(
      `INSERT INTO ShopSettings (id, shopName, addressLine1, city, stateName, stateCode, gstin, dlNo, jurisdiction, challanPrefix, invoicePrefix, defaultIsGst)
       VALUES ('default', 'SHRI BALAJI', 'Sahabganj, Main Market', 'GORAKHPUR', 'UTTAR PRADESH', '09', '09ABCPB1234L1Z5', 'UP-GKP-20B/21B-2411', 'GORAKHPUR', 'A', 'INV', 0)`
    ).run();
    row = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM ShopSettings WHERE id = ?',
      'default'
    )!;
  }
  return mapSettingsRow(row);
}

export function allocateNextBillNumber(
  db: DatabaseSync,
  docType: DocType,
  financialYear: string,
  prefix: string
): { seq: number; billNo: string } {
  const existing = queryOne<{ id: string; nextSeq: number }>(
    db,
    'SELECT id, nextSeq FROM BillSeries WHERE docType = ? AND financialYear = ? AND prefix = ?',
    docType,
    financialYear,
    prefix
  );

  let seq: number;
  if (!existing) {
    seq = 1;
    db.prepare(
      'INSERT INTO BillSeries (id, docType, financialYear, prefix, nextSeq) VALUES (?, ?, ?, ?, ?)'
    ).run(newId(), docType, financialYear, prefix, 2);
  } else {
    seq = Number(existing.nextSeq);
    db.prepare(
      "UPDATE BillSeries SET nextSeq = ?, updatedAt = datetime('now') WHERE id = ?"
    ).run(seq + 1, existing.id);
  }

  return {
    seq,
    billNo: formatBillNumber(prefix, seq, 6),
  };
}

export function createChallanTx(
  input: CreateChallanInput,
  actor: { id: string; username: string },
  idempotencyKey: string | null = null
) {
  if (Number.isNaN(input.billDate.getTime())) {
    throw Object.assign(new Error('Invalid billDate'), { status: 400 });
  }

  return runIdempotentTx(
    {
      key: idempotencyKey,
      userId: actor.id,
      method: 'POST',
      path: '/api/challans',
      statusCode: 201,
    },
    (db) => {
      const settings = getOrCreateShopSettings(db);
      const party = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
        input.partyId
      );
      if (!party) {
        throw Object.assign(new Error('Party not found'), { status: 404 });
      }

      let calc: BillCalculationResult;
      try {
        calc = calculateBill({
          items: input.items,
          sellerStateCode: settings.stateCode,
          partyStateCode: String(party.stateCode),
          isGst: input.isGst,
          extraDiscountPaise: input.extraDiscountPaise,
          extraDiscountPctBps: input.extraDiscountPctBps,
          crDrNotePaise: input.crDrNotePaise,
        });
      } catch (err) {
        throw Object.assign(
          new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
          { status: 400 }
        );
      }

      const fy = getFinancialYear(input.billDate);
      const { seq, billNo } = allocateNextBillNumber(
        db,
        'CHALLAN',
        fy,
        settings.challanPrefix
      );

      const challanId = newId();
      const billDateIso = input.billDate.toISOString();

      db.prepare(
        `INSERT INTO Challan (
        id, billNo, seriesSeq, financialYear, billDate, billTime,
        partyId, partyNameSnapshot, partyGstinSnapshot, partyDlNoSnapshot, partyStateCodeSnapshot, partyAddressSnapshot,
        isGst, gstType, subTotalPaise, lineDiscountTotalPaise, extraDiscountPaise, extraDiscountPctBps, totalDiscountPaise,
        taxableTotalPaise, cgstTotalPaise, sgstTotalPaise, igstTotalPaise, crDrNotePaise, roundOffPaise,
        netTotalPaise, amountInWords, notes, status, createdById
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
      ).run(
        challanId,
        billNo,
        seq,
        fy,
        billDateIso,
        input.billTime,
        String(party.id),
        String(party.name),
        party.gstin ? String(party.gstin) : null,
        party.dlNo ? String(party.dlNo) : null,
        String(party.stateCode),
        String(party.address ?? ''),
        input.isGst ? 1 : 0,
        calc.gstType,
        calc.subTotalPaise,
        calc.lineDiscountTotalPaise,
        calc.extraDiscountPaise,
        calc.extraDiscountPctBps,
        calc.totalDiscountPaise,
        calc.taxableTotalPaise,
        calc.cgstTotalPaise,
        calc.sgstTotalPaise,
        calc.igstTotalPaise,
        calc.crDrNotePaise,
        calc.roundOffPaise,
        calc.netTotalPaise,
        calc.amountInWords,
        input.notes ?? '',
        actor.id
      );

      const insertItemStmt = db.prepare(
        `INSERT INTO ChallanItem (
        id, challanId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      calc.lines.forEach((line, index) => {
        insertItemStmt.run(
          newId(),
          challanId,
          index + 1,
          line.itemId || null,
          line.particulars,
          line.pack,
          line.hsnCode,
          line.qtyMilli,
          line.ratePaise,
          line.grossAmountPaise,
          line.discPctBps,
          line.discAmountPaise,
          line.taxableAmountPaise,
          line.gstPctBps,
          line.cgstPaise,
          line.sgstPaise,
          line.igstPaise,
          line.lineTotalPaise,
          line.mrpPaise,
          line.invRatePaise
        );

        if (line.itemId && line.qtyMilli > 0) {
          adjustItemStock(db, {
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
      });

      appendPartyLedger(db, {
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

      recordAuditLog(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'CHALLAN',
        entityId: challanId,
        action: 'CREATE',
        after: { billNo, partyId: party.id, netTotalPaise: calc.netTotalPaise },
      });

      const created = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Challan WHERE id = ?',
        challanId
      )!;
      const items = queryAll<Record<string, unknown>>(
        db,
        'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
        challanId
      );

      return {
        ...created,
        isGst: Boolean(created.isGst),
        items,
        party,
      };
    }
  ).body;
}

export function cancelChallanTx(
  challanId: string,
  reason: string,
  actor: { id: string; username: string }
) {
  return withTx((db) => {
    const challan = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ? AND deletedAt IS NULL',
      challanId
    );
    if (!challan) {
      throw Object.assign(new Error('Challan not found'), { status: 404 });
    }
    if (challan.status === 'CANCELLED') {
      throw Object.assign(new Error('Challan is already cancelled'), { status: 400 });
    }
    if (challan.status === 'INVOICED') {
      throw Object.assign(
        new Error('Cannot cancel a challan already converted to an invoice'),
        { status: 400 }
      );
    }

    const lines = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
      challanId
    );

    db.prepare(
      `UPDATE Challan
       SET status = 'CANCELLED', cancelledById = ?, cancelledAt = datetime('now'), cancelReason = ?, updatedAt = datetime('now')
       WHERE id = ?`
    ).run(actor.id, reason, challanId);

    for (const line of lines) {
      if (line.itemId && Number(line.qtyMilli) > 0) {
        adjustItemStock(db, {
          itemId: String(line.itemId),
          qtyDeltaMilli: Number(line.qtyMilli),
          txType: 'CANCEL_REVERSAL',
          refType: 'CHALLAN',
          refId: challanId,
          refNo: String(challan.billNo),
          remarks: `Cancelled Challan ${String(challan.billNo)}: ${reason}`,
          createdById: actor.id,
        });
      }
    }

    appendPartyLedger(db, {
      partyId: String(challan.partyId),
      txDate: new Date().toISOString(),
      txType: 'CANCEL_REVERSAL',
      creditPaise: Number(challan.netTotalPaise),
      refType: 'CHALLAN',
      refId: challanId,
      refNo: String(challan.billNo),
      remarks: `Cancel reversal for Challan ${String(challan.billNo)}: ${reason}`,
      createdById: actor.id,
    });

    recordAuditLog(db, {
      userId: actor.id,
      username: actor.username,
      entityType: 'CHALLAN',
      entityId: challanId,
      action: 'CANCEL',
      before: { status: challan.status },
      after: { status: 'CANCELLED', cancelReason: reason },
    });

    const updated = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ?',
      challanId
    )!;
    return { ...updated, isGst: Boolean(updated.isGst), items: lines };
  });
}

export interface UpdateChallanInput {
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
  items: LineItemInput[];
}

export function updateChallanTx(
  challanId: string,
  input: UpdateChallanInput,
  actor: { id: string; username: string }
) {
  if (Number.isNaN(input.billDate.getTime())) {
    throw Object.assign(new Error('Invalid billDate'), { status: 400 });
  }

  return withTx((db) => {
    const existing = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ? AND deletedAt IS NULL',
      challanId
    );
    if (!existing) {
      throw Object.assign(new Error('Challan not found'), { status: 404 });
    }
    if (existing.status === 'CANCELLED') {
      throw Object.assign(
        new Error(`Challan ${String(existing.billNo)} is cancelled and cannot be edited`),
        { status: 400 }
      );
    }

    const settings = getOrCreateShopSettings(db);
    const partyId = String(existing.partyId);
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ?',
      partyId
    );
    if (!party) {
      throw Object.assign(new Error('Party not found'), { status: 404 });
    }

    const oldItems = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
      challanId
    );

    let calc: BillCalculationResult;
    try {
      calc = calculateBill({
        items: input.items,
        sellerStateCode: settings.stateCode,
        partyStateCode: String(party.stateCode),
        isGst: input.isGst,
        extraDiscountPaise: input.extraDiscountPaise,
        extraDiscountPctBps: input.extraDiscountPctBps,
        crDrNotePaise: input.crDrNotePaise,
      });
    } catch (err) {
      throw Object.assign(
        new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
        { status: 400 }
      );
    }

    const billNo = String(existing.billNo);
    const billDateIso = input.billDate.toISOString();

    const oldQtyByItem = new Map<string, number>();
    for (const it of oldItems) {
      if (it.itemId) {
        const iid = String(it.itemId);
        oldQtyByItem.set(iid, (oldQtyByItem.get(iid) ?? 0) + Number(it.qtyMilli));
      }
    }
    const newQtyByItem = new Map<string, number>();
    for (const line of calc.lines) {
      if (line.itemId) {
        newQtyByItem.set(line.itemId, (newQtyByItem.get(line.itemId) ?? 0) + line.qtyMilli);
      }
    }
    const allItemIds = new Set([...oldQtyByItem.keys(), ...newQtyByItem.keys()]);
    for (const iid of allItemIds) {
      const stockDelta = (oldQtyByItem.get(iid) ?? 0) - (newQtyByItem.get(iid) ?? 0);
      if (stockDelta !== 0) {
        adjustItemStock(db, {
          itemId: iid,
          qtyDeltaMilli: stockDelta,
          txType: 'ADJUSTMENT',
          refType: 'CHALLAN_EDIT',
          refId: challanId,
          refNo: billNo,
          remarks: `Edited Challan ${billNo}`,
          createdById: actor.id,
        });
      }
    }

    db.prepare(
      `UPDATE Challan
       SET billDate = ?, billTime = ?, isGst = ?, gstType = ?,
           subTotalPaise = ?, lineDiscountTotalPaise = ?, extraDiscountPaise = ?, extraDiscountPctBps = ?, totalDiscountPaise = ?,
           taxableTotalPaise = ?, cgstTotalPaise = ?, sgstTotalPaise = ?, igstTotalPaise = ?,
           crDrNotePaise = ?, roundOffPaise = ?, netTotalPaise = ?, amountInWords = ?,
           notes = ?, updatedAt = datetime('now')
       WHERE id = ?`
    ).run(
      billDateIso,
      input.billTime,
      input.isGst ? 1 : 0,
      calc.gstType,
      calc.subTotalPaise,
      calc.lineDiscountTotalPaise,
      calc.extraDiscountPaise,
      calc.extraDiscountPctBps,
      calc.totalDiscountPaise,
      calc.taxableTotalPaise,
      calc.cgstTotalPaise,
      calc.sgstTotalPaise,
      calc.igstTotalPaise,
      calc.crDrNotePaise,
      calc.roundOffPaise,
      calc.netTotalPaise,
      calc.amountInWords,
      input.notes ?? '',
      challanId
    );

    db.prepare('DELETE FROM ChallanItem WHERE challanId = ?').run(challanId);
    const insertItemStmt = db.prepare(
      `INSERT INTO ChallanItem (
        id, challanId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    calc.lines.forEach((line, idx) => {
      insertItemStmt.run(
        newId(),
        challanId,
        idx + 1,
        line.itemId || null,
        line.particulars,
        line.pack,
        line.hsnCode,
        line.qtyMilli,
        line.ratePaise,
        line.grossAmountPaise,
        line.discPctBps,
        line.discAmountPaise,
        line.taxableAmountPaise,
        line.gstPctBps,
        line.cgstPaise,
        line.sgstPaise,
        line.igstPaise,
        line.lineTotalPaise,
        line.mrpPaise,
        line.invRatePaise
      );
    });

    const oldNetTotalPaise = Number(existing.netTotalPaise);
    if (oldNetTotalPaise !== calc.netTotalPaise || String(existing.billDate) !== billDateIso) {
      appendPartyLedger(db, {
        partyId,
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: oldNetTotalPaise,
        refType: 'CHALLAN',
        refId: challanId,
        refNo: billNo,
        remarks: `Challan ${billNo} edit reversal`,
        createdById: actor.id,
      });

      appendPartyLedger(db, {
        partyId,
        txDate: billDateIso,
        txType: 'CHALLAN',
        debitPaise: calc.netTotalPaise,
        refType: 'CHALLAN',
        refId: challanId,
        refNo: billNo,
        remarks: `Edited Challan ${billNo}`,
        createdById: actor.id,
      });
    }

    const updated = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ?',
      challanId
    )!;
    const newItems = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
      challanId
    );

    recordAuditLog(db, {
      userId: actor.id,
      username: actor.username,
      entityType: 'CHALLAN',
      entityId: challanId,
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
        itemsCount: newItems.length,
      },
    });

    return { ...updated, isGst: Boolean(updated.isGst), items: newItems, party };
  });
}

export function deleteChallanTx(
  challanId: string,
  actor: { id: string; username: string }
) {
  return withTx((db) => {
    const challan = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Challan WHERE id = ? AND deletedAt IS NULL',
      challanId
    );
    if (!challan) {
      throw Object.assign(new Error('Challan not found'), { status: 404 });
    }
    if (challan.status !== 'CANCELLED') {
      const lines = queryAll<Record<string, unknown>>(
        db,
        'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
        challanId
      );
      for (const line of lines) {
        if (line.itemId && Number(line.qtyMilli) > 0) {
          adjustItemStock(db, {
            itemId: String(line.itemId),
            qtyDeltaMilli: Number(line.qtyMilli),
            txType: 'CANCEL_REVERSAL',
            refType: 'CHALLAN',
            refId: challanId,
            refNo: String(challan.billNo),
            remarks: `Deleted Challan ${String(challan.billNo)}`,
            createdById: actor.id,
          });
        }
      }

      appendPartyLedger(db, {
        partyId: String(challan.partyId),
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: Number(challan.netTotalPaise),
        refType: 'CHALLAN',
        refId: challanId,
        refNo: String(challan.billNo),
        remarks: `Deleted Challan ${String(challan.billNo)}`,
        createdById: actor.id,
      });
    }

    db.prepare(
      `UPDATE Challan
       SET deletedAt = datetime('now'), invoiceId = NULL, status = 'CANCELLED', cancelledById = COALESCE(cancelledById, ?),
           cancelledAt = COALESCE(cancelledAt, datetime('now')), cancelReason = COALESCE(cancelReason, 'Deleted by owner'),
           updatedAt = datetime('now')
       WHERE id = ?`
    ).run(actor.id, challanId);

    recordAuditLog(db, {
      userId: actor.id,
      username: actor.username,
      entityType: 'CHALLAN',
      entityId: challanId,
      action: 'DELETE',
      before: {
        billNo: challan.billNo,
        status: challan.status,
        netTotalPaise: challan.netTotalPaise,
      },
    });

    return { ok: true };
  });
}

export function deleteInvoiceTx(
  invoiceId: string,
  actor: { id: string; username: string }
) {
  return withTx((db) => {
    const inv = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Invoice WHERE id = ? AND deletedAt IS NULL',
      invoiceId
    );
    if (!inv) {
      throw Object.assign(new Error('Invoice not found'), { status: 404 });
    }

    if (inv.status === 'CONFIRMED') {
      const editAdjustments = queryAll<{ itemId: string; netDelta: number }>(
        db,
        "SELECT itemId, COALESCE(SUM(qtyDeltaMilli), 0) AS netDelta FROM StockLedger WHERE refType = 'INVOICE_EDIT' AND refId = ? GROUP BY itemId",
        invoiceId
      );
      for (const adj of editAdjustments) {
        if (adj.itemId && Number(adj.netDelta) !== 0) {
          adjustItemStock(db, {
            itemId: String(adj.itemId),
            qtyDeltaMilli: -Number(adj.netDelta),
            txType: 'CANCEL_REVERSAL',
            refType: 'INVOICE',
            refId: invoiceId,
            refNo: String(inv.billNo),
            remarks: `Reversed edit delta on delete of Invoice ${String(inv.billNo)}`,
            createdById: actor.id,
          });
        }
      }

      const challans = queryAll<Record<string, unknown>>(
        db,
        'SELECT * FROM Challan WHERE invoiceId = ?',
        invoiceId
      );

      appendPartyLedger(db, {
        partyId: String(inv.partyId),
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: Number(inv.netTotalPaise),
        refType: 'INVOICE',
        refId: invoiceId,
        refNo: String(inv.billNo),
        remarks: `Deleted Invoice ${String(inv.billNo)}`,
        createdById: actor.id,
      });

      for (const ch of challans) {
        db.prepare(
          "UPDATE Challan SET status = 'CONFIRMED', invoiceId = NULL, updatedAt = datetime('now') WHERE id = ?"
        ).run(String(ch.id));

        appendPartyLedger(db, {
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

    db.prepare(
      `UPDATE Invoice
       SET deletedAt = datetime('now'), status = 'CANCELLED', cancelledById = COALESCE(cancelledById, ?),
           cancelledAt = COALESCE(cancelledAt, datetime('now')), cancelReason = COALESCE(cancelReason, 'Deleted by owner'),
           updatedAt = datetime('now')
       WHERE id = ?`
    ).run(actor.id, invoiceId);

    recordAuditLog(db, {
      userId: actor.id,
      username: actor.username,
      entityType: 'INVOICE',
      entityId: invoiceId,
      action: 'DELETE',
      before: {
        billNo: inv.billNo,
        status: inv.status,
        netTotalPaise: inv.netTotalPaise,
      },
    });

    return { ok: true };
  });
}

export interface ConvertChallansToInvoiceInput {
  challanIds: string[];
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
}

export function convertChallansToInvoiceTx(
  input: ConvertChallansToInvoiceInput,
  actor: { id: string; username: string },
  idempotencyKey: string | null = null
) {
  if (input.challanIds.length === 0) {
    throw Object.assign(new Error('Select at least one challan'), { status: 400 });
  }
  if (Number.isNaN(input.billDate.getTime())) {
    throw Object.assign(new Error('Invalid billDate'), { status: 400 });
  }

  return runIdempotentTx(
    {
      key: idempotencyKey,
      userId: actor.id,
      method: 'POST',
      path: '/api/invoices/convert',
      statusCode: 201,
    },
    (db) => {
      const settings = getOrCreateShopSettings(db);
      const placeholders = input.challanIds.map(() => '?').join(',');
      const challans = queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM Challan WHERE id IN (${placeholders}) AND deletedAt IS NULL`,
        ...input.challanIds
      );

      if (challans.length !== input.challanIds.length) {
        throw Object.assign(new Error('One or more challans not found'), { status: 404 });
      }

      const partyIds = new Set(challans.map((c) => String(c.partyId)));
      if (partyIds.size > 1) {
        throw Object.assign(
          new Error('All selected challans must belong to the same party'),
          { status: 400 }
        );
      }

      for (const c of challans) {
        if (c.status !== 'CONFIRMED') {
          throw Object.assign(
            new Error(`Challan ${String(c.billNo)} cannot be converted (status: ${String(c.status)})`),
            { status: 400 }
          );
        }
      }

      const partyId = String(challans[0].partyId);
      const party = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Party WHERE id = ?',
        partyId
      )!;

      const fy = getFinancialYear(input.billDate);
      const { seq, billNo } = allocateNextBillNumber(
        db,
        'INVOICE',
        fy,
        settings.invoicePrefix
      );

      const lineInputs: LineItemInput[] = [];
      for (const c of challans) {
        const cItems = queryAll<Record<string, unknown>>(
          db,
          'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
          String(c.id)
        );
        for (const it of cItems) {
          let masterGst = 0;
          let masterHsn: string | null = null;
          if (it.itemId) {
            const m = queryOne<{ gstPctBps: number; hsnCode: string | null }>(
              db,
              'SELECT gstPctBps, hsnCode FROM Item WHERE id = ?',
              String(it.itemId)
            );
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

      let calc: BillCalculationResult;
      try {
        calc = calculateBill({
          items: lineInputs,
          sellerStateCode: settings.stateCode,
          partyStateCode: String(party.stateCode),
          isGst: input.isGst,
          extraDiscountPaise: input.extraDiscountPaise,
          extraDiscountPctBps: input.extraDiscountPctBps,
          crDrNotePaise: input.crDrNotePaise,
        });
      } catch (err) {
        throw Object.assign(
          new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
          { status: 400 }
        );
      }

      const sourceBills = challans.map((c) => String(c.billNo)).join(', ');
      const notesText = input.notes?.trim()
        ? `${input.notes.trim()} (Against Challan: ${sourceBills})`
        : `Against Challan: ${sourceBills}`;

      const invoiceId = newId();
      const billDateIso = input.billDate.toISOString();

      db.prepare(
        `INSERT INTO Invoice (
        id, billNo, seriesSeq, financialYear, billDate, billTime,
        partyId, partyNameSnapshot, partyGstinSnapshot, partyDlNoSnapshot, partyStateCodeSnapshot, partyAddressSnapshot,
        isGst, gstType, subTotalPaise, lineDiscountTotalPaise, extraDiscountPaise, extraDiscountPctBps, totalDiscountPaise,
        taxableTotalPaise, cgstTotalPaise, sgstTotalPaise, igstTotalPaise, crDrNotePaise, roundOffPaise,
        netTotalPaise, amountInWords, notes, status, createdById
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
      ).run(
        invoiceId,
        billNo,
        seq,
        fy,
        billDateIso,
        input.billTime,
        partyId,
        String(party.name),
        party.gstin ? String(party.gstin) : null,
        party.dlNo ? String(party.dlNo) : null,
        String(party.stateCode),
        String(party.address ?? ''),
        input.isGst ? 1 : 0,
        calc.gstType,
        calc.subTotalPaise,
        calc.lineDiscountTotalPaise,
        calc.extraDiscountPaise,
        calc.extraDiscountPctBps,
        calc.totalDiscountPaise,
        calc.taxableTotalPaise,
        calc.cgstTotalPaise,
        calc.sgstTotalPaise,
        calc.igstTotalPaise,
        calc.crDrNotePaise,
        calc.roundOffPaise,
        calc.netTotalPaise,
        calc.amountInWords,
        notesText,
        actor.id
      );

      const insertInvItem = db.prepare(
        `INSERT INTO InvoiceItem (
        id, invoiceId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      calc.lines.forEach((line, idx) => {
        insertInvItem.run(
          newId(),
          invoiceId,
          idx + 1,
          line.itemId || null,
          line.particulars,
          line.pack,
          line.hsnCode,
          line.qtyMilli,
          line.ratePaise,
          line.grossAmountPaise,
          line.discPctBps,
          line.discAmountPaise,
          line.taxableAmountPaise,
          line.gstPctBps,
          line.cgstPaise,
          line.sgstPaise,
          line.igstPaise,
          line.lineTotalPaise,
          line.mrpPaise,
          line.invRatePaise
        );
      });

      for (const c of challans) {
        db.prepare(
          "UPDATE Challan SET status = 'INVOICED', invoiceId = ?, updatedAt = datetime('now') WHERE id = ?"
        ).run(invoiceId, String(c.id));

        appendPartyLedger(db, {
          partyId,
          txDate: billDateIso,
          txType: 'CANCEL_REVERSAL',
          creditPaise: Number(c.netTotalPaise),
          refType: 'CHALLAN_INVOICED',
          refId: String(c.id),
          refNo: String(c.billNo),
          remarks: `Challan ${String(c.billNo)} converted to Invoice ${billNo}`,
          createdById: actor.id,
        });
      }

      appendPartyLedger(db, {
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

      recordAuditLog(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'INVOICE',
        entityId: invoiceId,
        action: 'CONVERT',
        after: { invoiceNo: billNo, challanIds: input.challanIds, netTotalPaise: calc.netTotalPaise },
      });

      const created = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Invoice WHERE id = ?',
        invoiceId
      )!;
      const items = queryAll<Record<string, unknown>>(
        db,
        'SELECT * FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC',
        invoiceId
      );

      return { ...created, isGst: Boolean(created.isGst), items, party };
    }
  ).body;
}

export interface MergeChallansInput {
  challanIds: string[];
  billDate: Date;
  billTime: string;
  isGst?: boolean;
  notes?: string;
}

export function mergeChallansTx(
  input: MergeChallansInput,
  actor: { id: string; username: string },
  idempotencyKey: string | null = null
) {
  const uniqueIds = Array.from(new Set(input.challanIds));
  if (uniqueIds.length < 2) {
    throw Object.assign(new Error('Select at least 2 challans to merge'), { status: 400 });
  }
  if (Number.isNaN(input.billDate.getTime())) {
    throw Object.assign(new Error('Invalid billDate'), { status: 400 });
  }

  return runIdempotentTx(
    {
      key: idempotencyKey,
      userId: actor.id,
      method: 'POST',
      path: '/api/challans/merge',
      statusCode: 201,
    },
    (db) => {
      const settings = getOrCreateShopSettings(db);
      const placeholders = uniqueIds.map(() => '?').join(',');
      const challans = queryAll<Record<string, unknown>>(
        db,
        `SELECT * FROM Challan WHERE id IN (${placeholders}) AND deletedAt IS NULL ORDER BY billDate ASC, createdAt ASC`,
        ...uniqueIds
      );

      if (challans.length !== uniqueIds.length) {
        throw Object.assign(new Error('One or more challans not found'), { status: 404 });
      }

      const partyIds = new Set(challans.map((c) => String(c.partyId)));
      if (partyIds.size > 1) {
        throw Object.assign(
          new Error('All selected challans must belong to the same party'),
          { status: 400 }
        );
      }

      for (const c of challans) {
        if (c.status !== 'CONFIRMED') {
          throw Object.assign(
            new Error(`Challan ${String(c.billNo)} cannot be merged (status: ${String(c.status)})`),
            { status: 400 }
          );
        }
      }

      const partyId = String(challans[0].partyId);
      const party = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Party WHERE id = ? AND deletedAt IS NULL',
        partyId
      );
      if (!party) {
        throw Object.assign(new Error('Party not found'), { status: 404 });
      }

      const isGst =
        input.isGst !== undefined ? input.isGst : challans.some((c) => Boolean(c.isGst));
      const fy = getFinancialYear(input.billDate);
      const { seq, billNo } = allocateNextBillNumber(
        db,
        'CHALLAN',
        fy,
        settings.challanPrefix
      );

      // Combine identical lines (same itemId + rates/discounts/tax) using exact integer milli-units
      type AccLine = LineItemInput & { qtyMilli: number };
      const combinedMap = new Map<string, AccLine>();
      const orderedKeys: string[] = [];
      let extraDiscountPaise = 0;
      let crDrNotePaise = 0;

      const itemsByChallan = new Map<string, Array<Record<string, unknown>>>();
      for (const c of challans) {
        extraDiscountPaise += Number(c.extraDiscountPaise ?? 0);
        crDrNotePaise += Number(c.crDrNotePaise ?? 0);
        const cItems = queryAll<Record<string, unknown>>(
          db,
          'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
          String(c.id)
        );
        itemsByChallan.set(String(c.id), cItems);

        for (const it of cItems) {
          const itemId = it.itemId ? String(it.itemId) : null;
          const mergeKey = itemId
            ? [
                itemId,
                String(it.particulars),
                String(it.pack ?? ''),
                String(it.hsnCode ?? ''),
                Number(it.ratePaise),
                Number(it.discPctBps),
                Number(it.gstPctBps),
                Number(it.mrpPaise),
                Number(it.invRatePaise),
              ].join('|')
            : `custom_${newId()}`;

          const existing = combinedMap.get(mergeKey);
          if (existing) {
            existing.qtyMilli += Number(it.qtyMilli);
            existing.qty = formatQtyMilli(existing.qtyMilli);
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

      let calc: BillCalculationResult;
      try {
        calc = calculateBill({
          items: lineInputs,
          sellerStateCode: settings.stateCode,
          partyStateCode: String(party.stateCode),
          isGst,
          extraDiscountPaise,
          crDrNotePaise,
        });
      } catch (err) {
        throw Object.assign(
          new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
          { status: 400 }
        );
      }

      // Reverse each source challan's stock & party ledger before recording the merged challan
      const sourceBillNos = challans.map((c) => String(c.billNo));
      for (const c of challans) {
        const cid = String(c.id);
        const cBillNo = String(c.billNo);
        const reason = `Merged into Challan ${billNo}`;

        db.prepare(
          `UPDATE Challan
           SET status = 'CANCELLED', cancelledById = ?, cancelledAt = datetime('now'), cancelReason = ?, updatedAt = datetime('now')
           WHERE id = ?`
        ).run(actor.id, reason, cid);

        const cItems = itemsByChallan.get(cid) ?? [];
        for (const it of cItems) {
          if (it.itemId && Number(it.qtyMilli) > 0) {
            adjustItemStock(db, {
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

        appendPartyLedger(db, {
          partyId,
          txDate: new Date().toISOString(),
          txType: 'CANCEL_REVERSAL',
          creditPaise: Number(c.netTotalPaise),
          refType: 'CHALLAN',
          refId: cid,
          refNo: cBillNo,
          remarks: `Merged Challan ${cBillNo} -> ${billNo}`,
          createdById: actor.id,
        });

        recordAuditLog(db, {
          userId: actor.id,
          username: actor.username,
          entityType: 'CHALLAN',
          entityId: cid,
          action: 'CANCEL',
          before: { status: c.status },
          after: { status: 'CANCELLED', mergedInto: billNo },
        });
      }

      const mergedId = newId();
      const billDateIso = input.billDate.toISOString();
      const sourceText = `Merged from: ${sourceBillNos.join(', ')}`;
      const notesText = input.notes?.trim()
        ? `${input.notes.trim()} (${sourceText})`
        : sourceText;

      db.prepare(
        `INSERT INTO Challan (
        id, billNo, seriesSeq, financialYear, billDate, billTime,
        partyId, partyNameSnapshot, partyGstinSnapshot, partyDlNoSnapshot, partyStateCodeSnapshot, partyAddressSnapshot,
        isGst, gstType, subTotalPaise, lineDiscountTotalPaise, extraDiscountPaise, totalDiscountPaise,
        taxableTotalPaise, cgstTotalPaise, sgstTotalPaise, igstTotalPaise, crDrNotePaise, roundOffPaise,
        netTotalPaise, amountInWords, notes, status, createdById
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
      ).run(
        mergedId,
        billNo,
        seq,
        fy,
        billDateIso,
        input.billTime,
        partyId,
        String(party.name),
        party.gstin ? String(party.gstin) : null,
        party.dlNo ? String(party.dlNo) : null,
        String(party.stateCode),
        String(party.address ?? ''),
        isGst ? 1 : 0,
        calc.gstType,
        calc.subTotalPaise,
        calc.lineDiscountTotalPaise,
        calc.extraDiscountPaise,
        calc.totalDiscountPaise,
        calc.taxableTotalPaise,
        calc.cgstTotalPaise,
        calc.sgstTotalPaise,
        calc.igstTotalPaise,
        calc.crDrNotePaise,
        calc.roundOffPaise,
        calc.netTotalPaise,
        calc.amountInWords,
        notesText,
        actor.id
      );

      const insertItemStmt = db.prepare(
        `INSERT INTO ChallanItem (
        id, challanId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      calc.lines.forEach((line, index) => {
        insertItemStmt.run(
          newId(),
          mergedId,
          index + 1,
          line.itemId || null,
          line.particulars,
          line.pack,
          line.hsnCode,
          line.qtyMilli,
          line.ratePaise,
          line.grossAmountPaise,
          line.discPctBps,
          line.discAmountPaise,
          line.taxableAmountPaise,
          line.gstPctBps,
          line.cgstPaise,
          line.sgstPaise,
          line.igstPaise,
          line.lineTotalPaise,
          line.mrpPaise,
          line.invRatePaise
        );

        if (line.itemId && line.qtyMilli > 0) {
          adjustItemStock(db, {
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
      });

      appendPartyLedger(db, {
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

      recordAuditLog(db, {
        userId: actor.id,
        username: actor.username,
        entityType: 'CHALLAN',
        entityId: mergedId,
        action: 'CREATE',
        after: {
          billNo,
          partyId,
          mergedFrom: sourceBillNos,
          netTotalPaise: calc.netTotalPaise,
        },
      });

      const created = queryOne<Record<string, unknown>>(
        db,
        'SELECT * FROM Challan WHERE id = ?',
        mergedId
      )!;
      const items = queryAll<Record<string, unknown>>(
        db,
        'SELECT * FROM ChallanItem WHERE challanId = ? ORDER BY lineOrder ASC',
        mergedId
      );

      return {
        ...created,
        isGst: Boolean(created.isGst),
        items,
        party,
        mergedFrom: sourceBillNos,
      };
    }
  ).body;
}

export interface UpdateInvoiceInput {
  billDate: Date;
  billTime: string;
  isGst: boolean;
  extraDiscountPaise?: number;
  extraDiscountPctBps?: number;
  crDrNotePaise?: number;
  notes?: string;
  items: LineItemInput[];
}

export function updateInvoiceTx(
  invoiceId: string,
  input: UpdateInvoiceInput,
  actor: { id: string; username: string }
) {
  if (Number.isNaN(input.billDate.getTime())) {
    throw Object.assign(new Error('Invalid billDate'), { status: 400 });
  }

  return withTx((db) => {
    const existing = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Invoice WHERE id = ? AND deletedAt IS NULL',
      invoiceId
    );
    if (!existing) {
      throw Object.assign(new Error('Invoice not found'), { status: 404 });
    }
    if (existing.status === 'CANCELLED') {
      throw Object.assign(new Error('Cannot edit a cancelled invoice'), { status: 400 });
    }

    const settings = getOrCreateShopSettings(db);
    const partyId = String(existing.partyId);
    const party = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Party WHERE id = ?',
      partyId
    );
    if (!party) {
      throw Object.assign(new Error('Party not found'), { status: 404 });
    }

    const oldItems = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC',
      invoiceId
    );

    let calc: BillCalculationResult;
    try {
      calc = calculateBill({
        items: input.items,
        sellerStateCode: settings.stateCode,
        partyStateCode: String(party.stateCode),
        isGst: input.isGst,
        extraDiscountPaise: input.extraDiscountPaise,
        extraDiscountPctBps: input.extraDiscountPctBps,
        crDrNotePaise: input.crDrNotePaise,
      });
    } catch (err) {
      throw Object.assign(
        new Error(err instanceof Error ? err.message : 'Invalid bill calculation input'),
        { status: 400 }
      );
    }

    const billNo = String(existing.billNo);
    const billDateIso = input.billDate.toISOString();

    // Adjust item stock by the net delta between old invoice items and edited invoice items
    const oldQtyByItem = new Map<string, number>();
    for (const it of oldItems) {
      if (it.itemId) {
        const iid = String(it.itemId);
        oldQtyByItem.set(iid, (oldQtyByItem.get(iid) ?? 0) + Number(it.qtyMilli));
      }
    }
    const newQtyByItem = new Map<string, number>();
    for (const line of calc.lines) {
      if (line.itemId) {
        newQtyByItem.set(line.itemId, (newQtyByItem.get(line.itemId) ?? 0) + line.qtyMilli);
      }
    }
    const allItemIds = new Set([...oldQtyByItem.keys(), ...newQtyByItem.keys()]);
    for (const iid of allItemIds) {
      const oldQty = oldQtyByItem.get(iid) ?? 0;
      const newQty = newQtyByItem.get(iid) ?? 0;
      const stockDelta = oldQty - newQty; // + if qty decreased, - if qty increased
      if (stockDelta !== 0) {
        adjustItemStock(db, {
          itemId: iid,
          qtyDeltaMilli: stockDelta,
          txType: 'ADJUSTMENT',
          refType: 'INVOICE_EDIT',
          refId: invoiceId,
          refNo: billNo,
          remarks: `Edited Invoice ${billNo}`,
          createdById: actor.id,
        });
      }
    }

    db.prepare(
      `UPDATE Invoice
       SET billDate = ?, billTime = ?, isGst = ?, gstType = ?,
           subTotalPaise = ?, lineDiscountTotalPaise = ?, extraDiscountPaise = ?, extraDiscountPctBps = ?, totalDiscountPaise = ?,
           taxableTotalPaise = ?, cgstTotalPaise = ?, sgstTotalPaise = ?, igstTotalPaise = ?,
           crDrNotePaise = ?, roundOffPaise = ?, netTotalPaise = ?, amountInWords = ?,
           notes = ?, updatedAt = datetime('now')
       WHERE id = ?`
    ).run(
      billDateIso,
      input.billTime,
      input.isGst ? 1 : 0,
      calc.gstType,
      calc.subTotalPaise,
      calc.lineDiscountTotalPaise,
      calc.extraDiscountPaise,
      calc.extraDiscountPctBps,
      calc.totalDiscountPaise,
      calc.taxableTotalPaise,
      calc.cgstTotalPaise,
      calc.sgstTotalPaise,
      calc.igstTotalPaise,
      calc.crDrNotePaise,
      calc.roundOffPaise,
      calc.netTotalPaise,
      calc.amountInWords,
      input.notes ?? '',
      invoiceId
    );

    db.prepare('DELETE FROM InvoiceItem WHERE invoiceId = ?').run(invoiceId);
    const insertInvItem = db.prepare(
      `INSERT INTO InvoiceItem (
        id, invoiceId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    calc.lines.forEach((line, idx) => {
      insertInvItem.run(
        newId(),
        invoiceId,
        idx + 1,
        line.itemId || null,
        line.particulars,
        line.pack,
        line.hsnCode,
        line.qtyMilli,
        line.ratePaise,
        line.grossAmountPaise,
        line.discPctBps,
        line.discAmountPaise,
        line.taxableAmountPaise,
        line.gstPctBps,
        line.cgstPaise,
        line.sgstPaise,
        line.igstPaise,
        line.lineTotalPaise,
        line.mrpPaise,
        line.invRatePaise
      );
    });

    const oldNetTotalPaise = Number(existing.netTotalPaise);
    if (oldNetTotalPaise !== calc.netTotalPaise || String(existing.billDate) !== billDateIso) {
      appendPartyLedger(db, {
        partyId,
        txDate: new Date().toISOString(),
        txType: 'CANCEL_REVERSAL',
        creditPaise: oldNetTotalPaise,
        refType: 'INVOICE',
        refId: invoiceId,
        refNo: billNo,
        remarks: `Invoice ${billNo} edit reversal`,
        createdById: actor.id,
      });

      appendPartyLedger(db, {
        partyId,
        txDate: billDateIso,
        txType: 'INVOICE',
        debitPaise: calc.netTotalPaise,
        refType: 'INVOICE',
        refId: invoiceId,
        refNo: billNo,
        remarks: `Edited Invoice ${billNo}`,
        createdById: actor.id,
      });
    }

    const updated = queryOne<Record<string, unknown>>(
      db,
      'SELECT * FROM Invoice WHERE id = ?',
      invoiceId
    )!;
    const newItems = queryAll<Record<string, unknown>>(
      db,
      'SELECT * FROM InvoiceItem WHERE invoiceId = ? ORDER BY lineOrder ASC',
      invoiceId
    );

    recordAuditLog(db, {
      userId: actor.id,
      username: actor.username,
      entityType: 'INVOICE',
      entityId: invoiceId,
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
        itemsCount: newItems.length,
      },
    });

    return { ...updated, isGst: Boolean(updated.isGst), items: newItems, party };
  });
}
