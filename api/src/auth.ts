import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual
} from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { repositories, type SessionRecord, type UserRepository } from './application/persistence.js';
import {
  anonymousContext,
  DEFAULT_TENANT_ID,
  TENANT_ID_PATTERN,
  userContext,
  type TenantContext,
  type UserRole
} from './application/tenancy.js';
import { getLicense, type LicenseConfig, type LicenseFeature } from './license.js';
import type { AuthenticatedUser } from './contract.js';

export type { UserRole } from './application/tenancy.js';

function deriveKey(password: string, salt: Buffer, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}
const SESSION_COOKIE = 'gym_session';
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;

// The signed-in user as the API returns it: a contract type, so the SPA reads the same shape.
export type { AuthenticatedUser } from './contract.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      /** A fresh id for every request (set in server.ts), sent back as X-Request-Id and logged with failures. */
      requestId?: string;
      authSession?: SessionRecord;
      /**
       * The tenant the request acts for: its session's (set by requireAuth) or its public URL's (set for
       * /api/public/t/{slug}/...). Unset on the unprefixed public routes, which act for the default tenant.
       */
      tenantId?: string;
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

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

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
  if (existing) throw new Error('An account already exists for this email address');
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

function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}${secure}`
  );
}

export async function startSession(ctx: TenantContext, userId: string, res: Response): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  await repositories().sessions.insert(ctx, { tokenHash: tokenHash(token), csrfToken, userId, expiresAt });
  // The cookie names the session's tenant, so the session is looked up there: "<tenant id>.<token>".
  setSessionCookie(res, `${ctx.tenantId}.${token}`);
  return csrfToken;
}

export function clearSessionCookie(res: Response): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
}

function getSessionToken(req: Request): string | undefined {
  const cookie = req.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return cookie?.slice(SESSION_COOKIE.length + 1);
}

function canRunWithoutActiveLicense(path: string): boolean {
  return path === '/api/license' ||
    path === '/api/license/import' ||
    path === '/api/auth/logout' ||
    path === '/api/access/verify' ||
    /^\/api\/members\/[^/]+\/check-in$/.test(path) ||
    path.startsWith('/api/facility/');
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const cookie = getSessionToken(req);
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
    if (!session || Date.parse(session.expiresAt) <= Date.now()) {
      if (session) await sessions.deleteByTokenHash(ctx, session.tokenHash);
      clearSessionCookie(res);
      res.status(401).json({ success: false, error: 'Session expired; sign in again' });
      return;
    }
    const user = await users.findActiveById(ctx, session.userId);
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
      studioId: user.studioId
    };
    req.authSession = session;
    req.tenantId = tenantId;

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const csrfToken = req.header('x-csrf-token');
      if (!csrfToken || csrfToken.length !== session.csrfToken.length ||
        !timingSafeEqual(Buffer.from(csrfToken), Buffer.from(session.csrfToken))) {
        res.status(403).json({ success: false, error: 'CSRF validation failed' });
        return;
      }
    }

    const path = req.originalUrl.split('?')[0];
    if (
      req.authUser.role === 'admin' &&
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !canRunWithoutActiveLicense(path)
    ) {
      let license: LicenseConfig;
      try {
        license = await getLicense();
      } catch (error: unknown) {
        console.error('Unable to verify deployment license before administrative action', error);
        res.status(503).json({
          success: false,
          error: 'The deployment license could not be verified; retry after the license configuration is checked.'
        });
        return;
      }
      if (license.status === 'expired' || license.status === 'unlicensed') {
        res.status(403).json({
          success: false,
          error: 'This administrative action is unavailable because the deployment license has expired or is not installed.'
        });
        return;
      }
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function requireLicenseFeature(feature: LicenseFeature) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const license = await getLicense();
      if (!license.features.includes(feature)) {
        res.status(403).json({
          success: false,
          error: `This feature is not included in the deployment's ${license.sku} license.`
        });
        return;
      }
      next();
    } catch (error) {
      console.error(`Unable to verify deployment license for feature ${feature}`, error);
      res.status(503).json({
        success: false,
        error: 'The deployment license could not be verified; retry after the license configuration is checked.'
      });
    }
  };
}

export function optionalAuth(req: Request, res: Response, next: NextFunction): void {
  if (!getSessionToken(req)) {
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
