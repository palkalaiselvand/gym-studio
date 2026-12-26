// Reading a request at the route edge: its id, and its path, query, and body checked against a schema. A value
// that does not fit throws an HttpError with status 400, which respondToError() turns into the error envelope.
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { HttpError } from './errors.js';

declare global {
  namespace Express {
    interface Request {
      /** Names the request in the log and in the X-Request-Id response header. */
      id: string;
    }
  }
}

/** Gives the request its id. A visitor's own X-Request-Id is ignored, so nobody can write into the log. */
export function assignRequestId(req: Request, res: Response, next: NextFunction): void {
  req.id = randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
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
