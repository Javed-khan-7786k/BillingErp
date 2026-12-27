import { describe, expect, it } from 'vitest';
import {
  amountInIndianWords,
  calculateBill,
  determineGstType,
  formatBillNumber,
  formatIndianPaise,
  getFinancialYear,
  paiseToRupeesStr,
  rupeesToPaise,
} from '@balaji/shared';

describe('Reference Challan Billing Math (SHRI BALAJI A000696)', () => {
  it('computes exact non-GST challan matching reference document', () => {
    const result = calculateBill({
      sellerStateCode: '09',
      partyStateCode: '09',
      isGst: false,
      items: [
        {
          particulars: 'FL SHARP (10*70) 2411',
          pack: '2',
          qty: 4822,
          ratePaise: rupeesToPaise('2.60'),
          discPctBps: 0,
          gstPctBps: 1200, // ignored when isGst = false
          mrpPaise: 0,
          invRatePaise: 0,
        },
      ],
    });

    expect(result.gstType).toBe('NONE');
    expect(result.lines[0].grossAmountPaise).toBe(1253720);
    expect(paiseToRupeesStr(result.subTotalPaise)).toBe('12537.20');
    expect(result.cgstTotalPaise).toBe(0);
    expect(result.sgstTotalPaise).toBe(0);
    expect(result.igstTotalPaise).toBe(0);
    expect(paiseToRupeesStr(result.roundOffPaise)).toBe('-0.20');
    expect(paiseToRupeesStr(result.netTotalPaise)).toBe('12537.00');
    expect(result.amountInWords).toBe(
      'Rs. Twelve Thousand Five Hundred and Thirty Seven only'
    );
    expect(result.itemsCount).toBe(1);
  });
});

describe('GST Split & Discount Order (Qty x Rate -> Discount -> GST -> Round-off)', () => {
  it('splits into CGST + SGST for intra-state (09 -> 09)', () => {
    expect(determineGstType(true, '09', '09')).toBe('CGST_SGST');

    const result = calculateBill({
      sellerStateCode: '09',
      partyStateCode: '09',
      isGst: true,
      items: [
        {
          particulars: 'ITEM A',
          pack: '10',
          qty: 10,
          ratePaise: 10000, // Rs 100.00 -> gross 1000.00
          discPctBps: 1000, // 10% -> discount 100.00, taxable 900.00
          gstPctBps: 1800, // 18% on 900.00 -> 162.00 -> CGST 81.00 + SGST 81.00
        },
      ],
    });

    expect(result.gstType).toBe('CGST_SGST');
    expect(result.subTotalPaise).toBe(100000);
    expect(result.totalDiscountPaise).toBe(10000);
    expect(result.taxableTotalPaise).toBe(90000);
    expect(result.cgstTotalPaise).toBe(8100);
    expect(result.sgstTotalPaise).toBe(8100);
    expect(result.igstTotalPaise).toBe(0);
    expect(result.roundOffPaise).toBe(0);
    expect(result.netTotalPaise).toBe(106200);
  });

  it('uses IGST for inter-state (09 -> 07)', () => {
    expect(determineGstType(true, '09', '07')).toBe('IGST');

    const result = calculateBill({
      sellerStateCode: '09',
      partyStateCode: '07',
      isGst: true,
      items: [
        {
          particulars: 'ITEM B',
          pack: '1',
          qty: 5,
          ratePaise: 2050, // 20.50 -> gross 102.50
          discPctBps: 0,
          gstPctBps: 1200, // 12% of 102.50 = 12.30
        },
      ],
    });

    expect(result.gstType).toBe('IGST');
    expect(result.cgstTotalPaise).toBe(0);
    expect(result.sgstTotalPaise).toBe(0);
    expect(result.igstTotalPaise).toBe(1230);
    // pre-round = 102.50 + 12.30 = 114.80 -> rounds up to 115.00 (+0.20)
    expect(result.preRoundTotalPaise).toBe(11480);
    expect(result.roundOffPaise).toBe(20);
    expect(result.netTotalPaise).toBe(11500);
  });

  it('handles CR/DR note and extra bill discount accurately', () => {
    const result = calculateBill({
      sellerStateCode: '09',
      partyStateCode: '09',
      isGst: true,
      extraDiscountPaise: 5000, // Rs 50.00 extra discount
      crDrNotePaise: -2000, // Rs 20.00 credit note
      items: [
        {
          particulars: 'ITEM C',
          pack: '1',
          qty: 10,
          ratePaise: 5000, // gross 500.00
          discPctBps: 0,
          gstPctBps: 500, // 5% on (500 - 50 = 450) = 22.50 -> CGST 11.25 + SGST 11.25
        },
      ],
    });

    expect(result.taxableTotalPaise).toBe(45000);
    expect(result.cgstTotalPaise).toBe(1125);
    expect(result.sgstTotalPaise).toBe(1125);
    // 450.00 + 22.50 - 20.00 = 452.50 -> rounds half-up to 453.00 (+0.50)
    expect(result.preRoundTotalPaise).toBe(45250);
    expect(result.roundOffPaise).toBe(50);
    expect(result.netTotalPaise).toBe(45300);
  });

  it('computes extra bill discount percentage (extraDiscountPctBps) before GST', () => {
    const result = calculateBill({
      sellerStateCode: '09',
      partyStateCode: '09',
      isGst: true,
      extraDiscountPctBps: 500, // 5%
      items: [
        {
          particulars: 'ITEM D',
          pack: '1',
          qty: 10,
          ratePaise: 10000, // gross 1000.00
          discPctBps: 0,
          gstPctBps: 1200, // 12% on (1000 - 50 = 950) = 114.00 -> CGST 57.00 + SGST 57.00
        },
      ],
    });

    expect(result.extraDiscountPctBps).toBe(500);
    expect(result.extraDiscountPaise).toBe(5000);
    expect(result.totalDiscountPaise).toBe(5000);
    expect(result.taxableTotalPaise).toBe(95000);
    expect(result.cgstTotalPaise).toBe(5700);
    expect(result.sgstTotalPaise).toBe(5700);
    expect(result.netTotalPaise).toBe(106400);
  });
});

describe('Indian Number-to-Words, Formatting & FY Series', () => {
  it('formats Indian words for Lakh and Crore accurately', () => {
    expect(amountInIndianWords(0)).toBe('Rs. Zero only');
    expect(amountInIndianWords(1253700)).toBe(
      'Rs. Twelve Thousand Five Hundred and Thirty Seven only'
    );
    expect(amountInIndianWords(14500000)).toBe(
      'Rs. One Lakh Forty Five Thousand only'
    );
    expect(amountInIndianWords(250750000)).toBe(
      'Rs. Twenty Five Lakh Seven Thousand Five Hundred only'
    );
    expect(amountInIndianWords(2507500000)).toBe(
      'Rs. Two Crore Fifty Lakh Seventy Five Thousand only'
    );
    expect(amountInIndianWords(101050)).toBe(
      'Rs. One Thousand and Ten and Fifty Paise only'
    );
  });

  it('formats Indian commas properly', () => {
    expect(formatIndianPaise(1253720, true)).toBe('₹12,537.20');
    expect(formatIndianPaise(125372000, false)).toBe('12,53,720.00');
  });

  it('computes Indian Financial Year and bill series correctly', () => {
    expect(getFinancialYear(new Date('2026-04-01'))).toBe('2026-27');
    expect(getFinancialYear(new Date('2026-03-31'))).toBe('2025-26');
    expect(formatBillNumber('A', 696)).toBe('A000696');
  });
});
