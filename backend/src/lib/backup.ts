import fs from 'node:fs';
import path from 'node:path';
import { checkDbIntegrity, getDataDir, getDb, queryOne } from './db';

export const BACKUP_FILENAME_REGEX = /^backup-\d{8}-\d{6}(?:-\d+)?\.db$/;
const MAX_BACKUPS_TO_KEEP = 30;
const AUTO_BACKUP_INTERVAL_MS = 12 * 60 * 60 * 1000;

export interface BackupFileInfo {
  file: string;
  sizeBytes: number;
  createdAt: string;
}

export interface CreateBackupResult {
  file: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
  copiedTo?: string;
  copyWarning?: string;
}

export function getBackupsDir(): string | null {
  const dataDir = getDataDir();
  if (!dataDir) return null;
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function formatBackupTimestamp(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${mi}${ss}`;
}

function getBackupCopyDirFromSettings(): string {
  try {
    const db = getDb();
    const row = queryOne<{ backupCopyDir?: string }>(
      db,
      'SELECT backupCopyDir FROM ShopSettings WHERE id = ?',
      'default'
    );
    return String(row?.backupCopyDir ?? '').trim();
  } catch {
    return '';
  }
}

export function listBackups(): BackupFileInfo[] {
  const backupsDir = getBackupsDir();
  if (!backupsDir || !fs.existsSync(backupsDir)) return [];

  const entries = fs
    .readdirSync(backupsDir)
    .filter((name) => BACKUP_FILENAME_REGEX.test(name));

  const infos: BackupFileInfo[] = [];
  for (const name of entries) {
    const full = path.join(backupsDir, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        infos.push({
          file: name,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
        });
      }
    } catch {
      // ignore unreadable entry
    }
  }

  infos.sort((a, b) => {
    const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return b.file.localeCompare(a.file);
  });
  return infos;
}

export function pruneOldBackups(keepCount = MAX_BACKUPS_TO_KEEP): void {
  const backupsDir = getBackupsDir();
  if (!backupsDir) return;
  const all = listBackups();
  for (const old of all.slice(keepCount)) {
    try {
      fs.unlinkSync(path.join(backupsDir, old.file));
    } catch (err) {
      console.error(`[Backup] Failed to delete old backup ${old.file}:`, err);
    }
  }
}

export function createBackup(reason = 'manual'): CreateBackupResult {
  const backupsDir = getBackupsDir();
  if (!backupsDir) {
    throw Object.assign(
      new Error('Backups are unavailable for in-memory databases'),
      { status: 400 }
    );
  }

  const db = getDb();
  const stamp = formatBackupTimestamp(new Date());
  let file = `backup-${stamp}.db`;
  let targetPath = path.join(backupsDir, file);
  let suffix = 1;
  while (fs.existsSync(targetPath)) {
    file = `backup-${stamp}-${suffix}.db`;
    targetPath = path.join(backupsDir, file);
    suffix += 1;
  }

  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}'`);

  const stat = fs.statSync(targetPath);
  const createdAt = stat.mtime.toISOString();

  pruneOldBackups(MAX_BACKUPS_TO_KEEP);

  let copiedTo: string | undefined;
  let copyWarning: string | undefined;
  const extraDir = getBackupCopyDirFromSettings();
  if (extraDir) {
    try {
      fs.mkdirSync(extraDir, { recursive: true });
      const copyPath = path.join(extraDir, file);
      fs.copyFileSync(targetPath, copyPath);
      copiedTo = copyPath;
    } catch (err) {
      copyWarning = `Extra copy failed (${extraDir}): ${
        err instanceof Error ? err.message : String(err)
      }`;
      console.warn(`[Backup] ${copyWarning}`);
    }
  }

  console.log(`[Backup] Created ${file} (${reason}, ${stat.size} bytes)`);
  return {
    file,
    filePath: targetPath,
    sizeBytes: stat.size,
    createdAt,
    copiedTo,
    copyWarning,
  };
}

export function runStartupBackupAndIntegrityCheck(): {
  integrityOk: boolean;
  integrityResult: string;
  backupCreated?: CreateBackupResult;
} {
  const db = getDb();
  const integrity = checkDbIntegrity(db);
  if (!integrity.ok) {
    console.error(
      `[CRITICAL][DB INTEGRITY WARNING] PRAGMA integrity_check failed: ${integrity.result}`
    );
  }

  if (!getDataDir()) {
    return { integrityOk: integrity.ok, integrityResult: integrity.result };
  }

  const existing = listBackups();
  const latest = existing[0];
  const needsBackup =
    !latest || Date.now() - Date.parse(latest.createdAt) > AUTO_BACKUP_INTERVAL_MS;

  if (!needsBackup) {
    return { integrityOk: integrity.ok, integrityResult: integrity.result };
  }

  try {
    const backupCreated = createBackup('startup');
    return {
      integrityOk: integrity.ok,
      integrityResult: integrity.result,
      backupCreated,
    };
  } catch (err) {
    console.error('[Backup] Startup backup failed:', err);
    return { integrityOk: integrity.ok, integrityResult: integrity.result };
  }
}

export function resolveSafeBackupFilePath(filename: string): string | null {
  if (!BACKUP_FILENAME_REGEX.test(filename)) return null;
  const backupsDir = getBackupsDir();
  if (!backupsDir) return null;
  const resolved = path.resolve(backupsDir, filename);
  if (!resolved.startsWith(path.resolve(backupsDir) + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}
