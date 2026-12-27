import { DatabaseSync } from 'node:sqlite';
import { queryOne, withTx } from './db';

export interface StoredIdempotencyResult {
  statusCode: number;
  body: unknown;
}

export function extractIdempotencyKey(headerValue: unknown): string | null {
  if (typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (trimmed.length > 128) {
    throw Object.assign(new Error('Idempotency-Key header exceeds 128 characters'), {
      status: 400,
    });
  }
  return trimmed;
}

export function cleanupExpiredIdempotencyKeys(db: DatabaseSync): void {
  db.prepare(
    "DELETE FROM IdempotencyKey WHERE createdAt < datetime('now', '-24 hours')"
  ).run();
}

export function getIdempotentResponse(
  db: DatabaseSync,
  params: { key: string; userId: string; method: string; path: string }
): StoredIdempotencyResult | null {
  cleanupExpiredIdempotencyKeys(db);
  const existing = queryOne<{ statusCode: number; responseJson: string }>(
    db,
    `SELECT statusCode, responseJson
     FROM IdempotencyKey
     WHERE key = ? AND userId = ? AND method = ? AND path = ?`,
    params.key,
    params.userId,
    params.method,
    params.path
  );
  if (!existing) return null;
  return {
    statusCode: Number(existing.statusCode),
    body: JSON.parse(existing.responseJson),
  };
}

export function saveIdempotentResponse(
  db: DatabaseSync,
  params: {
    key: string;
    userId: string;
    method: string;
    path: string;
    statusCode: number;
    body: unknown;
  }
): void {
  db.prepare(
    `INSERT OR IGNORE INTO IdempotencyKey (key, userId, method, path, statusCode, responseJson)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    params.key,
    params.userId,
    params.method,
    params.path,
    params.statusCode,
    JSON.stringify(params.body)
  );
}

/**
 * Runs a mutation inside a single transaction, returning a cached idempotent response
 * if the same Idempotency-Key was already processed for this user/method/path.
 */
export function runIdempotentTx<T>(
  params: {
    key: string | null;
    userId: string;
    method: string;
    path: string;
    statusCode: number;
  },
  fn: (db: DatabaseSync) => T
): { statusCode: number; body: T; replayed: boolean } {
  return withTx((db) => {
    if (params.key) {
      const cached = getIdempotentResponse(db, {
        key: params.key,
        userId: params.userId,
        method: params.method,
        path: params.path,
      });
      if (cached) {
        return {
          statusCode: cached.statusCode,
          body: cached.body as T,
          replayed: true,
        };
      }
    }

    const result = fn(db);

    if (params.key) {
      saveIdempotentResponse(db, {
        key: params.key,
        userId: params.userId,
        method: params.method,
        path: params.path,
        statusCode: params.statusCode,
        body: result,
      });
    }

    return {
      statusCode: params.statusCode,
      body: result,
      replayed: false,
    };
  });
}
