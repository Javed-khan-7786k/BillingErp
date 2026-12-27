import { Router } from 'express';
import { getDataStore } from '../lib/datastore';
import { requireAuth } from '../lib/auth';
import { parseQueryDateRange } from '../lib/validation';

export const reportRouter = Router();

function parseDateRange(req: { query: Record<string, unknown> }) {
  return parseQueryDateRange(req.query);
}

reportRouter.get('/dashboard', requireAuth, async (_req, res, next) => {
  try {
    res.json(await getDataStore().getDashboardReport());
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/sales', requireAuth, async (req, res, next) => {
  try {
    const docType = req.query.docType === 'INVOICE' ? 'INVOICE' : 'CHALLAN';
    res.json(await getDataStore().getSalesReport(docType, parseDateRange(req)));
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/party-wise', requireAuth, async (req, res, next) => {
  try {
    res.json(await getDataStore().getPartyWiseReport(parseDateRange(req)));
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/item-wise', requireAuth, async (req, res, next) => {
  try {
    res.json(await getDataStore().getItemWiseReport(parseDateRange(req)));
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/stock', requireAuth, async (_req, res, next) => {
  try {
    res.json(await getDataStore().getStockReport());
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/gst-summary', requireAuth, async (req, res, next) => {
  try {
    res.json(await getDataStore().getGstSummaryReport(parseDateRange(req)));
  } catch (err) {
    next(err);
  }
});
