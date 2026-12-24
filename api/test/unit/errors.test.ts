// The safe error responses in src/routes/errors.ts, called directly: the last middleware sees errors that no
// route can produce on purpose (a handler throwing outside its try block, odd thrown values).
import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DuplicateKeyError } from '../../src/application/persistence.js';
import { DUPLICATE_RECORD_MESSAGE, errorHandler, serverError } from '../../src/routes/errors.js';

function fakeResponse() {
  const res = { statusCode: 0, body: undefined as unknown } as { statusCode: number; body: unknown; status: (code: number) => typeof res; json: (body: unknown) => typeof res };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

const req = { requestId: 'REQ-1', method: 'GET', originalUrl: '/api/members' } as Request;
const next = (() => undefined) as NextFunction;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('serverError', () => {
  it('logs the error with the request id and answers the fixed message', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = fakeResponse();
    serverError(req, res as unknown as Response, new Error('relation "members" does not exist'), 'Members could not be loaded');
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Members could not be loaded', requestId: 'REQ-1' });
    expect(log.mock.calls[0][0]).toBe('Members could not be loaded [request REQ-1] GET /api/members');
  });

  it('answers 409 for a duplicate key, without naming the key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = fakeResponse();
    serverError(req, res as unknown as Response, new DuplicateKeyError('duplicate key value violates unique constraint "x"', 'x'), 'Member could not be updated');
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ success: false, error: DUPLICATE_RECORD_MESSAGE });
    expect(warn.mock.calls[0][0]).toContain('duplicate x');
  });
});

describe('errorHandler', () => {
  it.each([
    [{ status: 400, type: 'entity.parse.failed' }, 400, 'The request body is not valid JSON'],
    [{ status: 413, type: 'entity.too.large' }, 413, 'The request body is too large'],
    [{ status: 415, type: 'encoding.unsupported' }, 415, 'The request could not be read'],
  ])('keeps a client error\'s status with a fixed message (%o)', (error, status, message) => {
    const res = fakeResponse();
    errorHandler(Object.assign(new Error('internal parser text'), error), req, res as unknown as Response, next);
    expect(res.statusCode).toBe(status);
    expect(res.body).toEqual({ success: false, error: message });
  });

  it.each([
    ['an error with no status', new Error('boom')],
    ['a server error status', Object.assign(new Error('boom'), { status: 503 })],
    ['a status that is not a number', Object.assign(new Error('boom'), { status: '400' })],
    ['null', null],
  ])('answers 500 for %s', (_name, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = fakeResponse();
    errorHandler(error, req, res as unknown as Response, next);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'The request could not be completed', requestId: 'REQ-1' });
  });
});
