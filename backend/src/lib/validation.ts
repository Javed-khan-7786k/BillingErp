import { z } from 'zod';
import { qtyToMilli } from '@balaji/shared';

export const MAX_PAISE = 10_000_000_000; // Rs. 100 Crore upper bound
export const MIN_PAISE = -10_000_000_000;
export const MAX_QTY_MILLI = 1_000_000_000; // 1,000,000 units

/**
 * Checks whether a string is a valid YYYY-MM-DD calendar date or ISO-8601 date-time string.
 * Rejects impossible calendar dates like 2026-02-30 or "Invalid Date".
 */
export function isValidDateString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return (
      d.getUTCFullYear() === year &&
      d.getUTCMonth() + 1 === month &&
      d.getUTCDate() === day
    );
  }

  // ISO-8601 datetime (must start with YYYY-MM-DDT...)
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})T/.exec(trimmed);
  if (!isoMatch) return false;
  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  const cal = new Date(Date.UTC(year, month - 1, day));
  if (
    cal.getUTCFullYear() !== year ||
    cal.getUTCMonth() + 1 !== month ||
    cal.getUTCDate() !== day
  ) {
    return false;
  }
  const parsed = new Date(trimmed);
  return !Number.isNaN(parsed.getTime());
}

export const validDateStringSchema = z
  .string()
  .trim()
  .min(1, 'Date is required')
  .refine(isValidDateString, { message: 'Invalid date format (expected YYYY-MM-DD or ISO date)' });

export function parseQueryDateRange(query: Record<string, unknown>): {
  from?: string;
  to?: string;
} {
  let from: string | undefined;
  let to: string | undefined;

  if (typeof query.from === 'string' && query.from.trim() !== '') {
    const raw = query.from.trim();
    if (!isValidDateString(raw)) {
      throw Object.assign(new Error('Invalid "from" date'), { status: 400 });
    }
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) {
      throw Object.assign(new Error('Invalid "from" date'), { status: 400 });
    }
    from = d.toISOString();
  }

  if (typeof query.to === 'string' && query.to.trim() !== '') {
    const raw = query.to.trim();
    if (!isValidDateString(raw)) {
      throw Object.assign(new Error('Invalid "to" date'), { status: 400 });
    }
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      throw Object.assign(new Error('Invalid "to" date'), { status: 400 });
    }
    to = d.toISOString();
  }

  return { from, to };
}

/**
 * Validates positive whole-integer quantity (no decimals/floats, > 0, <= 1,000,000).
 */
export const positiveQtySchema = z
  .union([z.number(), z.string()])
  .superRefine((val, ctx) => {
    const str = typeof val === 'number' ? String(val) : val.trim();
    if (!/^\d+$/.test(str)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Quantity must be a whole number (no decimals)',
      });
      return;
    }
    try {
      const milli = qtyToMilli(str);
      if (milli <= 0 || milli > MAX_QTY_MILLI) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Quantity must be greater than 0 and within valid range',
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Invalid quantity value',
      });
    }
  });

export function safeQtyToMilli(qty: number | string): number {
  const str = typeof qty === 'number' ? String(qty) : qty.trim();
  if (!/^\d+$/.test(str)) {
    throw Object.assign(
      new Error('Quantity must be a whole number (no decimals)'),
      { status: 400 }
    );
  }
  let milli: number;
  try {
    milli = qtyToMilli(str);
  } catch (err) {
    throw Object.assign(
      new Error(err instanceof Error ? err.message : 'Invalid quantity'),
      { status: 400 }
    );
  }
  if (milli <= 0 || milli > MAX_QTY_MILLI) {
    throw Object.assign(
      new Error('Quantity must be greater than 0 and within valid range'),
      { status: 400 }
    );
  }
  return milli;
}

export const nonNegativePaiseSchema = z.number().int().min(0).max(MAX_PAISE);
export const positivePaiseSchema = z.number().int().min(1).max(MAX_PAISE);
export const signedPaiseSchema = z.number().int().min(MIN_PAISE).max(MAX_PAISE);
export const discPctBpsSchema = z.number().int().min(0).max(10000);
export const gstPctBpsSchema = z.number().int().min(0).max(5000);
