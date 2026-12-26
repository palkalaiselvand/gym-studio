// A tenant's lifecycle in the platform console (#27, #28): suspension and reactivation, offboarding with its
// retention window and final export, and deletion. The suspension drill itself is test/integration/restricted-admin.test.ts.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { DEFAULT_TENANT_ID, systemContext } from '../../src/application/tenancy.js';
import type { CreatedTenant, PlatformAuditEvent, PlatformTenant } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { enrollmentBody, signInAdmin, uniqueEmail } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';

const TENANTS = '/api/platform/tenants';
const UNAVAILABLE = 'This studio is no longer available';
const PASSWORD = 'lifecycle-owner-password-1';
const DAY = 24 * 60 * 60 * 1000;

let server: InProcessServer;
let repos: Repositories;
let platform: ApiClient;
let count = 0;

const anonymous = () => new ApiClient(server.baseUrl);
const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];

/** A studio with a signed-in admin and a signed-in member. */
async function studio() {
  count += 1;
  const slug = `cycle-${count}`;
  const created: CreatedTenant = (await platform.post(TENANTS, {
    name: `Cycle ${count}`, slug, planCode: 'GROWTH', ownerEmail: uniqueEmail('owner'),
    location: { name: 'Main', timezone: 'Asia/Kolkata', countryCode: 'IN' }
  })).body.data;
  const admin = anonymous();
  const accepted = await admin.post(`/api/public/t/${slug}/invites/${created.invite.url.split('/').pop()}/accept`, { password: PASSWORD });
  expect(accepted.status, accepted.text).toBe(201);
  const member = anonymous();
  const enrolled = await member.post(`/api/public/t/${slug}/enrollments`, enrollmentBody());
  expect(enrolled.status, enrolled.text).toBe(201);
  return { id: created.tenant.id, slug, path: `${TENANTS}/${created.tenant.id}`, admin, member, ownerEmail: created.invite.email };
}

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  silenceConsole();
});

describe('suspension', () => {
  it('restricts the studio\'s staff only, is audited, and can be lifted', async () => {
    const { path, id, admin, member } = await studio();
    const suspended = await platform.post(`${path}/suspend`);
    expect(suspended.body.data).toMatchObject({ status: 'suspended', deletableAfter: null });
    expect(await newest()).toMatchObject({ action: 'tenant.suspended', outcome: 'success', tenantId: id, details: { status: 'suspended', previousStatus: 'active' } });
    expect((await admin.put('/api/studio', { tagline: 'No' })).status).toBe(403);
    expect((await member.get('/api/auth/me')).body.data.tenantStatus).toBe('suspended');
    expect((await platform.post(`${path}/reactivate`)).body.data.status).toBe('active');
    expect(await newest()).toMatchObject({ action: 'tenant.reactivated', details: { status: 'active', previousStatus: 'suspended' } });
    expect((await admin.put('/api/studio', { tagline: 'Yes' })).status).toBe(200);
  });
});

