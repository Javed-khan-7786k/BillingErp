import {
  BillCalculationInput,
  BillCalculationResult,
  ComputedLineItem,
  GstType,
  LineItemInput,
} from './types';

/**
 * Convert a rupee decimal string or number to integer paise safely without float drift.
 * E.g. "12537.20" -> 1253720, "2.60" -> 260, "-0.20" -> -20
 */
export function rupeesToPaise(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('Invalid rupee number');
    return Math.round(input * 100);
  }
  const trimmed = input.trim();
  if (!trimmed) return 0;
  const neg = trimmed.startsWith('-');
  const absStr = neg ? trimmed.slice(1) : trimmed;
  if (!/^\d+(\.\d+)?$/.test(absStr)) {
    throw new Error(`Invalid rupee string: "${input}"`);
  }
  const [wholePart, fracPart = ''] = absStr.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const thirdDigit = fracPart.length >= 3 ? Number(fracPart[2]) : 0;
  let paise = Number(wholePart) * 100 + Number(paddedFrac);
  if (thirdDigit >= 5) paise += 1;
  return neg ? -paise : paise;
}

/**
 * Convert integer paise to fixed 2-decimal rupee string (without currency symbol).
 * E.g. 1253720 -> "12537.20", -20 -> "-0.20"
 */
