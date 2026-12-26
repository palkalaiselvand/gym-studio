// Reading a request at the route edge: its id, and its path, query, and body checked against a schema. A value
// that does not fit throws an HttpError with status 400, which respondToError() turns into the error envelope.
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { windowStart } from '../application/operations.js';
import { repositories } from '../application/persistence.js';
import { log, withLogContext } from '../logger.js';
import { HttpError } from './errors.js';

declare global {
  namespace Express {
    interface Request {
      /** Names the request in the log and in the X-Request-Id response header. */
      id: string;
      /** The body as received, kept only for a payment webhook, whose signature covers the exact bytes. */
      rawBody?: Buffer;
    }
  }
}

const ROUTE_BASE = Symbol('the mount path of the matched route');
type Routed = Request & { [ROUTE_BASE]?: string };

/** The route as the code names it (/api/members/:id), never the address, whose path and query hold records' data. */
export function routeOf(req: Request): string {
  if (!req.route) return 'no route';
  // A mount path holds the values it matched, such as a studio's address: put the parameter's name back.
  const base = (req as Routed)[ROUTE_BASE]!.replace(/^\/api\/public\/t\/[^/]+/, '/api/public/t/:slug');
  return `${base}${req.route.path}`;
}

/** Keeps the router's mount path when Express matches a route: Express resets req.baseUrl as the request leaves it. */
function rememberRouteBase(req: Routed): void {
  let route: unknown;
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => route,
    set(value: unknown) {
      route = value;
      req[ROUTE_BASE] = req.baseUrl;
    }
  });
}

/** Adds the request to its tenant's hourly metrics (#38). A failure is logged and loses only this count. */
function countForTenant(tenantId: string, status: number): void {
  repositories().metrics.recordRequest(tenantId, windowStart(new Date(), 60 * 60_000), status >= 500)
    .catch((error: unknown) => log.error('The request could not be counted in its tenant\'s metrics', error, { tenant_id: tenantId }));
}

/**
 * Gives the request its id, and its log context (#37): every line logged while it is handled carries the id, and
 * its tenant once that is known. A visitor's own X-Request-Id is ignored, so nobody can write into the log. A line
 * says how each request ended, except health checks, which come every few seconds.
 */
export function assignRequestId(req: Request, res: Response, next: NextFunction): void {
  req.id = randomUUID();
  res.setHeader('X-Request-Id', req.id);
  rememberRouteBase(req);
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/api/health') return;
    if (req.tenantId) countForTenant(req.tenantId, res.statusCode);
    log.info('Request handled', {
      request_id: req.id, ...(req.tenantId ? { tenant_id: req.tenantId } : {}), route: routeOf(req), method: req.method,
      status: res.statusCode, duration_ms: Number((process.hrtime.bigint() - started) / 1_000_000n)
    });
  });
  withLogContext({ request_id: req.id }, next);
}

/** Text PostgreSQL cannot store: a null character, or half of a surrogate pair. */
const UNSTORABLE = /\0|\p{Surrogate}/u;

/** JSON.parse reviver for request bodies: refuses text that could not be stored. */
export function refuseUnstorableText(key: string, value: unknown): unknown {
  if (UNSTORABLE.test(key) || (typeof value === 'string' && UNSTORABLE.test(value))) {
    throw new SyntaxError('The text holds characters that cannot be stored');
  }
  return value;
}

type Issue = z.core.$ZodIssue;

function parse<Schema extends z.ZodType>(schema: Schema, value: unknown, describe: (issue: Issue) => string): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new HttpError(400, describe(result.error.issues[0]));
}

const message = (issue: Issue): string => issue.message;

/** For schemas without messages of their own: names the field, for example "hours.sunday: Invalid input: ...". */
export function messageWithPath(issue: Issue): string {
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
}

/** The request's body. Express leaves it undefined when there is none, which counts as an empty object. */
export function readBody<Schema extends z.ZodType>(req: Request, schema: Schema, describe = message): z.output<Schema> {
  return parse(schema, req.body ?? {}, describe);
}

export function readQuery<Schema extends z.ZodType>(req: Request, schema: Schema): z.output<Schema> {
  return parse(schema, req.query, message);
}

const RECORD_ID = /^[\w.:-]{1,100}$/;

/** The record id the URL names (the route's `:id`). */
export function pathId(req: Request): string {
  const id = String(req.params.id);
  if (!RECORD_ID.test(id)) throw new HttpError(400, 'The id in the address is not valid');
  return id;
}
