// The error handling every request shares (src/http/errors.ts), called directly for cases no route produces.
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DuplicateKeyError } from '../../src/application/persistence.js';
import { handleError, HttpError, respondToError } from '../../src/http/errors.js';
import { log } from '../../src/logger.js';

const req = { id: 'request-1', method: 'GET', originalUrl: '/api/members?search=Private%20Name' } as Request;

function response(headersSent = false) {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    headersSent,
    status(code: number) { sent.status = code; return res; },
    json(body: unknown) { sent.body = body; return res; }
  };
  return { res: res as unknown as Response, sent };
}

beforeEach(() => {
  vi.spyOn(log, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleError', () => {
  it('answers an unexpected error, whatever was thrown, with a fixed text and logs it under the request id', () => {
    for (const thrown of [new Error('secret detail'), 'secret detail', null, { status: 'secret detail' }, { status: 502 }]) {
      const { res, sent } = response();
      handleError(thrown, req, res, vi.fn());
      expect(sent).toEqual({ status: 500, body: { success: false, error: 'The request could not be completed' } });
      // The route, never the address: its query can hold a member's name.
      expect(log.error).toHaveBeenLastCalledWith('The request could not be completed', thrown, { method: 'GET', route: 'no route' });
    }
  });

  it('answers a refusal with its own status and message, without logging it', () => {
    const { res, sent } = response();
    handleError(new HttpError(400, 'Choose a date'), req, res, vi.fn());
    expect(sent).toEqual({ status: 400, body: { success: false, error: 'Choose a date' } });
    expect(log.error).not.toHaveBeenCalled();
  });

  it('leaves an answer that has started to Express', () => {
    const { res, sent } = response(true);
    const next = vi.fn();
    const error = new Error('too late');
    handleError(error, req, res, next);
    expect(next).toHaveBeenCalledWith(error);
    expect(sent).toEqual({});
  });
});

describe('respondToError', () => {
  it('answers a duplicate key with 409 only where the route expects one', () => {
    const expected = response();
    respondToError(req, expected.res, new DuplicateKeyError('key'), 'Not saved', 'Already there');
    expect(expected.sent).toEqual({ status: 409, body: { success: false, error: 'Already there' } });
    const unexpected = response();
    respondToError(req, unexpected.res, new DuplicateKeyError('key'), 'Not saved');
    expect(unexpected.sent).toEqual({ status: 500, body: { success: false, error: 'Not saved' } });
    const other = response();
    respondToError(req, other.res, new Error('disk full'), 'Not saved', 'Already there');
    expect(other.sent.status).toBe(500);
  });
});
