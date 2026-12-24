import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { repositories, type UserAccount } from '../application/persistence.js';
import {
  clearSessionCookie,
  hashPassword,
  requireAuth,
  requireRoles,
  startSession,
  tenantContext,
  verifyPassword
} from '../auth.js';
import { respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { createAccountSchema, loginSchema, updateAccountSchema } from '../http/schemas.js';

const router = Router();
const attempts = new Map<string, { count: number; resetAt: number }>();
const dummyPasswordHash = `00000000000000000000000000000000:${'0'.repeat(128)}`;
const EMAIL_TAKEN = 'An account already exists for this email address';
const STAFF_ROLES = ['staff', 'franchise-owner'] as const;

function isStaffRole(role: unknown): role is (typeof STAFF_ROLES)[number] {
  return (STAFF_ROLES as readonly unknown[]).includes(role);
}

function publicAccount(user: UserAccount) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    studioId: user.studioId,
    active: user.active,
    createdAt: user.createdAt
  };
}

router.get('/users', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const users = await repositories().users.listByRoles(tenantContext(req), STAFF_ROLES);
    return res.json({ success: true, data: users.map(publicAccount) });
  } catch (error) {
    respondToError(req, res, error, 'Staff accounts could not be loaded');
  }
});

router.post('/users', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const { email, password, role } = readBody(req, createAccountSchema);
    const ctx = tenantContext(req);
    const { users } = repositories();
    if (await users.findByEmail(ctx, email)) {
      return res.status(409).json({ success: false, error: EMAIL_TAKEN });
    }
    const user: UserAccount = {
      id: `USR-${randomUUID()}`,
      email,
      passwordHash: await hashPassword(password),
      role,
      memberId: null,
      studioId: req.authUser!.studioId,
      createdAt: new Date().toISOString(),
      active: true
    };
    await users.insert(ctx, user);
    return res.status(201).json({ success: true, data: publicAccount(user) });
  } catch (error) {
    respondToError(req, res, error, 'Staff account could not be created', EMAIL_TAKEN);
  }
});

router.patch('/users/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const { sessions, users } = repositories();
    const user = await users.findById(ctx, pathId(req));
    if (!user || !isStaffRole(user.role) || user.studioId !== req.authUser!.studioId) {
      return res.status(404).json({ success: false, error: 'Staff account not found' });
    }
    const { active, role, password } = readBody(req, updateAccountSchema);
    const updated: UserAccount = {
      ...user,
      ...(active !== undefined ? { active } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(password !== undefined ? { passwordHash: await hashPassword(password) } : {})
    };
    if (active === false || password !== undefined) {
      await sessions.deleteForUser(ctx, user.id);
    }
    await users.save(ctx, updated);
    return res.json({ success: true, data: publicAccount(updated) });
  } catch (error) {
    respondToError(req, res, error, 'Staff account could not be updated');
  }
});

/** Signs in to the request's tenant: the default tenant here, the URL's tenant under /api/public/t/{slug}. */
export async function login(req: Request, res: Response) {
  try {
    // Express always sets req.ip for a connected socket; the fallbacks are defensive.
    /* c8 ignore next */
    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const attempt = attempts.get(clientKey);
    if (attempt && attempt.resetAt <= now) attempts.delete(clientKey);
    const current = attempts.get(clientKey);
    if (current && current.count >= 10) {
      res.setHeader('Retry-After', Math.ceil((current.resetAt - now) / 1000));
      return res.status(429).json({ success: false, error: 'Too many sign-in attempts. Try again later.' });
    }

    const { email, password } = readBody(req, loginSchema);

    const ctx = tenantContext(req);
    const user = await repositories().users.findActiveByEmail(ctx, email);
    const passwordMatches = await verifyPassword(password, user?.passwordHash || dummyPasswordHash);
    if (!user || !passwordMatches) {
      const nextAttempt = attempts.get(clientKey) || { count: 0, resetAt: now + 15 * 60 * 1000 };
      nextAttempt.count += 1;
      attempts.set(clientKey, nextAttempt);
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }

    attempts.delete(clientKey);
    await repositories().sessions.deleteExpiredForUser(ctx, user.id, new Date().toISOString());
    const csrfToken = await startSession(ctx, user.id, res);
    // The tenant exists: its user was just found in it.
    const tenant = (await repositories().tenants.findById(ctx.tenantId))!;
    return res.json({
      success: true,
      data: {
        csrfToken,
        tenantSlug: tenant.slug,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          memberId: user.memberId || null,
          studioId: user.studioId
        }
      }
    });
  } catch (error) {
    respondToError(req, res, error, 'Sign-in is temporarily unavailable');
  }
}

router.post('/login', login);

router.get('/me', requireAuth, async (req: Request, res: Response) => {
  try {
    // The session's tenant, so the UI can tell whether the session belongs to the address it is showing.
    const tenant = (await repositories().tenants.findById(req.tenantId!))!;
    res.json({ success: true, data: { user: req.authUser, csrfToken: req.authSession?.csrfToken, tenantSlug: tenant.slug } });
  } catch (error) {
    respondToError(req, res, error, 'Session could not be loaded');
  }
});

router.post('/logout', requireAuth, async (req: Request, res: Response) => {
  try {
    await repositories().sessions.deleteByTokenHash(tenantContext(req), req.authSession!.tokenHash);
    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    respondToError(req, res, error, 'Sign-out failed');
  }
});

export default router;
