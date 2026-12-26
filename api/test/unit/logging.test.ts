// Structured logging (#37): every line names its request, tenant, and route, or its job and tenant, and none
// holds a request body, a password, a token, an email address, or the database's detail about a record.
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger, errorFields, log, setLogDestination, setLogField, withLogContext } from '../../src/logger.js';
import { runScheduledJobs } from '../../src/scheduled-jobs.js';
import { ApiClient } from '../helpers/client.js';
import { signInAdmin } from '../helpers/fixtures.js';
import { failWhen, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { ADMIN } from '../helpers/server.js';

let lines: Array<Record<string, unknown>> = [];
const sink = new Writable({
  write(chunk, _encoding, done) {
    for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line));
    done();
  }
});

let server: InProcessServer;

beforeAll(async () => {
  vi.stubEnv('LOG_LEVEL', 'info');
  server = await startInProcessServer();
  setLogDestination(sink);
});

afterEach(() => {
  vi.restoreAllMocks();
  lines = [];
});

afterAll(() => {
  setLogDestination();
  vi.unstubAllEnvs();
});

const handled = (route: string) => lines.find((line) => line.msg === 'Request handled' && line.route === route);

describe('request lines', () => {
  it('name the request, its tenant, the route as written, and how it ended, and the id matches the response', async () => {
    const admin = await signInAdmin(server);
    const [member] = await server.repos.members.list(server.ctx);
    const response = await admin.get(`/api/members/${member.id}?search=${encodeURIComponent(member.name)}`);
    await vi.waitFor(() => expect(handled('/api/members/:id')).toBeDefined());
    expect(handled('/api/members/:id')).toMatchObject({
      level: 30, service: 'gym-studio-api', request_id: response.headers.get('x-request-id'), tenant_id: server.ctx.tenantId,
      method: 'GET', status: 200, duration_ms: expect.any(Number), time: expect.any(String)
    });
    const text = JSON.stringify(lines);
    expect(text).not.toContain(member.id);
    expect(text).not.toContain(member.name);
  });

  it('name a public request\'s tenant, and leave out health checks and anything unrouted\'s address', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    await anonymous.post('/api/public/t/studio/auth/login', { email: ADMIN.email, password: ADMIN.password });
    await anonymous.get('/api/health');
    await anonymous.get('/api/no-such-thing/secret-value');
    await vi.waitFor(() => expect(handled('no route')).toBeDefined());
    expect(handled('/api/public/t/:slug/auth/login')).toMatchObject({ tenant_id: server.ctx.tenantId, status: 200 });
    expect(handled('no route')).toMatchObject({ status: 404 });
    expect(handled('no route')).not.toHaveProperty('tenant_id');
    const text = JSON.stringify(lines);
    for (const secret of [ADMIN.email, ADMIN.password, 'secret-value', '/api/health']) expect(text).not.toContain(secret);
  });

  it('log a failed request with its context and the error\'s safe parts only', async () => {
    const admin = await signInAdmin(server);
    const failure = Object.assign(new Error('duplicate key value violates unique constraint "members_pkey"'), {
      code: '23505', detail: 'Key (email)=(someone@example.test) already exists.'
    });
    failWhen(server.repos.members, 'list', () => true, failure);
    const response = await admin.get('/api/members');
    await vi.waitFor(() => expect(lines.find((line) => line.level === 50)).toBeDefined());
    expect(lines.find((line) => line.level === 50)).toMatchObject({
      msg: 'Members could not be loaded', request_id: response.headers.get('x-request-id'), tenant_id: server.ctx.tenantId,
      route: '/api/members/', method: 'GET', err: { type: 'Error', code: '23505', message: failure.message, stack: expect.any(String) }
    });
    expect(JSON.stringify(lines)).not.toContain('someone@example.test');
  });
});

describe('job lines', () => {
  it('name the job, and the tenant it was working for', async () => {
    failWhen(server.repos.members, 'list');
    await runScheduledJobs();
    expect(lines.find((line) => line.msg === 'Failed to process scheduled membership lifecycle changes for a tenant'))
      .toMatchObject({ job: 'membership-lifecycle', tenant_id: server.ctx.tenantId, err: { message: expect.any(String) } });
  });
});

describe('the logger', () => {
  it('redacts secrets and personal data wherever a caller puts them', () => {
    log.info('Something happened', { email: 'a@b.test', user: { password: 'p', email: 'c@d.test', token: 't' }, body: { note: 'n' }, request: { headers: { cookie: 'k', authorization: 'z' } } });
    log.warn('A warning', { csrfToken: 'c', account: { passwordHash: 'h' } });
    const text = JSON.stringify(lines);
    for (const secret of ['a@b.test', '"p"', 'c@d.test', '"t"', '"n"', '"k"', '"z"', '"c"', '"h"']) expect(text).not.toContain(secret);
    expect(lines[1]).toMatchObject({ level: 40, msg: 'A warning', csrfToken: '[redacted]' });
  });

  it('keeps only an error\'s type, code, message, and stack, and only the kind of anything else thrown', () => {
    expect(errorFields('a member\'s name')).toEqual({ type: 'string' });
    expect(errorFields(Object.assign(new TypeError('bad'), { code: 7, detail: 'x' }))).toEqual({ type: 'TypeError', message: 'bad', stack: expect.any(String) });
    log.error('Without an error');
    expect(lines.at(-1)).toMatchObject({ msg: 'Without an error' });
    expect(lines.at(-1)).not.toHaveProperty('err');
  });

  it('adds fields for work in a context, and ignores a field set outside any', () => {
    setLogField('tenant_id', 'nobody');
    withLogContext({ job: 'outer' }, () => withLogContext({ tenant_id: 't-1' }, () => {
      setLogField('route', '/inner');
      log.info('Inside');
    }));
    log.info('Outside');
    expect(lines.at(-2)).toMatchObject({ msg: 'Inside', job: 'outer', tenant_id: 't-1', route: '/inner' });
    expect(lines.at(-1)).not.toHaveProperty('tenant_id');
  });

  it('logs at the level LOG_LEVEL names, info by default', () => {
    vi.stubEnv('LOG_LEVEL', '');
    expect(createLogger(sink).level).toBe('info');
    vi.stubEnv('LOG_LEVEL', 'warn');
    expect(createLogger(sink).level).toBe('warn');
    vi.stubEnv('LOG_LEVEL', 'info');
  });
});
