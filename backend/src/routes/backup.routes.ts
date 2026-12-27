import { Router } from 'express';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole } from '../lib/auth';

export const backupRouter = Router();

backupRouter.get('/list', requireAuth, requireRole('OWNER'), async (_req, res, next) => {
  try {
    res.json(await getDataStore().listBackups());
  } catch (err) {
    next(err);
  }
});

backupRouter.post('/run', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const result = await getDataStore().runBackup('manual', {
      id: req.user!.id,
      username: req.user!.username,
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

backupRouter.get('/:file/download', requireAuth, requireRole('OWNER'), (req, res, next) => {
  try {
    const filename = String(req.params.file);
    const fullPath = getDataStore().resolveBackupFile(filename);
    if (!fullPath) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    res.download(fullPath, filename);
  } catch (err) {
    next(err);
  }
});
