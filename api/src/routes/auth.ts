import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { assignedLocations, checkedAssignment } from '../application/location-scope.js';
import { issuedInvite, newInvite, pendingInvite } from '../application/invites.js';
import { repositories, unitOfWork, type UserAccount } from '../application/persistence.js';
import { claimSeat } from '../application/plans.js';
import type { TenantContext } from '../application/tenancy.js';
import type { TenantSession } from '../types.js';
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
import { emailInvite } from '../application/notifications/service.js';
import { createAccountSchema, loginSchema, staffInviteSchema, updateAccountSchema } from '../http/schemas.js';
import { SignInThrottle } from '../http/sign-in-throttle.js';

const router = Router();
const throttle = new SignInThrottle('tenant');
export const EMAIL_TAKEN = 'An account already exists for this email address';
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
    createdAt: user.createdAt,
    locationIds: assignedLocations(user)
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
    const { email, password, role, locationIds } = readBody(req, createAccountSchema);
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
      const assigned = await checkedAssignment(ctx, repos, locationIds ?? null);
      if (assigned) user.locationIds = assigned;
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
    const { active, role, password, locationIds } = readBody(req, updateAccountSchema);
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
      if (locationIds !== undefined) {
        const assigned = await checkedAssignment(ctx, repos, locationIds);
        if (assigned) changed.locationIds = assigned;
        else delete changed.locationIds;
      }
      await repos.users.save(ctx, changed);
      if (active === false || password !== undefined) await repos.sessions.deleteForUser(ctx, id);
      return changed;
    });
    return res.json({ success: true, data: publicAccount(updated) });
  } catch (error) {
    respondToError(req, res, error, 'Staff account could not be updated');
  }
});

/** Signs in to the tenant the public URL names: POST /api/public/t/{slug}/auth/login. */
export async function login(req: Request, res: Response) {
  try {
    const visitor = throttle.key(req);
    if (await throttle.refuse(visitor, res)) return;
    const { email, password } = readBody(req, loginSchema);

    // The public router has already refused an address whose studio is closed or an expired demo.
    const ctx = tenantContext(req);
    const user = await repositories().users.findActiveByEmail(ctx, email);
    const passwordMatches = await verifyPassword(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
    if (!user || !passwordMatches) {
      await throttle.recordFailure(visitor);
      return res.status(401).json({ success: false, error: 'Invalid email or password' });
    }

    await throttle.clear(visitor);
    await repositories().sessions.deleteExpiredForUser(ctx, user.id, new Date().toISOString());
    return res.json({ success: true, data: await signIn(ctx, user, res) });
  } catch (error) {
    respondToError(req, res, error, 'Sign-in is temporarily unavailable');
  }
}

/** Starts a session for `user` and returns what a sign-in answers with. */
export async function signIn(ctx: TenantContext, user: UserAccount, res: Response): Promise<TenantSession> {
  const csrfToken = await startSession(ctx, user.id, res);
  // The tenant exists: its user is in it.
  const tenant = (await repositories().tenants.findById(ctx.tenantId))!;
  return {
    csrfToken,
    tenantSlug: tenant.slug,
    tenantStatus: tenant.status,
    isDemo: tenant.isDemo,
    user: {
      id: user.id, email: user.email, role: user.role, memberId: user.memberId || null, studioId: user.studioId, locationIds: assignedLocations(user)
    }
  };
}

// Invitations to staff accounts (issue #26). An open invitation holds a seat, so inviting needs a free one. The link
// is in the answer to the invite, and goes to the invited address by email when email is set up (#77).
router.get('/invites', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const invites = await repositories().invites.listOpen(tenantContext(req), new Date().toISOString());
    return res.json({ success: true, data: invites.map(pendingInvite) });
  } catch (error) {
    respondToError(req, res, error, 'Invitations could not be loaded');
  }
});

router.post('/invites', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const { email, role } = readBody(req, staffInviteSchema);
    const ctx = tenantContext(req);
    const { token, invite } = newInvite(email, role, req.authUser!.id);
    const tenant = await unitOfWork().run(ctx, async (repos) => {
      if (await repos.users.findByEmail(ctx, email)) throw new HttpError(409, EMAIL_TAKEN);
      const open = await repos.invites.listOpen(ctx, invite.createdAt);
      if (open.some((other) => other.email === invite.email)) throw new HttpError(409, 'This email address already has an open invitation');
      await claimSeat(ctx, repos);
      await repos.invites.insert(ctx, invite);
      return (await repos.tenants.findById(ctx.tenantId))!;
    });
    const issued = issuedInvite(invite, tenant.slug, token);
    return res.status(201).json({ success: true, data: { ...issued, emailed: await emailInvite(ctx, issued, tenant.name) } });
  } catch (error) {
    respondToError(req, res, error, 'The invitation could not be created');
  }
});

// DELETE /api/auth/invites/:id - Withdraws an invitation: its link stops working and its seat is free again.
router.delete('/invites/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    await repositories().invites.delete(tenantContext(req), pathId(req));
    return res.json({ success: true, data: null });
  } catch (error) {
    respondToError(req, res, error, 'The invitation could not be withdrawn');
  }
});


// The session's tenant is in the answer, so the UI can tell whether the session belongs to the address it shows.
router.get('/me', requireAuth, (req: Request, res: Response) => {
  const data: TenantSession = { user: req.authUser!, csrfToken: req.authSession!.csrfToken, tenantSlug: req.tenantSlug!, tenantStatus: req.tenantStatus!, isDemo: req.tenantIsDemo! };
  res.json({ success: true, data });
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
