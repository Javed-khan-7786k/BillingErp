import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@balaji/shared';
import { getDataStore } from './datastore';
import { getDataDir } from './db';

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  mustChangePassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

let cachedFileSecretPath: string | null = null;
let cachedFileSecret: string | null = null;
let ephemeralMemorySecret: string | null = null;

export function resetAuthSecretCacheForTests(): void {
  cachedFileSecretPath = null;
  cachedFileSecret = null;
  ephemeralMemorySecret = null;
}

export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }

  const dataDir = getDataDir();
  if (!dataDir) {
    if (!ephemeralMemorySecret) {
      ephemeralMemorySecret = crypto.randomBytes(64).toString('hex');
    }
    return ephemeralMemorySecret;
  }

  const secretPath = path.join(dataDir, 'jwt.secret');
  if (cachedFileSecret && cachedFileSecretPath === secretPath) {
    return cachedFileSecret;
  }

  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) {
      cachedFileSecretPath = secretPath;
      cachedFileSecret = existing;
      return existing;
    }
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const generated = crypto.randomBytes(64).toString('hex');
  fs.writeFileSync(secretPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  cachedFileSecretPath = secretPath;
  cachedFileSecret = generated;
  return generated;
}

export function signToken(user: {
  id: string;
  username: string;
  name: string;
  role: UserRole;
}): string {
  const expiresIn = (process.env.JWT_EXPIRES_IN || '12h') as jwt.SignOptions['expiresIn'];
  return jwt.sign({ id: user.id, username: user.username }, getJwtSecret(), { expiresIn });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  let payload: { id?: string };
  try {
    payload = jwt.verify(token, getJwtSecret()) as { id?: string };
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  if (!payload?.id) {
    res.status(401).json({ error: 'Invalid token payload' });
    return;
  }

  try {
    const dbUser = await getDataStore().findUserById(String(payload.id));
    if (!dbUser || dbUser.deletedAt || !dbUser.isActive) {
      res.status(401).json({ error: 'Account is inactive or no longer exists' });
      return;
    }

    req.user = {
      id: dbUser.id,
      username: dbUser.username,
      name: dbUser.name,
      role: dbUser.role,
      mustChangePassword: dbUser.mustChangePassword,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}
