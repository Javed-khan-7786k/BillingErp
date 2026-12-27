import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { UserRole } from '@balaji/shared';
import { getDataStore } from '../lib/datastore';
import { requireAuth, requireRole, signToken } from '../lib/auth';

export const authRouter = Router();

export function createLoginRateLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const ip = ipKeyGenerator(req.ip || '127.0.0.1');
      const username =
        typeof req.body?.username === 'string'
          ? req.body.username.trim().toLowerCase()
          : '';
      return `${ip}:${username}`;
    },
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Too many login attempts. Please try again after 15 minutes.',
      });
    },
  });
}

const loginLimiter = createLoginRateLimiter();

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

authRouter.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const normalizedUsername = body.username.trim().toLowerCase();
    const store = getDataStore();
    const user = await store.findUserByUsername(normalizedUsername);

    if (!user || user.deletedAt || !user.isActive) {
      await store.recordAudit({
        userId: null,
        username: normalizedUsername || 'unknown',
        entityType: 'USER',
        entityId: user ? user.id : 'unknown',
        action: 'LOGIN',
        after: {
          success: false,
          reason: !user ? 'USER_NOT_FOUND' : 'INACTIVE_OR_DELETED',
          ip: req.ip ?? null,
        },
      });
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const valid = await bcrypt.compare(body.password, user.passwordHash);
    if (!valid) {
      await store.recordAudit({
        userId: user.id,
        username: user.username,
        entityType: 'USER',
        entityId: user.id,
        action: 'LOGIN',
        after: {
          success: false,
          reason: 'INVALID_PASSWORD',
          ip: req.ip ?? null,
        },
      });
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const authUser = {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role as UserRole,
      mustChangePassword: user.mustChangePassword,
    };
    const token = signToken(authUser);

    await store.recordAudit({
      userId: authUser.id,
      username: authUser.username,
      entityType: 'USER',
      entityId: authUser.id,
      action: 'LOGIN',
      after: { success: true, ip: req.ip ?? null },
    });

    res.json({ token, user: authUser });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res) => {
  res.json({ user: req.user });
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(100),
});

authRouter.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const body = changePasswordSchema.parse(req.body);
    if (body.currentPassword === body.newPassword) {
      res.status(400).json({ error: 'New password must be different from current password' });
      return;
    }

    const store = getDataStore();
    const existing = await store.findUserById(req.user!.id);
    if (!existing || existing.deletedAt || !existing.isActive) {
      res.status(401).json({ error: 'Account is inactive or no longer exists' });
      return;
    }

    const valid = await bcrypt.compare(body.currentPassword, existing.passwordHash);
    if (!valid) {
      res.status(400).json({ error: 'Current password is incorrect' });
      return;
    }

    const newHash = await bcrypt.hash(body.newPassword, 10);
    const updatedUser = await store.changeOwnPassword(req.user!.id, newHash, req.user!.username);
    res.json({ ok: true, user: updatedUser });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/users', requireAuth, requireRole('OWNER'), async (_req, res, next) => {
  try {
    res.json(await getDataStore().listUsers());
  } catch (err) {
    next(err);
  }
});

const createUserSchema = z.object({
  username: z.string().trim().min(3).max(40),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
  role: z.enum(['OWNER', 'OPERATOR']),
  mustChangePassword: z.boolean().optional(),
});

authRouter.post('/users', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = createUserSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(body.password, 10);
    const created = await getDataStore().createUser(
      {
        username: body.username.trim().toLowerCase(),
        name: body.name.trim(),
        passwordHash,
        role: body.role,
        mustChangePassword: Boolean(body.mustChangePassword),
      },
      { id: req.user!.id, username: req.user!.username }
    );
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

const patchUserSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  role: z.enum(['OWNER', 'OPERATOR']).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100).optional(),
  mustChangePassword: z.boolean().optional(),
});

authRouter.patch('/users/:id', requireAuth, requireRole('OWNER'), async (req, res, next) => {
  try {
    const body = patchUserSchema.parse(req.body);
    const passwordHash = body.password ? await bcrypt.hash(body.password, 10) : undefined;
    const updated = await getDataStore().updateUser(
      String(req.params.id),
      {
        name: body.name,
        role: body.role,
        isActive: body.isActive,
        passwordHash,
        mustChangePassword: body.mustChangePassword,
      },
      { id: req.user!.id, username: req.user!.username }
    );
    res.json(updated);
  } catch (err) {
    next(err);
  }
});
