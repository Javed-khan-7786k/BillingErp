import './env';
import bcrypt from 'bcryptjs';
import { calculateBill, getFinancialYear, rupeesToPaise } from '@balaji/shared';
import { getDb, newId, queryOne, withTx } from './db';
import { isMongoEnabled } from './db-config';
import { getDataStore } from './datastore';

export async function ensureSqliteSeeded(): Promise<void> {
  const db = getDb();
  const userCount = queryOne<{ cnt: number }>(db, 'SELECT COUNT(*) AS cnt FROM User');
  if (userCount && Number(userCount.cnt) > 0) {
    return;
  }

  const ownerHash = await bcrypt.hash('owner123', 10);
  const operHash = await bcrypt.hash('oper123', 10);

  withTx((tx) => {
    // Re-check inside lock
    const check = queryOne<{ cnt: number }>(tx, 'SELECT COUNT(*) AS cnt FROM User');
    if (check && Number(check.cnt) > 0) return;

    // 1. Shop Settings
    tx.prepare(
      `INSERT OR IGNORE INTO ShopSettings
       (id, shopName, addressLine1, addressLine2, city, stateName, stateCode, gstin, dlNo, phone, jurisdiction, challanPrefix, invoicePrefix, defaultIsGst)
       VALUES ('default', 'SHRI BALAJI', 'Sahabganj, Main Market', 'Near Ghantaghar', 'GORAKHPUR', 'UTTAR PRADESH', '09', '09ABCPB1234L1Z5', 'UP-GKP-20B/21B-2411', '9839000000', 'GORAKHPUR', 'A', 'INV', 0)`
    ).run();

    // 2. Users
    const ownerId = newId();
    const operId = newId();
    tx.prepare(
      `INSERT INTO User (id, username, name, passwordHash, role, mustChangePassword) VALUES (?, 'owner', 'Rajesh Agrawal (Owner)', ?, 'OWNER', 1)`
    ).run(ownerId, ownerHash);
    tx.prepare(
      `INSERT INTO User (id, username, name, passwordHash, role, mustChangePassword) VALUES (?, 'operator', 'Amit Verma (Operator)', ?, 'OPERATOR', 1)`
    ).run(operId, operHash);

    // 3. Parties
    const kashyapId = newId();
    tx.prepare(
      `INSERT INTO Party (id, name, stateCode, address, phone, creditLimitPaise, openingBalancePaise)
       VALUES (?, 'KASHYAP TRADERS', '09', 'Golghar, Gorakhpur (U.P.)', '9415001122', ?, 0)`
    ).run(kashyapId, rupeesToPaise('100000'));

    tx.prepare(
      `INSERT INTO Party (id, name, gstin, dlNo, stateCode, address, phone, creditLimitPaise, openingBalancePaise)
       VALUES (?, 'GUPTA PHARMA & SURGICALS', '09AABCG1234F1Z5', 'UP-LKO-20B-8812', '09', 'Aminabad, Lucknow (U.P.)', '9839112233', ?, ?)`
    ).run(newId(), rupeesToPaise('250000'), rupeesToPaise('15000'));

    tx.prepare(
      `INSERT INTO Party (id, name, gstin, dlNo, stateCode, address, phone, creditLimitPaise, openingBalancePaise)
       VALUES (?, 'DELHI MEDITECH DISTRIBUTORS', '07AAACD9876K1Z2', 'DL-ND-21B-4409', '07', 'Bhagirath Place, Chandni Chowk, New Delhi', '9811223344', ?, 0)`
    ).run(newId(), rupeesToPaise('500000'));

    // 4. Items
    const flSharpId = newId();
    tx.prepare(
      `INSERT INTO Item (id, name, hsnCode, unit, packSize, defaultRatePaise, mrpPaise, invRatePaise, gstPctBps, stockMilli, minStockMilli)
       VALUES (?, 'FL SHARP (10*70) 2411', '3004', 'PCS', '2', ?, 0, 0, 1200, 10000000, 1000000)`
    ).run(flSharpId, rupeesToPaise('2.60'));
    tx.prepare(
      `INSERT INTO StockLedger (id, itemId, txType, qtyDeltaMilli, balanceAfterMilli, remarks, createdById)
       VALUES (?, ?, 'OPENING', 10000000, 10000000, 'Opening stock', ?)`
    ).run(newId(), flSharpId, ownerId);

    const extraItems = [
      ['SURGICAL GLOVES 7.5', '4015', 'BOX', '50', rupeesToPaise('145.00'), rupeesToPaise('180.00'), rupeesToPaise('145.00'), 1200, 500000, 50000],
      ['DISPOSABLE SYRINGE 5ML', '9018', 'BOX', '100', rupeesToPaise('210.00'), rupeesToPaise('280.00'), rupeesToPaise('210.00'), 1200, 300000, 40000],
      ['COTTON ROLL 500GM', '3005', 'PCS', '1', rupeesToPaise('165.00'), rupeesToPaise('210.00'), rupeesToPaise('165.00'), 500, 250000, 30000],
      ['PARACETAMOL 650MG TAB', '3004', 'BOX', '10*15', rupeesToPaise('18.50'), rupeesToPaise('30.00'), rupeesToPaise('18.50'), 1200, 1200000, 150000],
    ] as const;

    for (const [name, hsn, unit, pack, rate, mrp, invRate, gst, stock, minStock] of extraItems) {
      const id = newId();
      tx.prepare(
        `INSERT INTO Item (id, name, hsnCode, unit, packSize, defaultRatePaise, mrpPaise, invRatePaise, gstPctBps, stockMilli, minStockMilli)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, name, hsn, unit, pack, rate, mrp, invRate, gst, stock, minStock);
      tx.prepare(
        `INSERT INTO StockLedger (id, itemId, txType, qtyDeltaMilli, balanceAfterMilli, remarks, createdById)
         VALUES (?, ?, 'OPENING', ?, ?, 'Opening stock', ?)`
      ).run(newId(), id, stock, stock, ownerId);
    }

    // 5. Reference Challan A000696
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
    tx.prepare(
      `INSERT INTO Challan (
        id, billNo, seriesSeq, financialYear, billDate, billTime,
        partyId, partyNameSnapshot, partyStateCodeSnapshot, partyAddressSnapshot,
        isGst, gstType, subTotalPaise, lineDiscountTotalPaise, extraDiscountPaise, totalDiscountPaise,
        taxableTotalPaise, cgstTotalPaise, sgstTotalPaise, igstTotalPaise, crDrNotePaise, roundOffPaise,
        netTotalPaise, amountInWords, notes, status, createdById
      ) VALUES (?, 'A000696', 696, ?, ?, '14:30', ?, 'KASHYAP TRADERS', '09', 'Golghar, Gorakhpur (U.P.)',
        0, ?, ?, 0, 0, 0, ?, 0, 0, 0, 0, ?, ?, ?, 'Sample reference challan', 'CONFIRMED', ?)`
    ).run(
      challanId,
      fy,
      billDateIso,
      kashyapId,
      calc.gstType,
      calc.subTotalPaise,
      calc.taxableTotalPaise,
      calc.roundOffPaise,
      calc.netTotalPaise,
      calc.amountInWords,
      ownerId
    );

    const line = calc.lines[0];
    tx.prepare(
      `INSERT INTO ChallanItem (
        id, challanId, lineOrder, itemId, particulars, pack, hsnCode,
        qtyMilli, ratePaise, grossAmountPaise, discPctBps, discAmountPaise,
        taxableAmountPaise, gstPctBps, cgstPaise, sgstPaise, igstPaise,
        lineTotalPaise, mrpPaise, invRatePaise
      ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, 0, 0, 0, ?, 0, 0)`
    ).run(
      newId(),
      challanId,
      flSharpId,
      line.particulars,
      line.pack,
      line.hsnCode,
      line.qtyMilli,
      line.ratePaise,
      line.grossAmountPaise,
      line.taxableAmountPaise,
      line.lineTotalPaise
    );

    const newStock = 10000000 - 4822000;
    tx.prepare('UPDATE Item SET stockMilli = ? WHERE id = ?').run(newStock, flSharpId);
    tx.prepare(
      `INSERT INTO StockLedger (id, itemId, txType, qtyDeltaMilli, balanceAfterMilli, refType, refId, refNo, remarks, createdById)
       VALUES (?, ?, 'OUT', -4822000, ?, 'CHALLAN', ?, 'A000696', 'Sample Challan A000696 to KASHYAP TRADERS', ?)`
    ).run(newId(), flSharpId, newStock, challanId, ownerId);

    tx.prepare(
      `INSERT INTO PartyLedger (id, partyId, txDate, txType, debitPaise, creditPaise, refType, refId, refNo, remarks, createdById)
       VALUES (?, ?, ?, 'CHALLAN', ?, 0, 'CHALLAN', ?, 'A000696', 'Challan A000696', ?)`
    ).run(newId(), kashyapId, billDateIso, calc.netTotalPaise, challanId, ownerId);

    // 6. Bill Series starting at A000697 & INV000001
    tx.prepare(
      `INSERT INTO BillSeries (id, docType, financialYear, prefix, nextSeq) VALUES (?, 'CHALLAN', ?, 'A', 697)`
    ).run(newId(), fy);
    tx.prepare(
      `INSERT INTO BillSeries (id, docType, financialYear, prefix, nextSeq) VALUES (?, 'INVOICE', ?, 'INV', 1)`
    ).run(newId(), fy);
  });

  console.log('[Shri Balaji] Initialized local SQLite DB with sample Challan A000696.');
}

export async function ensureSeeded(): Promise<void> {
  if (isMongoEnabled()) {
    await getDataStore().ensureSeeded();
    return;
  }
  await ensureSqliteSeeded();
}

if (require.main === module) {
  ensureSeeded()
    .then(() => {
      console.log('Seed check complete.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
