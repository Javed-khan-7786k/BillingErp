import { Router } from 'express';
import { z } from 'zod';
import { CopyType } from '@balaji/shared';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';
import { extractIdempotencyKey } from '../lib/idempotency';
import {
  discPctBpsSchema,
  gstPctBpsSchema,
  nonNegativePaiseSchema,
  parseQueryDateRange,
  positiveQtySchema,
  signedPaiseSchema,
  validDateStringSchema,
} from '../lib/validation';
import {
  renderChallanPdfBuffer,
  renderDotMatrixEscpBuffer,
  renderDotMatrixText,
} from '../services/print.service';

export const invoiceRouter = Router();

invoiceRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const { from, to } = parseQueryDateRange(req.query as Record<string, unknown>);
    const result = await getDataStore().listInvoices({
      q,
      excludeCancelled: req.query.excludeCancelled === '1',
      from,
      to,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const invoice = await getDataStore().getInvoiceDetail(String(req.params.id));
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found' });
      return;
    }
    res.json(invoice);
  } catch (err) {
    next(err);
  }
});

const convertSchema = z.object({
  challanIds: z.array(z.string().min(1)).min(1),
  billDate: validDateStringSchema,
  billTime: z.string().regex(/^\d{2}:\d{2}$/),
  isGst: z.boolean().default(true),
  extraDiscountPaise: nonNegativePaiseSchema.default(0),
  extraDiscountPctBps: discPctBpsSchema.optional(),
  crDrNotePaise: signedPaiseSchema.default(0),
  notes: z.string().max(500).default(''),
});

invoiceRouter.post('/convert', requireAuth, async (req, res, next) => {
  try {
    const idempotencyKey = extractIdempotencyKey(req.headers['idempotency-key']);
    const body = convertSchema.parse(req.body);
    const invoice = await getDataStore().convertChallansToInvoice(
      {
        challanIds: body.challanIds,
        billDate: new Date(body.billDate),
        billTime: body.billTime,
        isGst: body.isGst,
        extraDiscountPaise: body.extraDiscountPaise,
        extraDiscountPctBps: body.extraDiscountPctBps,
        crDrNotePaise: body.crDrNotePaise,
        notes: body.notes,
      },
      { id: req.user!.id, username: req.user!.username },
      idempotencyKey
    );
    res.status(201).json(invoice);
  } catch (err) {
    next(err);
  }
});

const invoiceLineItemSchema = z.object({
  itemId: z.string().optional().nullable(),
  particulars: z.string().trim().min(1).max(200),
  pack: z.string().max(30).default(''),
  hsnCode: z.string().max(20).optional().nullable(),
  qty: positiveQtySchema,
  ratePaise: nonNegativePaiseSchema,
  discPctBps: discPctBpsSchema.default(0),
  gstPctBps: gstPctBpsSchema.default(0),
  mrpPaise: nonNegativePaiseSchema.default(0),
  invRatePaise: nonNegativePaiseSchema.default(0),
});

const updateInvoiceSchema = z.object({
  billDate: validDateStringSchema,
  billTime: z.string().regex(/^\d{2}:\d{2}$/),
  isGst: z.boolean(),
  extraDiscountPaise: nonNegativePaiseSchema.default(0),
  extraDiscountPctBps: discPctBpsSchema.optional(),
  crDrNotePaise: signedPaiseSchema.default(0),
  notes: z.string().max(500).default(''),
  items: z.array(invoiceLineItemSchema).min(1),
});

invoiceRouter.put('/:id', requireAuth, async (req, res, next) => {
  try {
    const body = updateInvoiceSchema.parse(req.body);
    const updated = await getDataStore().updateInvoice(
      String(req.params.id),
      {
        billDate: new Date(body.billDate),
        billTime: body.billTime,
        isGst: body.isGst,
        extraDiscountPaise: body.extraDiscountPaise,
        extraDiscountPctBps: body.extraDiscountPctBps,
        crDrNotePaise: body.crDrNotePaise,
        notes: body.notes,
        items: body.items,
      },
      { id: req.user!.id, username: req.user!.username }
    );
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.post('/:id/cancel', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const reason = z
      .object({ reason: z.string().min(2).max(250).default('Cancelled') })
      .parse(req.body ?? {}).reason;
    const updated = await getDataStore().cancelInvoice(String(req.params.id), reason, {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.delete('/:id', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const result = await getDataStore().deleteInvoice(String(req.params.id), {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

function parseCopiesParam(copyParam: unknown): CopyType[] {
  if (copyParam === 'ALL') return ['ORIGINAL', 'DUPLICATE', 'TRIPLICATE'];
  if (copyParam === 'DUPLICATE') return ['DUPLICATE'];
  if (copyParam === 'TRIPLICATE') return ['TRIPLICATE'];
  return ['ORIGINAL'];
}

invoiceRouter.get('/:id/print/escp', requireAuth, async (req, res, next) => {
  try {
    const doc = await getDataStore().loadPrintableInvoice(String(req.params.id));
    const copies = parseCopiesParam(req.query.copy);
    if (req.query.format === 'raw') {
      const buf = renderDotMatrixEscpBuffer(doc, copies, true);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="invoice-${doc.billNo}.prn"`);
      res.send(buf);
      return;
    }
    const text = copies.map((c) => renderDotMatrixText(doc, c)).join('\r\n\r\n');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(text);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id/print/pdf', requireAuth, async (req, res, next) => {
  try {
    const doc = await getDataStore().loadPrintableInvoice(String(req.params.id));
    const size = req.query.size === 'A5' ? 'A5' : 'A4';
    const copies = parseCopiesParam(req.query.copy);
    const buf = await renderChallanPdfBuffer(doc, { size, copies });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="invoice-${doc.billNo}-${size}.pdf"`
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});
