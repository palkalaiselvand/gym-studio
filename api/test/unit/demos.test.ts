// The demo tenant factory (milestone 6.5, #29–#35): create from a template with generated sign-ins, list, extend,
// reset, regenerate sign-ins, delete, expiry, and the purge job. Platform sales and admins only, and demos only.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { purgeExpiredDemos } from '../../src/application/demos.js';
import { unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { systemContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import { runScheduledJobs } from '../../src/scheduled-jobs.js';
import type { DemoAccess, PlatformAuditEvent, PlatformTenant } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { signInAdmin } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';
import { tenantRecord } from '../helpers/tenants.js';
import { log } from '../../src/logger.js';

const DEMOS = '/api/platform/demos';
const DAY = 24 * 60 * 60 * 1000;
const SALES = { email: 'demo-sales@vendor.test', password: 'demo-sales-password-1' };

let server: InProcessServer;
let repos: Repositories;
let platform: ApiClient;
let sales: ApiClient;

const anonymous = () => new ApiClient(server.baseUrl);
const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];
const credential = (access: DemoAccess, role: string) => access.credentials.find((item) => item.role === role)!;

async function create(as = sales, templateId = 'boutique-studio', prospect = 'Acme Fitness'): Promise<DemoAccess> {
  const response = await as.post(DEMOS, { templateId, prospect });
  expect(response.status, response.text).toBe(201);
  return response.body.data;
}

async function signInto(access: DemoAccess, role: string, password = credential(access, role).password) {
  const client = anonymous();
  const response = await client.post(`/api/public/t/${access.tenant.slug}/auth/login`, { email: credential(access, role).email, password });
  return { client, response };
}

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  await repos.platformUsers.insert({
    id: 'PLU-DEMO-SALES', email: SALES.email, passwordHash: await hashPassword(SALES.password), role: 'platform-sales',
    active: true, mustChangePassword: false, createdAt: new Date().toISOString()
  });
  sales = await signInPlatform(server.baseUrl, SALES);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  silenceConsole();
});

describe('templates', () => {
  it('are listed with their versions and locations', async () => {
    const response = await sales.get(`${DEMOS}/templates`);
    expect(response.body.data).toEqual([
      expect.objectContaining({ id: 'boutique-studio', version: 1, name: 'Boutique studio, single location', locations: 1 }),
      expect.objectContaining({ id: 'multi-location-chain', version: 1, name: 'Multi-location chain', locations: 3 })
    ]);
  });
});

