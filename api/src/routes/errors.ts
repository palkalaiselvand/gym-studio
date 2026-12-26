// Safe API errors: a failed request answers with a fixed message, never the error's own text, which can
// name tables, constraints, or internals. The details go to the log with the request's id, which the
// response carries so a report can be matched to its log line.
import type { NextFunction, Request, Response } from 'express';
import { DuplicateKeyError } from '../application/persistence.js';

export const DUPLICATE_RECORD_MESSAGE = 'Another record already has these details';

/** Answers a route's unexpected failure: 409 for a duplicate key, otherwise 500 with `message`. */
export function serverError(req: Request, res: Response, error: unknown, message: string): Response {
  if (error instanceof DuplicateKeyError) {
    console.warn(`${message} [request ${req.requestId}]: duplicate ${error.key}`);
    return res.status(409).json({ success: false, error: DUPLICATE_RECORD_MESSAGE });
  }
  console.error(`${message} [request ${req.requestId}] ${req.method} ${req.originalUrl}`, error);
  return res.status(500).json({ success: false, error: message, requestId: req.requestId });
}

interface HttpError {
  status?: unknown;
  type?: unknown;
}

const BODY_ERRORS: Record<string, string> = {
  'entity.parse.failed': 'The request body is not valid JSON',
  'entity.too.large': 'The request body is too large',
};

/**
 * The last middleware: errors no route answered, such as a body the JSON parser refused or a handler that
 * threw outside its try block. A client error keeps its status with a fixed message; anything else is a 500.
 */
export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const { status, type } = (error ?? {}) as HttpError;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ success: false, error: BODY_ERRORS[String(type)] ?? 'The request could not be read' });
    return;
  }
  serverError(req, res, error, 'The request could not be completed');
}