describe('offboarding', () => {
  it('signs everyone out, refuses sign-in, and makes the public pages unavailable', async () => {
    const { path, id, slug, admin, member, ownerEmail } = await studio();
    const offboarded = await platform.post(`${path}/offboard`);
    expect(offboarded.status, offboarded.text).toBe(200);
    const { statusChangedAt, deletableAfter } = offboarded.body.data as PlatformTenant;
    expect(offboarded.body.data.status).toBe('offboarding');
    expect(Date.parse(deletableAfter!) - Date.parse(statusChangedAt!)).toBe(30 * DAY);
    expect(await newest()).toMatchObject({ action: 'tenant.offboarded', tenantId: id, details: { status: 'offboarding', previousStatus: 'active' } });

    for (const client of [admin, member]) expect((await client.get('/api/auth/me')).status).toBe(401);
    for (const route of ['/branding', '/studio', '/classes']) {
      const response = await anonymous().get(`/api/public/t/${slug}${route}`);
      expect(response.status, route).toBe(410);
      expect(response.body.error).toBe(UNAVAILABLE);
    }
    expect((await anonymous().post(`/api/public/t/${slug}/auth/login`, { email: ownerEmail, password: PASSWORD })).status).toBe(410);
    expect((await platform.get(path)).body.data.status).toBe('offboarding');
  });

  it('ends a session started meanwhile', async () => {
    const { id, admin } = await studio();
    // As if the session were started between the offboarding and its sign-out of everyone.
    await repos.tenants.update(id, { status: 'offboarding', statusChangedAt: new Date().toISOString() });
    const response = await admin.get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe(UNAVAILABLE);
    expect((await admin.get('/api/auth/me')).body.error).toBe('Authentication required');
    await repos.tenants.update(id, { status: 'active' });
  });

  it('refuses the default tenant\'s sign-in once it is closed', async () => {
    const { ctx } = server;
    await repos.tenants.update(ctx.tenantId, { status: 'deleted' });
    try {
      const response = await anonymous().post('/api/public/t/studio/auth/login', { email: 'admin@suite.test', password: 'suite-admin-password-1' });
      expect(response.status).toBe(410);
      expect(response.body.error).toBe(UNAVAILABLE);
    } finally {
      await repos.tenants.update(ctx.tenantId, { status: 'active' });
    }
    expect((await signInAdmin(server)).csrfToken).toBeTruthy();
  });

  it('gives a platform admin the final export while offboarding, and audits each download', async () => {
    const { path, id } = await studio();
    const early = await platform.get(`${path}/export`);
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('A final export is available while the tenant is offboarding');
    await platform.post(`${path}/offboard`);
    const exported = await platform.get(`${path}/export`);
    expect(exported.status, exported.text).toBe(200);
    expect(exported.body.data).toMatchObject({ schemaVersion: 2, tenant: { id, status: 'offboarding' }, data: { members: [expect.anything()], userAccounts: expect.any(Array) } });
    expect(exported.text).not.toContain('passwordHash');
    expect(await newest()).toMatchObject({ action: 'tenant.exported', outcome: 'success', tenantId: id });
    expect(await repos.members.count(systemContext('test', id))).toBe(1);
  });

  it('can be stopped within the retention window, and is deleted only after it', async () => {
    const { path, id, admin } = await studio();
    await platform.post(`${path}/offboard`);
    const early = await platform.post(`${path}/delete`);
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/^The tenant is kept until \S+, when its retention window ends$/);

    expect((await platform.post(`${path}/reactivate`)).body.data).toMatchObject({ status: 'active', deletableAfter: null });
    // Sessions ended by the offboarding stay ended; signing in works again.
    expect((await admin.get('/api/auth/me')).status).toBe(401);
    await platform.post(`${path}/offboard`);

    await repos.tenants.update(id, { statusChangedAt: new Date(Date.now() - 31 * DAY).toISOString() });
    const deleted = await platform.post(`${path}/delete`);
    expect(deleted.status, deleted.text).toBe(200);
    expect(deleted.body.data).toMatchObject({ status: 'deleted', deletableAfter: null, usage: { seats: 0, locations: 0, members: 0 } });
    expect(await newest()).toMatchObject({ action: 'tenant.deleted', details: { status: 'deleted', previousStatus: 'offboarding', dataRemoved: true } });
    // The hard delete (#40): no record of the tenant remains, only its minimal metadata and the audit log.
    const dump = await repos.tenantData.exportAll(systemContext('test', id));
    expect(Object.values(dump).flat()).toEqual([]);
    expect(await repos.metrics.listForTenant(id, '2000-01-01T00:00:00.000Z')).toEqual([]);
    expect(await repos.tenants.findById(id)).toMatchObject({ id, status: 'deleted' });
    expect((await repos.platformAudit.list({ tenantId: id, limit: 100 })).length).toBeGreaterThan(2);
    // Another tenant is untouched.
    expect(await repos.members.count(systemContext('test', DEFAULT_TENANT_ID))).toBeGreaterThan(0);
  });

  it('uses the retention window that TENANT_RETENTION_DAYS sets', async () => {
    vi.stubEnv('TENANT_RETENTION_DAYS', '7');
    const { path } = await studio();
    const { statusChangedAt, deletableAfter } = (await platform.post(`${path}/offboard`)).body.data as PlatformTenant;
    expect(Date.parse(deletableAfter!) - Date.parse(statusChangedAt!)).toBe(7 * DAY);
  });
});

