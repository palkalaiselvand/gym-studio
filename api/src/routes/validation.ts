// Request checks at the route edge (#66), answered with the usual error envelope before any handler runs.
// Handlers still check each field they read; these checks make sure every request has the shape a handler
// expects: a JSON object body, query parameters that are single strings, and ids in the address that look
// like ids.
import type { NextFunction, Request, Response } from 'express';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function refuse(res: Response, error: string): void {
  res.status(400).json({ success: false, error });
}

/**
 * A body, when a request has one, must be a JSON object. The JSON parser already refuses bare values such as
 * a string or null, so what is left to refuse here is an array.
 */
export function requireObjectBody(req: Request, res: Response, next: NextFunction): void {
  if (BODY_METHODS.has(req.method) && Array.isArray(req.body)) {
    refuse(res, 'The request body must be a JSON object');
    return;
  }
  next();
}

/** Every query parameter must appear once, as text: `?tier=a&tier=b` is refused. */
export function requireSingleQueryValues(req: Request, res: Response, next: NextFunction): void {
  if (Object.values(req.query).some((value) => typeof value !== 'string')) {
    refuse(res, 'Each query parameter must be given once, as text');
    return;
  }
  next();
}

/** For `router.param('id', checkIdParam)`: an id in the address is 1 to 128 letters, digits, and `._:-`. */
export function checkIdParam(_req: Request, res: Response, next: NextFunction, id: string): void {
  if (!ID.test(id)) {
    refuse(res, 'The id in the address is not valid');
    return;
  }
  next();
}
