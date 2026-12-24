// Slows down password guessing: after 10 failed sign-ins from one address, that address waits until 15 minutes
// after its first failure. Counts live in this process.
import type { Request, Response } from 'express';

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

export class SignInThrottle {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  /** The address to count by. */
  key(req: Request): string {
    // Express always sets req.ip for a connected socket; the fallbacks are defensive.
    /* c8 ignore next */
    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  /** Answers 429 and returns true when the address has to wait. */
  refuse(key: string, res: Response): boolean {
    const now = Date.now();
    const failed = this.failures.get(key);
    if (failed && failed.resetAt <= now) this.failures.delete(key);
    else if (failed && failed.count >= MAX_FAILURES) {
      res.setHeader('Retry-After', Math.ceil((failed.resetAt - now) / 1000));
      res.status(429).json({ success: false, error: 'Too many sign-in attempts. Try again later.' });
      return true;
    }
    return false;
  }

  recordFailure(key: string): void {
    const failed = this.failures.get(key) ?? { count: 0, resetAt: Date.now() + WINDOW_MS };
    failed.count += 1;
    this.failures.set(key, failed);
  }

  clear(key: string): void {
    this.failures.delete(key);
  }
}