describe('the lifecycle rules', () => {
  it('refuse every change the current status does not allow', async () => {
    const { path, id } = await studio();
    const refusals: Array<[string, string]> = [
      ['reactivate', 'The tenant is active, so it cannot be reactivated'],
      ['delete', 'The tenant is active, so it cannot be deleted']
    ];
    for (const [change, message] of refusals) {
      const response = await platform.post(`${path}/${change}`);
      expect(response.status, change).toBe(409);
      expect(response.body.error).toBe(message);
    }
    expect(await newest()).toMatchObject({ action: 'tenant.deleted', outcome: 'failed', tenantId: id });
    await platform.post(`${path}/suspend`);
    expect((await platform.post(`${path}/offboard`)).body.data.status).toBe('offboarding');
    expect((await platform.post(`${path}/suspend`)).body.error).toBe('The tenant is offboarding, so it cannot be suspended');
    expect((await platform.post(`${path}/offboard`)).body.error).toBe('The tenant is offboarding, so it cannot be offboarded');
    await repos.tenants.update(id, { status: 'deleted' });
    for (const change of ['suspend', 'reactivate', 'offboard', 'delete']) {
      expect((await platform.post(`${path}/${change}`)).body.error, change).toMatch(/^The tenant is deleted, so it cannot be /);
    }
  });

  it('are for platform administrators, about tenants that exist', async () => {
    await repos.platformUsers.insert({
      id: 'PLU-CYCLE-SALES', email: 'cycle-sales@vendor.test', passwordHash: (await repos.platformUsers.list())[0].passwordHash,
      role: 'platform-sales', active: true, mustChangePassword: false, createdAt: new Date().toISOString()
    });
    const sales = await signInPlatform(server.baseUrl, { email: 'cycle-sales@vendor.test', password: PLATFORM_ADMIN.password });
    const tenant = `${TENANTS}/${server.ctx.tenantId}`;
    for (const change of ['suspend', 'reactivate', 'offboard', 'delete']) {
      expect((await sales.post(`${tenant}/${change}`)).status, change).toBe(403);
      expect((await platform.post(`${TENANTS}/00000000-0000-4000-8000-0000000000ff/${change}`)).status, change).toBe(404);
      expect((await platform.post(`${TENANTS}/not-an-id/${change}`)).status, change).toBe(404);
    }
    expect((await sales.get(`${tenant}/export`)).status).toBe(403);
    expect((await platform.get(`${TENANTS}/00000000-0000-4000-8000-0000000000ff/export`)).status).toBe(404);
    expect((await (await signInAdmin(server)).post(`${tenant}/suspend`)).status).toBe(401);
  });

  it('change nothing when a step fails', async () => {
    const { path, id, admin } = await studio();
    failWhen(repos.sessions, 'deleteAll');
    const response = await platform.post(`${path}/offboard`);
    expect(response.body).toEqual({ success: false, error: 'The tenant could not be offboarded' });
    expect((await repos.tenants.findById(id))!.status).toBe('active');
    expect((await admin.get('/api/auth/me')).status).toBe(200);
    failWhen(repos.tenantData, 'exportAll');
    await repos.tenants.update(id, { status: 'offboarding' });
    expect((await platform.get(`${path}/export`)).body).toEqual({ success: false, error: 'The export could not be generated' });
  });

  it('refuse a session whose tenant cannot be found', async () => {
    const admin = await signInAdmin(server);
    vi.spyOn(repos.tenants, 'findById').mockResolvedValueOnce(null);
    const response = await admin.get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe(UNAVAILABLE);
  });
});
