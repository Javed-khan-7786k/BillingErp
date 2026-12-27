import { DatabaseSync } from 'node:sqlite';
import { newId } from './db';

export function recordAuditLog(
  db: DatabaseSync,
  params: {
    userId?: string | null;
    username: string;
    entityType: string;
    entityId: string;
    action: 'CREATE' | 'UPDATE' | 'CANCEL' | 'DELETE' | 'CONVERT' | 'LOGIN';
    before?: unknown;
    after?: unknown;
  }
): void {
  db.prepare(
    `INSERT INTO AuditLog (id, userId, username, entityType, entityId, action, beforeJson, afterJson)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId(),
    params.userId ?? null,
    params.username,
    params.entityType,
    params.entityId,
    params.action,
    params.before !== undefined ? JSON.stringify(params.before) : null,
    params.after !== undefined ? JSON.stringify(params.after) : null
  );
}
