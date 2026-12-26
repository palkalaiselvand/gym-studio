// Request rate limits (6.6, #38), counted in the database so every API instance shares them: a tenant's signed-in
// requests per minute, so one busy studio cannot slow the others, and public requests per minute by visitor
// address. Over the limit, the answer is 429 in the standard envelope with Retry-After. When the counters cannot be
// reached the request goes ahead and the failure is logged: the limits protect the service, they are not a gate.
import type { Request, Response } from 'express';
import { windowStart } from '../application/operations.js';
import { repositories } from '../application/persistence.js';
import { log } from '../logger.js';

const MINUTE = 60_000;
export const TOO_MANY_REQUESTS = 'Too many requests. Try again in a minute.';

/** TENANT_REQUESTS_PER_MINUTE (checked at startup), or 1200. */
export const tenantRequestsPerMinute = (): number => Number(process.env.TENANT_REQUESTS_PER_MINUTE?.trim() || 1200);
/** PUBLIC_REQUESTS_PER_MINUTE (checked at startup), or 300. */
export const publicRequestsPerMinute = (): number => Number(process.env.PUBLIC_REQUESTS_PER_MINUTE?.trim() || 300);

/** The visitor's address. Express always sets req.ip for a connected socket; the fallbacks are defensive. */
export function visitorOf(req: Request): string {
  /* c8 ignore next */
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/** Counts the request against `key`. Answers 429 and returns true when the key is over `limit` this minute. */
export async function overLimit(key: string, limit: number, res: Response, now = new Date()): Promise<boolean> {
  let count: number;
  try {
    count = await repositories().rateLimits.hit(key, windowStart(now, MINUTE));
  } catch (error) {
    log.error('The request could not be counted against its rate limit', error);
    return false;
  }
  if (count <= limit) return false;
  res.setHeader('Retry-After', Math.max(1, Math.ceil((MINUTE - (now.getTime() % MINUTE)) / 1000)));
  res.status(429).json({ success: false, error: TOO_MANY_REQUESTS });
  return true;
}

export const tenantLimit = (req: Request, res: Response): Promise<boolean> =>
  overLimit(`tenant:${req.tenantId}`, tenantRequestsPerMinute(), res);

export const publicLimit = (req: Request, res: Response): Promise<boolean> =>
  overLimit(`public:${visitorOf(req)}`, publicRequestsPerMinute(), res);