export function paiseToRupeesStr(paise: number): string {
  const safe = Math.round(paise);
  const neg = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Format integer paise in Indian numbering system (12,53,720.00).
 */
export function formatIndianPaise(paise: number, withSymbol = false): string {
  const safe = Math.round(paise);
  const neg = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const wholeStr = String(whole);
  let formattedWhole: string;
  if (wholeStr.length <= 3) {
    formattedWhole = wholeStr;
  } else {
    const last3 = wholeStr.slice(-3);
    const rest = wholeStr.slice(0, -3);
    const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedWhole = `${groupedRest},${last3}`;
  }
  const prefix = `${neg ? '-' : ''}${withSymbol ? '₹' : ''}`;
  return `${prefix}${formattedWhole}.${frac}`;
}

/**
 * Convert quantity (string or number, up to 3 decimal places) to integer milli-units.
 * E.g. 4822 -> 4822000, 1.5 -> 1500
 */
export function qtyToMilli(qty: number | string): number {
  if (typeof qty === 'number') {
    if (!Number.isFinite(qty) || qty < 0) throw new Error(`Invalid qty: ${qty}`);
    return Math.round(qty * 1000);
  }
  const trimmed = qty.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid qty string: "${qty}"`);
  }
  const [whole, frac = ''] = trimmed.split('.');
  const padded = (frac + '000').slice(0, 3);
  return Number(whole) * 1000 + Number(padded);
}

/**
 * Format milli-units cleanly: 4822000 -> "4822", 1500 -> "1.5", 1250 -> "1.25"
 */
export function formatQtyMilli(qtyMilli: number): string {
  const whole = Math.floor(qtyMilli / 1000);
  const frac = qtyMilli % 1000;
  if (frac === 0) return String(whole);
  const fracStr = String(frac).padStart(3, '0').replace(/0+$/, '');
  return `${whole}.${fracStr}`;
}

/**
 * Half-up BigInt division: round(numerator / denominator)
 */
function divRoundHalfUp(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new Error('Denominator must be positive');
  const neg = numerator < 0n;
  const absNum = neg ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return Number(neg ? -rounded : rounded);
}

export function determineGstType(
  isGst: boolean,
  sellerStateCode: string,
  partyStateCode: string
): GstType {
  if (!isGst) return 'NONE';
  const s = sellerStateCode.trim().padStart(2, '0');
  const p = (partyStateCode || sellerStateCode).trim().padStart(2, '0');
  return s === p ? 'CGST_SGST' : 'IGST';
}

/**
 * Compute all line items, discounts, GST split, CR/DR note, round-off, and net total.
 * Order:
 * 1. Gross Amount = Qty x Rate (in integer paise)
 * 2. Line Discount = Gross x discPctBps / 10000
 * 3. Line Taxable = Gross - Line Discount
 * 4. Optional Bill Extra Discount is deducted proportionally across taxable lines (or from subtotal) before GST
 * 5. GST = Taxable x gstPctBps / 10000 (split half/half for CGST+SGST, or full for IGST; 0 if isGst=false)
 * 6. Pre-round Total = Taxable Total + CGST + SGST + IGST + CR/DR Note
 * 7. Round-off = Nearest Rupee (multiple of 100 paise) - Pre-round Total
 * 8. Net Total = Pre-round Total + Round-off
 */
export function calculateBill(input: BillCalculationInput): BillCalculationResult {
  const gstType = determineGstType(
    input.isGst,
    input.sellerStateCode,
    input.partyStateCode
  );
  const extraDiscountPctBps = Math.min(
    10000,
    Math.max(0, Math.round(input.extraDiscountPctBps ?? 0))
  );
  const crDrNotePaise = Math.round(input.crDrNotePaise ?? 0);

  let subTotalPaise = 0;
  let lineDiscountTotalPaise = 0;

  // Step 1-3: Gross and line-level discounts
  const prelim = input.items.map((item: LineItemInput) => {
    const qtyMilli = qtyToMilli(item.qty);
    const ratePaise = Math.round(item.ratePaise);
    const discPctBps = Math.max(0, Math.round(item.discPctBps ?? 0));
    const gstPctBps = input.isGst ? Math.max(0, Math.round(item.gstPctBps ?? 0)) : 0;

    // Exact integer paise: (qtyMilli * ratePaise) / 1000
    const grossAmountPaise = divRoundHalfUp(
      BigInt(qtyMilli) * BigInt(ratePaise),
      1000n
    );
    const discAmountPaise = divRoundHalfUp(
      BigInt(grossAmountPaise) * BigInt(discPctBps),
      10000n
    );
    const taxableBeforeExtra = Math.max(0, grossAmountPaise - discAmountPaise);

    subTotalPaise += grossAmountPaise;
    lineDiscountTotalPaise += discAmountPaise;

    return {
      item,
      qtyMilli,
      ratePaise,
      grossAmountPaise,
      discPctBps,
      discAmountPaise,
      taxableBeforeExtra,
      gstPctBps,
    };
  });

  const taxableBeforeExtraSum = prelim.reduce((acc, l) => acc + l.taxableBeforeExtra, 0);
  const resolvedExtraDiscountPaise =
    input.extraDiscountPctBps !== undefined
      ? divRoundHalfUp(
          BigInt(taxableBeforeExtraSum) * BigInt(extraDiscountPctBps),
          10000n
        )
      : Math.max(0, Math.round(input.extraDiscountPaise ?? 0));
  const clampedExtraDiscount = Math.min(resolvedExtraDiscountPaise, taxableBeforeExtraSum);

  // Allocate extra discount proportionally for GST accuracy while preserving exact sum
  let remainingExtra = clampedExtraDiscount;
  let cgstTotalPaise = 0;
  let sgstTotalPaise = 0;
  let igstTotalPaise = 0;

  const lines: ComputedLineItem[] = prelim.map((p, idx) => {
    let allocatedExtra = 0;
    if (clampedExtraDiscount > 0 && taxableBeforeExtraSum > 0) {
      if (idx === prelim.length - 1) {
        allocatedExtra = remainingExtra;
      } else {
        allocatedExtra = divRoundHalfUp(
          BigInt(clampedExtraDiscount) * BigInt(p.taxableBeforeExtra),
          BigInt(taxableBeforeExtraSum)
        );
        allocatedExtra = Math.min(allocatedExtra, remainingExtra, p.taxableBeforeExtra);
        remainingExtra -= allocatedExtra;
      }
    }

    const lineTaxableAfterExtra = Math.max(0, p.taxableBeforeExtra - allocatedExtra);

    let cgstPaise = 0;
    let sgstPaise = 0;
    let igstPaise = 0;

    if (gstType === 'CGST_SGST' && p.gstPctBps > 0) {
      const totalLineGst = divRoundHalfUp(
        BigInt(lineTaxableAfterExtra) * BigInt(p.gstPctBps),
        10000n
      );
      cgstPaise = Math.floor(totalLineGst / 2);
      sgstPaise = totalLineGst - cgstPaise;
    } else if (gstType === 'IGST' && p.gstPctBps > 0) {
      igstPaise = divRoundHalfUp(
        BigInt(lineTaxableAfterExtra) * BigInt(p.gstPctBps),
        10000n
      );
    }

    cgstTotalPaise += cgstPaise;
    sgstTotalPaise += sgstPaise;
    igstTotalPaise += igstPaise;

    const lineTotalPaise = lineTaxableAfterExtra + cgstPaise + sgstPaise + igstPaise;

    return {
      itemId: p.item.itemId ?? null,
      particulars: p.item.particulars.trim(),
      pack: (p.item.pack ?? '').trim(),
      hsnCode: p.item.hsnCode ? p.item.hsnCode.trim() : null,
      qtyMilli: p.qtyMilli,
      qtyDisplay: formatQtyMilli(p.qtyMilli),
      ratePaise: p.ratePaise,
      grossAmountPaise: p.grossAmountPaise,
      discPctBps: p.discPctBps,
      discAmountPaise: p.discAmountPaise,
      taxableAmountPaise: p.taxableBeforeExtra,
      gstPctBps: p.gstPctBps,
      cgstPaise,
      sgstPaise,
      igstPaise,
      lineTotalPaise,
      mrpPaise: Math.round(p.item.mrpPaise ?? 0),
      invRatePaise: Math.round(p.item.invRatePaise ?? 0),
    };
  });

  const totalDiscountPaise = lineDiscountTotalPaise + clampedExtraDiscount;
  const taxableTotalPaise = Math.max(0, subTotalPaise - totalDiscountPaise);
  const preRoundTotalPaise =
    taxableTotalPaise + cgstTotalPaise + sgstTotalPaise + igstTotalPaise + crDrNotePaise;

  // Round to nearest rupee (100 paise): half-up for >= 50 paise
  const netRupees = divRoundHalfUp(BigInt(preRoundTotalPaise), 100n);
  const netTotalPaise = netRupees * 100;
  const roundOffPaise = netTotalPaise - preRoundTotalPaise;

  return {
    lines,
    gstType,
    subTotalPaise,
    lineDiscountTotalPaise,
    extraDiscountPctBps,
    extraDiscountPaise: clampedExtraDiscount,
    totalDiscountPaise,
    taxableTotalPaise,
    cgstTotalPaise,
    sgstTotalPaise,
    igstTotalPaise,
    crDrNotePaise,
    preRoundTotalPaise,
    roundOffPaise,
    netTotalPaise,
    amountInWords: amountInIndianWords(netTotalPaise),
    itemsCount: lines.length,
  };
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seven' + 'ty',
  'Eighty',
  'Ninety',
];

function twoDigitsToWords(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o === 0 ? TENS[t] : `${TENS[t]} ${ONES[o]}`;
}

/**
 * Convert an integer >= 0 to Indian numbering words (Thousand, Lakh, Crore).
 * Matches reference style:
 * 12537 -> "Twelve Thousand Five Hundred and Thirty Seven"
 */
export function integerToIndianWords(num: number): string {
  const n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero';

  const parts: string[] = [];

  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const remainder = n % 100;

  if (crore > 0) {
    // Recursively handle crores >= 100 (e.g. 100 Crore)
    parts.push(`${crore >= 100 ? integerToIndianWords(crore) : twoDigitsToWords(crore)} Crore`);
  }
  if (lakh > 0) {
    parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  }
  if (thousand > 0) {
    parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  }
  if (hundred > 0) {
    parts.push(`${ONES[hundred]} Hundred`);
  }
  if (remainder > 0) {
    if (parts.length > 0) {
      parts.push(`and ${twoDigitsToWords(remainder)}`);
    } else {
      parts.push(twoDigitsToWords(remainder));
    }
  }

  return parts.join(' ');
}

/**
 * Convert paise amount to Indian Rupee words:
 * 1253700 -> "Rs. Twelve Thousand Five Hundred and Thirty Seven only"
 * 1253750 -> "Rs. Twelve Thousand Five Hundred and Thirty Seven and Fifty Paise only"
 */
export function amountInIndianWords(paise: number): string {
  const safe = Math.round(paise);
  if (safe === 0) return 'Rs. Zero only';
  const neg = safe < 0;
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const remPaise = abs % 100;

  const prefix = neg ? 'Minus Rs. ' : 'Rs. ';
  if (remPaise === 0) {
    return `${prefix}${integerToIndianWords(rupees)} only`;
  }
  if (rupees === 0) {
    return `${prefix}${twoDigitsToWords(remPaise)} Paise only`;
  }
  return `${prefix}${integerToIndianWords(rupees)} and ${twoDigitsToWords(remPaise)} Paise only`;
}

/**
 * Compute Indian Financial Year string for a given Date.
 * April 1 to March 31 -> e.g. 2026-04-01 => "2026-27", 2026-02-15 => "2025-26"
 */
export function getFinancialYear(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1..12
  if (month >= 4) {
    return `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
  }
  return `${year - 1}-${String(year % 100).padStart(2, '0')}`;
}

/**
 * Format bill number from series prefix and integer sequence.
 * E.g. ("A", 696) -> "A000696"
 */
export function formatBillNumber(prefix: string, seq: number, padLength = 6): string {
  return `${prefix}${String(seq).padStart(padLength, '0')}`;
}
