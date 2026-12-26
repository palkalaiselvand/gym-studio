// How every request fails. A client's mistake answers with its own status and message; anything unexpected
// answers 500 with a fixed text, and the details go to the log only, under the request's id.
import type { NextFunction, Request, Response } from 'express';
import { DuplicateKeyError } from '../application/persistence.js';
import { LimitReachedError } from '../application/plans.js';
import { log } from '../logger.js';
import { routeOf } from './request.js';

/**
 * A refusal the client should read. Thrown inside a unit of work, it also rolls back every write the work
 * made, so a refused booking or cancellation leaves nothing behind.
 */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Answers a request that failed. `failure` is what the client reads when the cause is unexpected. `duplicate`
 * is what it reads, with 409, when the request lost a race for a unique key; give it only where that can
 * happen, so a duplicate key anywhere else is reported as the server's fault it is.
 */
export function respondToError(req: Request, res: Response, error: unknown, failure: string, duplicate?: string): void {
  if (error instanceof HttpError) {
    res.status(error.status).json({ success: false, error: error.message });
    return;
  }
  if (error instanceof LimitReachedError) {
    res.status(403).json({ success: false, error: error.message });
    return;
  }
  if (duplicate !== undefined && error instanceof DuplicateKeyError) {
    res.status(409).json({ success: false, error: duplicate });
    return;
  }
  // The route as written (/api/members/:id), never the address: its query can hold a member's name.
  log.error(failure, error, { method: req.method, route: routeOf(req) });
  res.status(500).json({ success: false, error: failure });
}

/** What Express and its JSON parser refuse before a route runs, by status. */
const REFUSED: Record<number, string> = {
  400: 'The request could not be read. Send valid JSON text',
  413: 'The request is too large',
  415: 'The request uses an unsupported encoding'
};

/** The status of an error Express or its middleware raised for a request it could not read, if it is one. */
function refusedStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status in REFUSED ? status : undefined;
}

/** The last middleware: errors no route handled, such as an unreadable body or a failed session lookup. */
export function handleError(error: unknown, req: Request, res: Response, next: NextFunction): void {
  // Too late for another answer: Express closes the connection.
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = error instanceof HttpError ? undefined : refusedStatus(error);
  respondToError(req, res, status === undefined ? error : new HttpError(status, REFUSED[status]), 'The request could not be completed');
}
