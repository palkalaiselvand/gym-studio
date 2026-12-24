import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork, type UserAccount } from '../application/persistence.js';
import { claimSeat } from '../application/plans.js';
import {
  clearSessionCookie,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  requireAuth,
  requireRoles,
  startSession,
  tenantContext,
  verifyPassword
} from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { createAccountSchema, loginSchema, updateAccountSchema } from '../http/schemas.js';
import { SignInThrottle } from '../http/sign-in-throttle.js';

const router = Router();
const throttle = new SignInThrottle();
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
    await unitOfWork().run(ctx, async (repos) => {
      if (await repos.users.findByEmail(ctx, email)) throw new HttpError(409, EMAIL_TAKEN);
      await claimSeat(ctx, repos);
      await repos.users.insert(ctx, user);
    });
    return res.status(201).json({ success: true, data: publicAccount(user) });
  } catch (error) {
    respondToError(req, res, error, 'Staff account could not be created', EMAIL_TAKEN);
  }
});

router.patch('/users/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const id = pathId(req);
    const { active, role, password } = readBody(req, updateAccountSchema);
    const changes: Partial<UserAccount> = {
      ...(active !== undefined ? { active } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(password !== undefined ? { passwordHash: await hashPassword(password) } : {})
    };
    const updated = await unitOfWork().run(ctx, async (repos) => {
      const user = await repos.users.findById(ctx, id);
      if (!user || !isStaffRole(user.role) || user.studioId !== req.authUser!.studioId) {
        throw new HttpError(404, 'Staff account not found');
      }
      // A disabled account takes no seat, so enabling it needs a free one.
      if (active && !user.active) await claimSeat(ctx, repos);
      const changed = { ...user, ...changes };
      await repos.users.save(ctx, changed);
      if (active === false || password !== undefined) await repos.sessions.deleteForUser(ctx, id);
      return changed;
    });
    return res.json({ success: true, data: publicAccount(updated) });
  } catch (error) {
    respondToError(req, res, error, 'Staff account could not be updated');
  }
});

/** Signs in to the request's tenant: the default tenant here, the URL's tenant under /api/public/t/{slug}. */
export async function login(req: Request, res: Response) {
  try {
    const visitor = throttle.key(req);
    if (throttle.refuse(visitor, res)) return;
    const { email, password } = readBody(req, loginSchema);

    const ctx = tenantContext(req);
    const user = await repositories().users.findActiveByEmail(ctx, email);
    const passwordMatches = await verifyPassword(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
    if (!user || !passwordMatches) {
      throttle.recordFailure(visitor);
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }

    throttle.clear(visitor);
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
