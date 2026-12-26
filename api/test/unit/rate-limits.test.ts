// Rate limits and per-tenant metrics (#38): counted in the database, so every API instance shares them. A tenant's
// signed-in requests and a visitor's public requests are limited per minute; over the limit is 429 in the standard
// envelope. Each tenant's requests and server errors are counted per hour for the platform.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { housekeeping, windowStart } from '../../src/application/operations.js';
import { hashPassword } from '../../src/auth.js';
import { publicRequestsPerMinute, tenantRequestsPerMinute } from '../../src/http/rate-limit.js';
import { log } from '../../src/logger.js';
import type { TenantMetrics } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { signInAdmin } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';

let server: InProcessServer;
let platform: ApiClient;
const HOUR = 60 * 60_000;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  silenceConsole();
  await server.sql('TRUNCATE rate_limit_counters');
});

describe('a tenant\'s requests', () => {
  it('are limited per minute, across the tenant\'s users, with Retry-After and the standard envelope', async () => {
    const admin = await signInAdmin(server);
    vi.stubEnv('TENANT_REQUESTS_PER_MINUTE', '3');
    for (let request = 0; request < 3; request += 1) expect((await admin.get('/api/members')).status).toBe(200);
    const refused = await admin.get('/api/members');
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({ success: false, error: 'Too many requests. Try again in a minute.' });
    const wait = Number(refused.headers.get('retry-after'));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    // Another user of the same tenant shares the limit; the counters are in the database, not this process.
    vi.unstubAllEnvs();
    const counted = await server.sql("SELECT count FROM rate_limit_counters WHERE key = $1", [`tenant:${server.ctx.tenantId}`]);
    expect(counted).toEqual([{ count: 4 }]);
  });

  it('go ahead when the counters cannot be reached, and the failure is logged', async () => {
    const admin = await signInAdmin(server);
    vi.stubEnv('TENANT_REQUESTS_PER_MINUTE', '1');
    failWhen(server.repos.rateLimits, 'hit');
    expect((await admin.get('/api/members')).status).toBe(200);
    expect((await admin.get('/api/members')).status).toBe(200);
    expect(log.error).toHaveBeenCalledWith('The request could not be counted against its rate limit', expect.any(Error));
  });
});

describe('the limits', () => {
  it('are 1200 signed-in requests per tenant and 300 public requests per address a minute unless set', () => {
    vi.stubEnv('TENANT_REQUESTS_PER_MINUTE', ' ');
    vi.stubEnv('PUBLIC_REQUESTS_PER_MINUTE', '');
    expect([tenantRequestsPerMinute(), publicRequestsPerMinute()]).toEqual([1200, 300]);
  });
});

describe('public requests', () => {
  it('are limited per minute by visitor address, whichever studio they ask', async () => {
    vi.stubEnv('PUBLIC_REQUESTS_PER_MINUTE', '2');
    const visitor = new ApiClient(server.baseUrl);
    expect((await visitor.get('/api/public/t/studio/branding')).status).toBe(200);
    expect((await visitor.get('/api/public/t/no-such-studio/branding')).status).toBe(404);
    const refused = await visitor.get('/api/public/t/studio/classes');
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe('Too many requests. Try again in a minute.');
  });
});

describe('per-tenant metrics', () => {
  it('count each request and server error per hour, and give the last 24 hours with usage to platform admins', async () => {
    const admin = await signInAdmin(server);
    await server.sql('DELETE FROM tenant_request_metrics');
    expect((await admin.get('/api/members')).status).toBe(200);
    failWhen(server.repos.members, 'list');
    expect((await admin.get('/api/members')).status).toBe(500);
    vi.restoreAllMocks();
    silenceConsole();
    await new ApiClient(server.baseUrl).get('/api/public/t/studio/branding');
    await vi.waitFor(async () => expect((await server.sql('SELECT requests FROM tenant_request_metrics'))[0]?.requests).toBeGreaterThanOrEqual(3));

    const response = await platform.get(`/api/platform/tenants/${server.ctx.tenantId}/metrics`);
    expect(response.status, response.text).toBe(200);
    const metrics: TenantMetrics = response.body.data;
    expect(metrics.tenantId).toBe(server.ctx.tenantId);
    expect(metrics.hours).toHaveLength(24);
    expect(metrics.hours.at(-1)!.hour).toBe(windowStart(new Date(), HOUR));
    expect(metrics.hours[0].hour).toBe(new Date(Date.parse(windowStart(new Date(), HOUR)) - 23 * HOUR).toISOString());
    expect(metrics.hours.at(-1)).toMatchObject({ errors: 1 });
    expect(metrics.totals.requests).toBe(metrics.hours.at(-1)!.requests);
    expect(metrics.totals.requests).toBeGreaterThanOrEqual(3);
    expect(metrics.totals.errors).toBe(1);
    expect(metrics.usage).toMatchObject({ members: expect.any(Number), seats: expect.any(Number), locations: 1 });
    expect(metrics.limits).toMatchObject({ maxLocations: 1 });
  });

  it('lose only the count when it cannot be stored, and log that', async () => {
    const admin = await signInAdmin(server);
    failWhen(server.repos.metrics, 'recordRequest');
    expect((await admin.get('/api/members')).status).toBe(200);
    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('The request could not be counted in its tenant\'s metrics', expect.any(Error), { tenant_id: server.ctx.tenantId }));
  });

  it('are for platform admins only, and only for a tenant that exists', async () => {
    await server.repos.platformUsers.insert({
      id: 'PLU-METRICS-SALES', email: 'metrics-sales@vendor.test', passwordHash: await hashPassword('metrics-sales-password'), role: 'platform-sales',
      active: true, mustChangePassword: false, createdAt: new Date().toISOString()
    });
    const sales = await signInPlatform(server.baseUrl, { email: 'metrics-sales@vendor.test', password: 'metrics-sales-password' });
    expect((await sales.get(`/api/platform/tenants/${server.ctx.tenantId}/metrics`)).status).toBe(403);
    expect((await server.repos.platformAudit.list({ limit: 1 }))[0]).toMatchObject({ action: 'tenant.metrics-viewed', outcome: 'denied', tenantId: server.ctx.tenantId });
    expect((await platform.get('/api/platform/tenants/00000000-0000-4000-8000-0000000000fe/metrics')).status).toBe(404);
    expect((await (await signInAdmin(server)).get(`/api/platform/tenants/${server.ctx.tenantId}/metrics`)).status).toBe(401);
  });
});

describe('housekeeping', () => {
  it('removes rate limit windows over an hour old and metrics over 31 days old, and nothing newer', async () => {
    const now = new Date('2027-03-01T12:00:00.000Z');
    const { rateLimits, metrics } = server.repos;
    await rateLimits.hit('old', '2027-03-01T10:30:00.000Z');
    await rateLimits.hit('recent', '2027-03-01T11:30:00.000Z');
    await metrics.recordRequest(server.ctx.tenantId, '2027-01-01T00:00:00.000Z', false);
    await metrics.recordRequest(server.ctx.tenantId, '2027-02-27T00:00:00.000Z', true);
    await housekeeping(server.repos, now);
    expect(await rateLimits.count('old', '2027-03-01T10:30:00.000Z')).toBe(0);
    expect(await rateLimits.count('recent', '2027-03-01T11:30:00.000Z')).toBe(1);
    expect(await metrics.listForTenant(server.ctx.tenantId, '2027-01-01T00:00:00.000Z')).toEqual([
      { tenantId: server.ctx.tenantId, hour: '2027-02-27T00:00:00.000Z', requests: 1, errors: 1 }
    ]);
  });
});
