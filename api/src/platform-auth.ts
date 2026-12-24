// Sign-in for the vendor's own staff (Pillar 8 Epic 8.2 item 3): accounts, sessions, and a cookie apart from the
// tenants'. A tenant session never opens a platform route and a platform session never opens a tenant route: each
// side reads only its own cookie and looks it up only in its own sessions.
import type { NextFunction, Request, Response } from 'express';
import { repositories, type PlatformRepositories, type SessionRecord } from './application/persistence.js';
import type { PlatformUserRecord } from './application/platform.js';
import { clearCookie, hasCsrfToken, isExpired, isWrite, newSession, readCookie, setCookie, tokenHash, type SessionCookie } from './http/session-cookie.js';
import type { PlatformSession, PlatformUser } from './types.js';

// Browsers send it to the platform routes only.
const COOKIE: SessionCookie = { name: 'gym_platform_session', path: '/api/platform' };

declare global {
  namespace Express {
    interface Request {
      /** The signed-in platform user, set by requirePlatformAuth. */
      platformUser?: PlatformUserRecord;
      platformSession?: SessionRecord;
    }
  }
}

/** The account without its password hash. */
export function publicPlatformUser({ id, email, role, active, mustChangePassword, createdAt }: PlatformUserRecord): PlatformUser {
  return { id, email, role, active, mustChangePassword, createdAt };
}

export const clearPlatformCookie = (res: Response): void => clearCookie(res, COOKIE);

/**
 * The account as it is stored now, or null when it was disabled or its password changed since `user` was read and
 * its password checked. Read it in the unit of work that relies on that check: disabling an account or resetting
 * its password ends its sessions, so nothing may go on under the old password.
 */
export async function stillSignedInAs(repos: PlatformRepositories, user: PlatformUserRecord): Promise<PlatformUserRecord | null> {
  const current = (await repos.platformUsers.findById(user.id))!;
  return current.active && current.passwordHash === user.passwordHash ? current : null;
}

/** Stores a new session for the user, in the caller's unit of work. Answer with it once that succeeded. */
export async function storePlatformSession(repos: PlatformRepositories, userId: string): Promise<{ token: string; csrfToken: string }> {
  const { token, session } = newSession(userId);
  await repos.platformSessions.deleteExpiredForUser(userId, new Date().toISOString());
  await repos.platformSessions.insert(session);
  return { token, csrfToken: session.csrfToken };
}

/** Answers with the stored session: its cookie, the account, and the CSRF token. */
export function answerWithSession(res: Response, user: PlatformUserRecord, { token, csrfToken }: { token: string; csrfToken: string }): void {
  setCookie(res, COOKIE, token);
  const data: PlatformSession = { user: publicPlatformUser(user), csrfToken };
  res.json({ success: true, data });
}

/** Admits a request with a valid platform session and, for a write, its CSRF token. */
export async function requirePlatformAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const refuse = (status: number, error: string): void => { res.status(status).json({ success: false, error }); };
  try {
    const token = readCookie(req, COOKIE);
    if (!token) return refuse(401, 'Authentication required');
    const { platformSessions, platformUsers } = repositories();
    const session = await platformSessions.findByTokenHash(tokenHash(token));
    const user = session && !isExpired(session) ? await platformUsers.findById(session.userId) : null;
    if (!session || !user?.active) {
      if (session) await platformSessions.deleteByTokenHash(session.tokenHash);
      clearPlatformCookie(res);
      return refuse(401, 'Session expired; sign in again');
    }
    if (isWrite(req) && !hasCsrfToken(req, session)) return refuse(403, 'CSRF validation failed');
    req.platformUser = user;
    req.platformSession = session;
    next();
  } catch (error) {
    next(error);
  }
}
