// Slows down password guessing: after 10 failed sign-ins from one address in a 15-minute window, that address waits
// until the window ends. Since 6.6 (#38) the counts are in the database, so every API instance shares them. Each
// throttle has its own scope: tenant sign-in failures do not lock out the platform console, or the other way round.
import type { Request, Response } from 'express';
import { windowStart } from '../application/operations.js';
import { repositories } from '../application/persistence.js';
import { visitorOf } from './rate-limit.js';

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

export class SignInThrottle {
  constructor(private readonly scope: string) {}

  /** What to count by: the scope and the visitor's address. */
  key(req: Request): string {
    return `sign-in:${this.scope}:${visitorOf(req)}`;
  }

  /** Answers 429 and returns true when the address has to wait. */
  async refuse(key: string, res: Response): Promise<boolean> {
    const now = Date.now();
    const start = windowStart(new Date(now), WINDOW_MS);
    if (await repositories().rateLimits.count(key, start) < MAX_FAILURES) return false;
    res.setHeader('Retry-After', Math.ceil((Date.parse(start) + WINDOW_MS - now) / 1000));
    res.status(429).json({ success: false, error: 'Too many sign-in attempts. Try again later.' });
    return true;
  }

  async recordFailure(key: string): Promise<void> {
    await repositories().rateLimits.hit(key, windowStart(new Date(), WINDOW_MS));
  }

  async clear(key: string): Promise<void> {
    await repositories().rateLimits.clear(key);
  }
}
