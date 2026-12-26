import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DuplicateKeyError, repositories, type SessionRecord, type UserRepository } from './application/persistence.js';
import {
  anonymousContext,
  DEFAULT_TENANT_ID,
  TENANT_ID_PATTERN,
  userContext,
  type TenantContext,
  type UserRole
} from './application/tenancy.js';
import { clearCookie, hasCsrfToken, isExpired, isWrite, newSession, readCookie, setCookie, tokenHash, type SessionCookie } from './http/session-cookie.js';
import { SUSPENDED, UNAVAILABLE, unavailableBecause } from './application/lifecycle.js';
import type { AuthenticatedUser, TenantStatus } from './types.js';
import { setLogField } from './logger.js';
import { assignedLocations } from './application/location-scope.js';
import { tenantLimit } from './http/rate-limit.js';

export type { UserRole } from './application/tenancy.js';

function deriveKey(password: string, salt: Buffer, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}
const SESSION_COOKIE: SessionCookie = { name: 'gym_session', path: '/' };

export type { AuthenticatedUser };

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      authSession?: SessionRecord;
      /**
       * The tenant the request acts for: its session's (set by requireAuth) or its public URL's (set for
       * /api/public/t/{slug}/...). Unset on the unprefixed public routes, which act for the default tenant.
       */
      tenantId?: string;
      /** The session's tenant's address and status (set by requireAuth). */
      tenantSlug?: string;
      tenantStatus?: TenantStatus;
      tenantIsDemo?: boolean;
    }
  }
}

/**
 * The tenant context of a request: the signed-in user's, in the session's tenant, or the anonymous one for
 * public routes, in the URL's tenant (the default tenant on the unprefixed aliases). Never from the body.
 */
export function tenantContext(req: Request): TenantContext {
  return req.authUser ? userContext(req.authUser, req.tenantId!) : anonymousContext(req.tenantId);
}

/** Checked when no account matches, so that the answer takes as long as for a wrong password. */
export const DUMMY_PASSWORD_HASH = `00000000000000000000000000000000:${'0'.repeat(128)}`;

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 128) {
    throw new Error('Password must be between 12 and 128 characters');
  }
  const salt = randomBytes(16);
  const derivedKey = await deriveKey(password, salt, 64);
  return `${salt.toString('hex')}:${derivedKey.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [saltHex, expectedHex] = storedHash.split(':');
  if (!saltHex || !expectedHex || !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(expectedHex)) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = await deriveKey(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

export async function createMemberAccount(
  ctx: TenantContext,
  users: UserRepository,
  email: string,
  password: string,
  memberId: string
): Promise<string> {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await users.findByEmail(ctx, normalizedEmail);
  if (existing) throw new DuplicateKeyError('An account already exists for this email address');
  const id = `USR-${randomBytes(16).toString('hex')}`;
  await users.insert(ctx, {
    id,
    email: normalizedEmail,
    passwordHash: await hashPassword(password),
    role: 'member',
    memberId,
    studioId: process.env.STUDIO_ID || 'apex-main',
    createdAt: new Date().toISOString(),
    active: true
  });
  return id;
}

export async function startSession(ctx: TenantContext, userId: string, res: Response): Promise<string> {
  const { token, session } = newSession(userId);
  await repositories().sessions.insert(ctx, session);
  // The cookie names the session's tenant, so the session is looked up there: "<tenant id>.<token>".
  setCookie(res, SESSION_COOKIE, `${ctx.tenantId}.${token}`);
  return session.csrfToken;
}

export const clearSessionCookie = (res: Response): void => clearCookie(res, SESSION_COOKIE);

/**
 * What a suspended studio's staff can still do (#27): sign out, check members in, verify access passes, and keep
 * facility safety work going. Members are never restricted.
 */
function canRunWhileSuspended(path: string): boolean {
  return path === '/api/auth/logout' ||
    path === '/api/access/verify' ||
    /^\/api\/members\/[^/]+\/check-in$/.test(path) ||
    path.startsWith('/api/facility/');
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cookie = readCookie(req, SESSION_COOKIE);
    if (!cookie) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    // "<tenant id>.<token>". A cookie issued before 6.3 carries only the token, of a default-tenant session.
    // The tenant part is only where to look: a cookie whose tenant was changed finds no session there.
    const dot = cookie.indexOf('.');
    const [tenantId, token] = dot === -1 ? [DEFAULT_TENANT_ID, cookie] : [cookie.slice(0, dot), cookie.slice(dot + 1)];
    if (!TENANT_ID_PATTERN.test(tenantId)) {
      clearSessionCookie(res);
      res.status(401).json({ success: false, error: 'Session expired; sign in again' });
      return;
    }
    const ctx = anonymousContext(tenantId);
    const { sessions, users } = repositories();
    const session = await sessions.findByTokenHash(ctx, tokenHash(token));
    if (!session || isExpired(session)) {
      if (session) await sessions.deleteByTokenHash(ctx, session.tokenHash);
      clearSessionCookie(res);
      res.status(401).json({ success: false, error: 'Session expired; sign in again' });
      return;
    }
    const [user, tenant] = await Promise.all([users.findActiveById(ctx, session.userId), repositories().tenants.findById(tenantId)]);
    // An offboarding or deleted studio's sessions were ended; one started meanwhile is ended here.
    const refusal = tenant ? unavailableBecause(tenant) : UNAVAILABLE;
    if (refusal) {
      await sessions.deleteByTokenHash(ctx, session.tokenHash);
      clearSessionCookie(res);
      res.status(401).json({ success: false, error: refusal });
      return;
    }
    req.tenantSlug = tenant!.slug;
    req.tenantIsDemo = tenant!.isDemo;
    req.tenantStatus = tenant!.status;
    if (!user) {
      await sessions.deleteByTokenHash(ctx, session.tokenHash);
      clearSessionCookie(res);
      res.status(401).json({ success: false, error: 'Account is unavailable' });
      return;
    }

    req.authUser = {
      id: user.id,
      email: user.email,
      role: user.role,
      memberId: user.memberId || null,
      studioId: user.studioId,
      locationIds: assignedLocations(user)
    };
    req.authSession = session;
    req.tenantId = tenantId;
    setLogField('tenant_id', tenantId);

    if (await tenantLimit(req, res)) return;

    if (isWrite(req) && !hasCsrfToken(req, session)) {
      res.status(403).json({ success: false, error: 'CSRF validation failed' });
      return;
    }

    const path = req.originalUrl.split('?')[0];
    if (req.authUser.role !== 'member' && isWrite(req) && !canRunWhileSuspended(path) && req.tenantStatus === 'suspended') {
      res.status(403).json({ success: false, error: SUSPENDED });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function optionalAuth(req: Request, res: Response, next: NextFunction): void {
  if (!readCookie(req, SESSION_COOKIE)) {
    next();
    return;
  }
  void requireAuth(req, res, next);
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({ success: false, error: 'You are not authorized to perform this action' });
      return;
    }
    next();
  };
}

export function canAccessMember(req: Request, memberId: string): boolean {
  const user = req.authUser;
  return !!user && (
    user.role === 'admin' ||
    user.role === 'staff' ||
    user.role === 'franchise-owner' ||
    (user.role === 'member' && user.memberId === memberId)
  );
}
