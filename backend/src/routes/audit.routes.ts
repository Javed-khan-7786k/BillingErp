import { Router } from 'express';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';

export const auditRouter = Router();

auditRouter.get('/', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const entityType = typeof req.query.entityType === 'string' ? req.query.entityType : undefined;
    res.json(await getDataStore().listAuditLogs(entityType));
  } catch (err) {
    next(err);
  }
});
