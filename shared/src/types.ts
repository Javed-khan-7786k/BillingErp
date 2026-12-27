export type UserRole = 'OWNER' | 'OPERATOR';

export type DocType = 'CHALLAN' | 'INVOICE';

export type CopyType = 'ORIGINAL' | 'DUPLICATE' | 'TRIPLICATE';

export type BillStatus = 'CONFIRMED' | 'INVOICED' | 'CANCELLED';

export type GstType = 'NONE' | 'CGST_SGST' | 'IGST';

export interface LineItemInput {
  itemId?: string | null;
  particulars: string;
  pack: string;
  hsnCode?: string | null;
  qty: number | string; // up to 3 decimal places, e.g. 4822 or 2.5
  ratePaise: number; // integer paise per unit
  discPctBps?: number; // basis points (e.g. 500 = 5.00%), default 0
  gstPctBps?: number; // basis points (e.g. 1200 = 12.00%), default 0
  mrpPaise?: number; // integer paise
  invRatePaise?: number; // integer paise
}

export interface ComputedLineItem {
  itemId?: string | null;
  particulars: string;
  pack: string;
  hsnCode: string | null;
  qtyMilli: number; // qty * 1000 as exact integer
  qtyDisplay: string;
  ratePaise: number;
  grossAmountPaise: number; // qty * rate
  discPctBps: number;
  discAmountPaise: number;
  taxableAmountPaise: number; // gross - disc
  gstPctBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
  mrpPaise: number;
  invRatePaise: number;
}

export interface BillCalculationInput {
  items: LineItemInput[];
  sellerStateCode: string;
  partyStateCode: string;
  isGst: boolean; // false = non-GST challan (as in reference)
  extraDiscountPaise?: number; // optional bill-level extra discount in paise
  extraDiscountPctBps?: number; // optional bill-level extra discount in basis points (e.g. 500 = 5.00%)
  crDrNotePaise?: number; // signed integer paise (+ for Debit note, - for Credit note)
}

export interface BillCalculationResult {
  lines: ComputedLineItem[];
  gstType: GstType;
  subTotalPaise: number; // sum of line gross amounts
  lineDiscountTotalPaise: number; // sum of line discounts
  extraDiscountPctBps: number; // bill-level extra discount % in basis points
  extraDiscountPaise: number; // bill-level discount
  totalDiscountPaise: number; // lineDiscountTotal + extraDiscount
  taxableTotalPaise: number; // subTotal - totalDiscount
  cgstTotalPaise: number;
  sgstTotalPaise: number;
  igstTotalPaise: number;
  crDrNotePaise: number;
  preRoundTotalPaise: number;
  roundOffPaise: number; // e.g. -20 for -0.20
  netTotalPaise: number; // rounded to nearest rupee (multiple of 100 paise)
  amountInWords: string;
  itemsCount: number;
}

export interface ShopSettingsDTO {
  id: string;
  shopName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateName: string;
  stateCode: string;
  gstin: string;
  dlNo: string;
  phone: string;
  jurisdiction: string;
  challanPrefix: string;
  invoicePrefix: string;
  defaultIsGst: boolean;
  backupCopyDir?: string;
}
