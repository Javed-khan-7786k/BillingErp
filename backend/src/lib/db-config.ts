import path from 'node:path';

export type DbEngine = 'sqlite' | 'mongodb';

export function isMongoEnabled(): boolean {
  const raw = String(process.env.MONGODB_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export function getDbEngine(): DbEngine {
  return isMongoEnabled() ? 'mongodb' : 'sqlite';
}

export function getMongoUri(): string {
  return (process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017').trim();
}

export function getMongoDbName(): string {
  const explicit = String(process.env.MONGODB_DB_NAME ?? '').trim();
  if (explicit) return explicit;

  const uri = getMongoUri();
  try {
    const parsed = new URL(uri);
    const dbPath = parsed.pathname.replace(/^\/+/, '').trim();
    if (dbPath) return decodeURIComponent(dbPath);
  } catch {
    // ignore malformed URL; mongo driver will surface clear error on connect
  }

  return 'balaji_billing';
}

export function getMongoBackupDir(): string {
  const custom = String(process.env.BACKUP_DIR ?? '').trim();
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(process.cwd(), custom);
  }
  const dbUrl = String(process.env.DATABASE_URL || 'file:./data/balaji-billing.db').trim();
  if (dbUrl === ':memory:' || dbUrl === 'file::memory:') {
    return path.resolve(process.cwd(), 'data', 'backups');
  }
  const cleaned = dbUrl.startsWith('file:') ? dbUrl.slice(5) : dbUrl;
  const baseDir = path.dirname(
    path.isAbsolute(cleaned) ? cleaned : path.resolve(process.cwd(), cleaned)
  );
  return path.join(baseDir, 'backups');
}