describe('creating a demo', () => {
  it('makes an ENTERPRISE demo tenant for 14 days, with three sign-ins that work once and are audited', async () => {
    const started = Date.now();
    const access = await create();
    // #35: creation time, measured. Pillar 8 asks for well under 2 minutes.
    expect(Date.now() - started).toBeLessThan(10_000);
    const { tenant, credentials, url } = access;
    expect(tenant).toMatchObject({
      isDemo: true, planCode: 'ENTERPRISE', status: 'active', name: 'Acme Fitness (demo)', slug: expect.stringMatching(/^demo-[0-9a-f]{8}$/),
      demo: { templateId: 'boutique-studio', templateVersion: 1, prospect: 'Acme Fitness', createdBy: 'PLU-DEMO-SALES', createdByEmail: SALES.email }
    });
    expect(Date.parse(tenant.demo!.expiresAt) - started).toBeGreaterThan(14 * DAY - 60_000);
    expect(url).toBe(`/t/${tenant.slug}`);
    expect(credentials.map((item) => item.role)).toEqual(['admin', 'staff', 'member']);
    expect(credentials.every((item) => item.email.endsWith(`@${tenant.slug}.example`) && item.password.length >= 16)).toBe(true);
    expect(await newest()).toMatchObject({ action: 'demo.created', outcome: 'success', tenantId: tenant.id, actorPlatformUserId: 'PLU-DEMO-SALES', details: { templateId: 'boutique-studio', templateVersion: 1 } });
    expect(JSON.stringify(await newest())).not.toContain(credentials[0].password);

    for (const role of ['admin', 'staff', 'member']) {
      const { client, response } = await signInto(access, role);
      expect(response.status, role).toBe(200);
      expect(response.body.data).toMatchObject({ isDemo: true, tenantSlug: tenant.slug, user: { role } });
      expect((await client.get('/api/auth/me')).body.data.isDemo).toBe(true);
    }
    const ctx = systemContext('test', tenant.id);
    expect(await repos.members.count(ctx)).toBe(7);
    const { user } = (await signInto(access, 'member')).response.body.data;
    expect((await repos.members.findById(ctx, user.memberId))!.membership.status).toBe('active');
    expect((await anonymous().get(`/api/public/t/${tenant.slug}/branding`)).body.data.isDemo).toBe(true);
    expect((await anonymous().get('/api/public/t/studio/branding')).body.data.isDemo).toBe(false);
  });

  it('loads the multi-location chain across its three clubs', async () => {
    const access = await create(platform, 'multi-location-chain', 'Summit prospect');
    expect(access.tenant.usage.locations).toBe(3);
    expect(access.tenant.demo!.createdByEmail).toBe(PLATFORM_ADMIN.email);
    const { client } = await signInto(access, 'admin');
    expect((await client.get('/api/locations')).body.data.map((location: { name: string }) => location.name)).toEqual(['Downtown', 'Riverside', 'Hillcrest']);
  });

  it('refuses what it cannot make, and keeps to a sales account\'s limit when one is set', async () => {
    for (const [body, message] of [
      [{ templateId: 'gym-empire', prospect: 'Acme' }, 'Choose a demo template from the list'],
      [{ templateId: 'boutique-studio', prospect: 'A' }, 'Name who the demo is for in 2 to 60 characters']
    ] as const) {
      const response = await sales.post(DEMOS, body);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe(message);
    }
    const own = (await repos.tenants.list()).filter((tenant) => tenant.demo?.createdBy === 'PLU-DEMO-SALES').length;
    vi.stubEnv('DEMO_LIMIT_PER_SALES_USER', String(own));
    const refused = await sales.post(DEMOS, { templateId: 'boutique-studio', prospect: 'One too many' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(`You have ${own} demos, the most one account may keep. Delete one first.`);
    // Platform admins are not limited.
    await create(platform);
  });

  it('stores nothing when a step fails', async () => {
    const before = (await repos.tenants.list()).length;
    failWhen(repos.users, 'insert');
    const response = await sales.post(DEMOS, { templateId: 'boutique-studio', prospect: 'Broken' });
    expect(response.body).toEqual({ success: false, error: 'The demo could not be created' });
    expect((await repos.tenants.list()).length).toBe(before);
    expect(await newest()).toMatchObject({ action: 'demo.created', outcome: 'failed' });
  });
});

describe('managing demos', () => {
  it('lists demos only, the newest first, for sales and admins', async () => {
    const first = await create(sales, 'boutique-studio', 'Older prospect');
    const second = await create(sales, 'boutique-studio', 'Newer prospect');
    const listed: PlatformTenant[] = (await sales.get(DEMOS)).body.data;
    expect(listed.every((tenant) => tenant.isDemo)).toBe(true);
    expect(listed.map((tenant) => tenant.id).indexOf(second.tenant.id)).toBeLessThan(listed.map((tenant) => tenant.id).indexOf(first.tenant.id));
    expect((await platform.get(DEMOS)).body.data.length).toBe(listed.length);
  });

  it('extends a demo to 14 days from now', async () => {
    const { tenant } = await create();
    await repos.tenants.update(tenant.id, { demo: { ...tenant.demo!, expiresAt: new Date(Date.now() + DAY).toISOString() } });
    const response = await sales.post(`${DEMOS}/${tenant.id}/extend`);
    expect(response.status, response.text).toBe(200);
    expect(Date.parse(response.body.data.tenant.demo.expiresAt) - Date.now()).toBeGreaterThan(14 * DAY - 60_000);
    expect(await newest()).toMatchObject({ action: 'demo.extended', outcome: 'success', tenantId: tenant.id });
  });

  it('resets a demo to its template, keeping its sign-ins and no other tenant\'s data', async () => {
    const access = await create();
    const other = await create(sales, 'boutique-studio', 'Untouched');
    const ctx = systemContext('test', access.tenant.id);
    const otherCtx = systemContext('test', other.tenant.id);
    const { client } = await signInto(access, 'admin');
    const [member] = await repos.members.list(ctx);
    expect((await client.delete(`/api/members/${member.id}`)).status).toBe(200);
    expect((await client.put('/api/branding', { name: 'Changed', tagline: 'x', primaryColor: '#123456', theme: 'light', fontFamily: 'system', countryCode: 'DE' })).status).toBe(200);
    const otherMembers = await repos.members.count(otherCtx);
    await repos.members.deleteAll(otherCtx);

    const reset = await sales.post(`${DEMOS}/${access.tenant.id}/reset`);
    expect(reset.status, reset.text).toBe(200);
    expect(await repos.members.count(ctx)).toBe(7);
    expect((await anonymous().get(`/api/public/t/${access.tenant.slug}/branding`)).body.data.name).not.toBe('Changed');
    // Facility records come back too (#58).
    expect((await repos.facilityAssets.list(ctx)).length).toBe(3);
    expect((await repos.maintenanceTickets.list(ctx)).length).toBe(2);
    // Everyone is signed out, and the same passwords work.
    expect((await client.get('/api/auth/me')).status).toBe(401);
    expect((await signInto(access, 'admin')).response.status).toBe(200);
    expect(await repos.members.count(otherCtx)).toBe(0);
    expect(otherMembers).toBe(7);
    expect(await newest()).toMatchObject({ action: 'demo.reset', outcome: 'success', tenantId: access.tenant.id });
  });

  it('gives a demo new sign-ins, ending the old ones, and recreates an account that was removed', async () => {
    const access = await create();
    const ctx = systemContext('test', access.tenant.id);
    const { client } = await signInto(access, 'staff');
    await repos.sessions.deleteForUser(ctx, 'USR-DEMO-MEMBER');
    await repos.users.delete(ctx, 'USR-DEMO-MEMBER');
    const response = await sales.post(`${DEMOS}/${access.tenant.id}/credentials`);
    expect(response.status, response.text).toBe(200);
    const fresh: DemoAccess = response.body.data;
    expect(fresh.url).toBe(access.url);
    expect((await client.get('/api/auth/me')).status).toBe(401);
    expect((await signInto(access, 'staff')).response.status).toBe(401);
    for (const role of ['admin', 'staff', 'member']) expect((await signInto(fresh, role)).response.status, role).toBe(200);
    expect(await newest()).toMatchObject({ action: 'demo.credentials-regenerated', outcome: 'success' });
  });

  it('deletes a demo with all its records', async () => {
    const { tenant } = await create();
    const response = await sales.delete(`${DEMOS}/${tenant.id}`);
    expect(response.status, response.text).toBe(200);
    expect(await repos.tenants.findById(tenant.id)).toBeNull();
    expect(await repos.members.count(systemContext('test', tenant.id))).toBe(0);
    expect((await anonymous().get(`/api/public/t/${tenant.slug}/branding`)).status).toBe(404);
    expect(await newest()).toMatchObject({ action: 'demo.deleted', outcome: 'success', tenantId: tenant.id });
  });

  it('shows a removed creator as unknown', async () => {
    const { tenant } = await create();
    await repos.tenants.update(tenant.id, { demo: { ...tenant.demo!, createdBy: 'PLU-GONE' } });
    const listed: PlatformTenant[] = (await sales.get(DEMOS)).body.data;
    expect(listed.find((demo) => demo.id === tenant.id)!.demo).toMatchObject({ createdBy: 'PLU-GONE', createdByEmail: null });
  });
});

describe('real tenants', () => {
  it('cannot be extended, reset, re-credentialed, or deleted as demos, and each attempt is audited as denied (#35)', async () => {
    const real = `${DEMOS}/${server.ctx.tenantId}`;
    const attempts: Array<[string, string, string]> = [
      ['POST', `${real}/extend`, 'demo.extended'], ['POST', `${real}/reset`, 'demo.reset'],
      ['POST', `${real}/credentials`, 'demo.credentials-regenerated'], ['DELETE', real, 'demo.deleted']
    ];
    for (const as of [sales, platform]) {
      for (const [method, path, action] of attempts) {
        const response = await as.request(method, path);
        expect(response.status, path).toBe(403);
        expect(response.body.error).toBe('Only demo tenants can be changed here');
        expect(await newest()).toMatchObject({ action, outcome: 'denied', tenantId: server.ctx.tenantId });
      }
    }
    expect(await repos.members.count(server.ctx)).toBeGreaterThan(0);
    for (const path of [`${DEMOS}/00000000-0000-4000-8000-0000000000ff/reset`, `${DEMOS}/not-an-id/reset`]) {
      expect((await sales.post(path)).status).toBe(404);
    }
    // Platform sales cannot open a real tenant either.
    expect((await sales.get(`/api/platform/tenants/${server.ctx.tenantId}`)).status).toBe(403);
    expect(await newest()).toMatchObject({ action: 'tenant.viewed', outcome: 'denied' });
  });

  it('are the only tenants whose plan can change: a demo stays a demo (#34)', async () => {
    const { tenant } = await create();
    const plan = await platform.put(`/api/platform/tenants/${tenant.id}/plan`, { planCode: 'STARTER' });
    expect(plan.status).toBe(409);
    expect(plan.body.error).toBe('A demo keeps its plan and limits; onboard a new studio for the customer instead');
    expect((await platform.put(`/api/platform/tenants/${tenant.id}/limits`, { maxSeats: 5, maxLocations: null, maxActiveMembers: null })).status).toBe(409);
  });

  it('refuse tenant sessions on every demo route', async () => {
    const admin = await signInAdmin(server);
    expect((await admin.get(DEMOS)).status).toBe(401);
    expect((await admin.post(DEMOS, { templateId: 'boutique-studio', prospect: 'Acme' })).status).toBe(401);
  });
});

describe('expiry and the purge job (#33)', () => {
  it('refuses an expired demo\'s sign-in and pages, ends its sessions, and purges it seven days later', async () => {
    const access = await create();
    const { client } = await signInto(access, 'member');
    const expired = new Date(Date.now() - 1000).toISOString();
    await repos.tenants.update(access.tenant.id, { demo: { ...access.tenant.demo!, expiresAt: expired } });
    for (const role of ['admin', 'member']) {
      const { response } = await signInto(access, role);
      expect(response.status, role).toBe(410);
      expect(response.body.error).toBe('This demo has expired');
    }
    expect((await anonymous().get(`/api/public/t/${access.tenant.slug}/studio`)).status).toBe(410);
    const me = await client.get('/api/auth/me');
    expect(me.status).toBe(401);
    expect(me.body.error).toBe('This demo has expired');

    // Not yet: the grace is seven days from expiry.
    expect(await purgeExpiredDemos(repos, unitOfWork(), new Date(Date.now() + 6 * DAY))).toBe(0);
    expect(await repos.tenants.findById(access.tenant.id)).not.toBeNull();
    await runScheduledJobs(new Date(Date.now() + 8 * DAY));
    expect(await repos.tenants.findById(access.tenant.id)).toBeNull();
    expect(await newest()).toMatchObject({ action: 'demo.purged', outcome: 'success', actorPlatformUserId: null, tenantId: access.tenant.id });
  });

  it('never selects a tenant that is not a demo, and logs a demo it cannot remove without stopping', async () => {
    const realId = '00000000-0000-4000-8000-0000000000e7';
    await repos.tenants.insert(tenantRecord(realId, 'old-real-tenant', { createdAt: '2020-01-01T00:00:00.000Z' }));
    const unmadeId = '00000000-0000-4000-8000-0000000000e8';
    await repos.tenants.insert(tenantRecord(unmadeId, 'old-demo-without-metadata', { isDemo: true, createdAt: '2020-01-01T00:00:00.000Z' }));
    const stuck = await create();
    const gone = await create();
    for (const { tenant } of [stuck, gone]) {
      await repos.tenants.update(tenant.id, { demo: { ...tenant.demo!, expiresAt: '2020-01-01T00:00:00.000Z' } });
    }
    failWhen(repos.tenantData, 'deleteAll', (ctx: { tenantId: string }) => ctx.tenantId === stuck.tenant.id);
    expect(await purgeExpiredDemos(repos, unitOfWork())).toBeGreaterThanOrEqual(1);
    expect(await repos.tenants.findById(realId)).not.toBeNull();
    expect(await repos.tenants.findById(unmadeId)).not.toBeNull();
    expect(await repos.tenants.findById(gone.tenant.id)).toBeNull();
    expect(await repos.tenants.findById(stuck.tenant.id)).not.toBeNull();
    expect(log.error).toHaveBeenCalledWith('An expired demo could not be removed', expect.any(Error), { tenant_id: stuck.tenant.id });
    vi.restoreAllMocks();
    silenceConsole();
    expect(await purgeExpiredDemos(repos, unitOfWork())).toBeGreaterThanOrEqual(1);
    expect(await repos.tenants.findById(stuck.tenant.id)).toBeNull();
  });

  it('keeps each scheduled job apart: one that fails is logged and the other still runs', async () => {
    failWhen(repos.tenants, 'list');
    await runScheduledJobs();
    expect(log.error).toHaveBeenCalledWith('Failed to process scheduled membership lifecycle changes', expect.any(Error));
    expect(log.error).toHaveBeenCalledWith('Failed to purge expired demos', expect.any(Error));
  });
});

describe('ten demos at once (#35)', () => {
  it('are created concurrently and stay isolated from each other', async () => {
    const started = Date.now();
    const demos: DemoAccess[] = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      platform.post(DEMOS, { templateId: index % 2 ? 'multi-location-chain' : 'boutique-studio', prospect: `Prospect ${index}` }).then((response) => {
        expect(response.status, response.text).toBe(201);
        return response.body.data as DemoAccess;
      })));
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(new Set(demos.map((demo) => demo.tenant.slug)).size).toBe(10);

    const admins = await Promise.all(demos.map(async (demo) => (await signInto(demo, 'admin')).client));
    // Each admin changes their own demo's first member; no other demo sees it.
    const [first, second] = demos;
    const firstCtx = systemContext('test', first.tenant.id);
    const [shared] = await repos.members.list(firstCtx);
    expect((await admins[0].put(`/api/members/${shared.id}`, { phone: '555-0101' })).status).toBe(200);
    for (const [index, demo] of demos.entries()) {
      const member = await repos.members.findById(systemContext('test', demo.tenant.id), shared.id);
      expect(member!.phone === '555-0101', demo.tenant.slug).toBe(index === 0);
      const list = (await admins[index].get('/api/members')).body.data as Array<{ id: string; phone: string }>;
      expect(list.filter((record) => record.phone === '555-0101').length).toBe(index === 0 ? 1 : 0);
    }
    // A demo's session does not work at another demo's address, and its admin cannot reach another demo's records.
    const crossed = await admins[1].post(`/api/public/t/${first.tenant.slug}/enrollments`, {});
    expect(crossed.status).toBe(403);
    expect((await signInto({ ...second, tenant: first.tenant }, 'admin')).response.status).toBe(401);
  });
});
