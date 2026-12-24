// What tenant sessions (auth.ts) and platform sessions (platform-auth.ts) share: an opaque token in an HttpOnly
// cookie, stored by its hash, and the CSRF token that every write must repeat in a header.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { SessionRecord } from '../application/persistence.js';

const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;

export interface SessionCookie {
  name: string;
  /** The browser sends the cookie only to addresses under this path. */
  path: string;
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A new session for the user, and the token that opens it, which is never stored. */
export function newSession(userId: string): { token: string; session: SessionRecord } {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    session: {
      tokenHash: tokenHash(token),
      csrfToken: randomBytes(32).toString('base64url'),
      userId,
      expiresAt: new Date(Date.now() + SESSION_DURATION_MS).toISOString()
    }
  };
}

function writeCookie(res: Response, { name, path }: SessionCookie, value: string, maxAgeSeconds: number): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`);
}

export const setCookie = (res: Response, cookie: SessionCookie, value: string): void =>
  writeCookie(res, cookie, value, SESSION_DURATION_MS / 1000);

export const clearCookie = (res: Response, cookie: SessionCookie): void => writeCookie(res, cookie, '', 0);

export function readCookie(req: Request, { name }: SessionCookie): string | undefined {
  return req.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

export const isExpired = (session: SessionRecord): boolean => Date.parse(session.expiresAt) <= Date.now();

export const isWrite = (req: Request): boolean => !['GET', 'HEAD', 'OPTIONS'].includes(req.method);

/** Whether the request carries the session's CSRF token. Compared as hashes, which have one length. */
export function hasCsrfToken(req: Request, session: SessionRecord): boolean {
  const sent = req.header('x-csrf-token');
  return sent !== undefined && timingSafeEqual(Buffer.from(tokenHash(sent)), Buffer.from(tokenHash(session.csrfToken)));
}
