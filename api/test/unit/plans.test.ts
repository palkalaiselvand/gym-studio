// Plans, a tenant's plan and limits, and tenants in the platform console (#22): metadata and counts only, demo
// tenants only for platform sales.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { hashPassword } from '../../src/auth.js';
import type { Plan, PlatformAuditEvent, PlatformTenant } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { activeMember, createStaff, setPlan, setStarterFeatures, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';
import { tenantRecord } from '../helpers/tenants.js';

const PLANS = '/api/platform/plans';
const TENANTS = '/api/platform/tenants';
const DEMO = '00000000-0000-4000-8000-0000000000d1';
const MISSING = '00000000-0000-4000-8000-0000000000ff';
const NO_LIMITS = { maxSeats: null, maxLocations: null, maxActiveMembers: null };
const STARTER: Plan = {
  code: 'STARTER', maxLocations: 1, includedSeats: 3, maxActiveMembers: 500, features: ['member-directory', 'class-booking', 'brand-customization']
};

let server: InProcessServer;
let repos: Repositories;
let platformAdmin: ApiClient;
let sales: ApiClient;
let tenantAdmin: ApiClient;
let staff: ApiClient;
let member: EnrolledMember;
let defaultTenant: string;

const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  defaultTenant = `${TENANTS}/${server.ctx.tenantId}`;
  platformAdmin = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  const credentials = { email: 'sales@vendor.test', password: 'platform-sales-password-1' };
  await repos.platformUsers.insert({
    id: 'PLU-SALES', email: credentials.email, passwordHash: await hashPassword(credentials.password), role: 'platform-sales',
    active: true, mustChangePassword: false, createdAt: new Date().toISOString()
  });
  sales = await signInPlatform(server.baseUrl, credentials);
  tenantAdmin = await signInAdmin(server);
  staff = (await createStaff(server, tenantAdmin)).client;
  member = await activeMember(server, tenantAdmin);
  await repos.tenants.insert(tenantRecord(DEMO, 'demo-one', { name: 'A demo', isDemo: true, planCode: 'GROWTH' }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('plan definitions', () => {
  it('are listed from the smallest to the largest', async () => {
    const response = await platformAdmin.get(PLANS);
    expect(response.status, response.text).toBe(200);
    expect(response.body.data.map((plan: Plan) => plan.code)).toEqual(['STARTER', 'GROWTH', 'ENTERPRISE']);
    expect(response.body.data[0]).toEqual(STARTER);
  });

  it('can be edited, which changes what every tenant on the plan may do at once, and is recorded', async () => {
    const edited: Plan = { code: 'STARTER', maxLocations: 2, includedSeats: 4, maxActiveMembers: 600, features: ['member-directory', 'network-roaming'] };
    const { code: _code, ...body } = edited;
    const saved = await platformAdmin.put(`${PLANS}/STARTER`, body);
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data).toEqual(edited);
    expect(await newest()).toMatchObject({
      action: 'plan.updated', outcome: 'success', tenantId: null,
      details: { planCode: 'STARTER', maxLocations: 2, includedSeats: 4, maxActiveMembers: 600, features: 'member-directory, network-roaming' }
    });
    expect((await tenantAdmin.get('/api/plan')).body.data).toMatchObject({
      planCode: 'STARTER', features: edited.features, limits: { maxSeats: 4, maxLocations: 2, maxActiveMembers: 600 }
    });
    expect((await member.client.post('/api/classes/CLS-3/book')).body.error).toBe("This feature is not included in your studio's STARTER plan.");
    expect((await tenantAdmin.put('/api/studio', { partnerGyms: [] })).status).toBe(200);
    await setStarterFeatures(server);
  });

  it.each([
    ['a limit of 0', { includedSeats: 0 }], ['a limit that is not whole', { maxLocations: 1.5 }], ['a limit as text', { maxActiveMembers: '500' }],
    ['a limit over a million', { maxActiveMembers: 1_000_001 }], ['an unknown feature', { features: ['time-travel'] }],
    ['a feature named twice', { features: ['class-booking', 'class-booking'] }], ['no features list', { features: undefined }]
  ])('refuse %s', async (_label, change) => {
    const response = await platformAdmin.put(`${PLANS}/STARTER`, { ...STARTER, ...change });
    expect(response.status).toBe(400);
    expect(await repos.plans.findByCode('STARTER')).toEqual(STARTER);
  });

  it('cannot be added', async () => {
    expect((await platformAdmin.put(`${PLANS}/PLATINUM`, STARTER)).status).toBe(404);
  });

  it('answer 500, and stay as they were, when the database fails', async () => {
    failWhen(repos.platformAudit, 'insert', (event: PlatformAuditEvent) => event.outcome === 'success');
    expect((await platformAdmin.put(`${PLANS}/STARTER`, { ...STARTER, includedSeats: 9 })).status).toBe(500);
    expect(await repos.plans.findByCode('STARTER')).toEqual(STARTER);
    failWhen(repos.plans, 'list');
    expect((await platformAdmin.get(PLANS)).body).toEqual({ success: false, error: 'Plans could not be loaded' });
  });
});

describe('tenants in the platform console', () => {
  it('are listed by name with their plan, limits, and usage counts', async () => {
    const response = await platformAdmin.get(TENANTS);
    expect(response.status, response.text).toBe(200);
    expect(response.body.data.map((tenant: PlatformTenant) => tenant.slug)).toEqual(['demo-one', 'studio']);
    expect(response.body.data[1]).toEqual({
      id: server.ctx.tenantId, slug: 'studio', name: 'Default studio', status: 'active', isDemo: false, createdAt: expect.any(String),
      planCode: 'STARTER', overrides: NO_LIMITS, limits: { maxSeats: 3, maxLocations: 1, maxActiveMembers: 500 },
      // The admin and the staff account take seats; the member's account does not.
      usage: { seats: 2, locations: 1, members: await repos.members.count(server.ctx) },
      statusChangedAt: null, deletableAfter: null, demo: null
    });
    expect(response.body.data[0].usage).toEqual({ seats: 0, locations: 0, members: 0 });
  });

  it('never carry a member\'s or an account\'s details', async () => {
    const [profile] = await repos.members.list(server.ctx);
    for (const path of [TENANTS, defaultTenant]) {
      const { text } = await platformAdmin.get(path);
      for (const detail of [profile.email, profile.name, profile.id, member.email, member.memberId, 'admin@suite.test', 'USR-']) {
        expect(text, `${path} ${detail}`).not.toContain(detail);
      }
    }
  });

  it('are opened one at a time, with 404 for one that does not exist', async () => {
    expect((await platformAdmin.get(defaultTenant)).body.data).toMatchObject({ slug: 'studio', planCode: 'STARTER' });
    for (const [id, tenantId] of [[MISSING, MISSING], ['not-an-id', null]]) {
      expect((await platformAdmin.get(`${TENANTS}/${id}`)).status).toBe(404);
      const change = await platformAdmin.put(`${TENANTS}/${id}/plan`, { planCode: 'GROWTH' });
      expect(change.status).toBe(404);
      expect(change.body.error).toBe('Tenant not found');
      expect(await newest()).toMatchObject({ action: 'tenant.plan-changed', outcome: 'failed', tenantId });
    }
  });

  it('answer 500 when the database fails', async () => {
    failWhen(repos.usage, 'get');
    expect((await platformAdmin.get(TENANTS)).body.error).toBe('Tenants could not be loaded');
    expect((await platformAdmin.get(defaultTenant)).status).toBe(500);
  });
});

describe('a tenant\'s plan and limits', () => {
  it('are changed by a platform admin and recorded, and apply at once', async () => {
    const changed = await platformAdmin.put(`${defaultTenant}/plan`, { planCode: 'GROWTH' });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.body.data).toMatchObject({ planCode: 'GROWTH', limits: { maxSeats: 10, maxLocations: 3, maxActiveMembers: 5_000 } });
    expect(await newest()).toMatchObject({
      action: 'tenant.plan-changed', outcome: 'success', tenantId: server.ctx.tenantId, details: { planCode: 'GROWTH', previousPlanCode: 'STARTER' }
    });

    const limited = await platformAdmin.put(`${defaultTenant}/limits`, { ...NO_LIMITS, maxSeats: 12 });
    expect(limited.body.data).toMatchObject({ overrides: { ...NO_LIMITS, maxSeats: 12 }, limits: { maxSeats: 12, maxLocations: 3, maxActiveMembers: 5_000 } });
    expect(await newest()).toMatchObject({
      action: 'tenant.limits-changed', outcome: 'success', tenantId: server.ctx.tenantId,
      details: { ...NO_LIMITS, maxSeats: 12, previousMaxSeats: null, previousMaxLocations: null, previousMaxActiveMembers: null }
    });
    // The override outlives a change of plan.
    expect((await platformAdmin.put(`${defaultTenant}/plan`, { planCode: 'STARTER' })).body.data.limits).toEqual({ maxSeats: 12, maxLocations: 1, maxActiveMembers: 500 });
    await setPlan(server);
  });

  it('refuse an unknown plan, and limits that are missing or not whole numbers from 1', async () => {
    expect((await platformAdmin.put(`${defaultTenant}/plan`, { planCode: 'FREE' })).body.error).toBe('Choose the STARTER, GROWTH, or ENTERPRISE plan');
    for (const change of [{ maxSeats: 0 }, { maxLocations: 2.5 }, { maxActiveMembers: '9' }, { maxSeats: undefined }, { maxSeats: 1_000_001 }]) {
      expect((await platformAdmin.put(`${defaultTenant}/limits`, { ...NO_LIMITS, ...change })).status).toBe(400);
    }
    expect(await repos.tenants.findById(server.ctx.tenantId)).toMatchObject({ planCode: 'STARTER', overrides: NO_LIMITS });
  });

  it('are not changed when the change cannot be recorded', async () => {
    failWhen(repos.platformAudit, 'insert', (event: PlatformAuditEvent) => event.outcome === 'success');
    expect((await platformAdmin.put(`${defaultTenant}/plan`, { planCode: 'GROWTH' })).status).toBe(500);
    expect((await platformAdmin.put(`${defaultTenant}/limits`, { ...NO_LIMITS, maxSeats: 9 })).status).toBe(500);
    expect(await repos.tenants.findById(server.ctx.tenantId)).toMatchObject({ planCode: 'STARTER', overrides: NO_LIMITS });
  });

  it('wait for the tenant\'s own work in progress', async () => {
    let finish!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const order: string[] = [];
    const work = unitOfWork().run(server.ctx, async () => {
      started();
      await new Promise<void>((resolve) => { finish = resolve; });
      order.push('work');
    });
    await running;
    const runs = vi.spyOn(unitOfWork(), 'run');
    const change = platformAdmin.put(`${defaultTenant}/limits`, NO_LIMITS).then(() => order.push('change'));
    await vi.waitFor(() => expect(runs).toHaveBeenCalled());
    finish();
    await Promise.all([work, change]);
    expect(order).toEqual(['work', 'change']);
  });
});

describe('platform sales', () => {
  it('sees demo tenants only', async () => {
    expect((await sales.get(TENANTS)).body.data.map((tenant: PlatformTenant) => tenant.slug)).toEqual(['demo-one']);
    const demo = await sales.get(`${TENANTS}/${DEMO}`);
    expect(demo.status).toBe(200);
    expect(demo.body.data).toMatchObject({ slug: 'demo-one', isDemo: true, limits: { maxSeats: 10 } });
  });

  it('is refused any other tenant, whether it exists or not, and the attempt is recorded', async () => {
    for (const [id, tenantId] of [[server.ctx.tenantId, server.ctx.tenantId], [MISSING, MISSING], ['not-an-id', null]]) {
      const response = await sales.get(`${TENANTS}/${id}`);
      expect(response.status).toBe(403);
      expect(response.body.error).toBe('You can open demo tenants only');
      expect(await newest()).toMatchObject({ action: 'tenant.viewed', outcome: 'denied', actorPlatformUserId: 'PLU-SALES', tenantId });
    }
  });

  it('is refused plans and every change, demo tenants included, and each attempt is recorded', async () => {
    for (const [method, path, body, action] of [
      ['GET', PLANS, undefined, 'plan.listed'], ['PUT', `${PLANS}/STARTER`, STARTER, 'plan.updated'],
      ['PUT', `${TENANTS}/${DEMO}/plan`, { planCode: 'ENTERPRISE' }, 'tenant.plan-changed'],
      ['PUT', `${TENANTS}/${DEMO}/limits`, { ...NO_LIMITS, maxSeats: 99 }, 'tenant.limits-changed'],
      ['PUT', `${defaultTenant}/limits`, { ...NO_LIMITS, maxSeats: 99 }, 'tenant.limits-changed']
    ] as const) {
      expect((await sales.request(method, path, body)).status, path).toBe(403);
      expect(await newest()).toMatchObject({ action, outcome: 'denied', actorPlatformUserId: 'PLU-SALES' });
    }
    expect(await repos.tenants.findById(DEMO)).toMatchObject({ planCode: 'GROWTH', overrides: NO_LIMITS });
  });
});

describe('tenant sessions', () => {
  it('open no platform route', async () => {
    for (const client of [tenantAdmin, member.client]) {
      for (const [method, path, body] of [
        ['GET', PLANS], ['PUT', `${PLANS}/STARTER`, STARTER], ['GET', TENANTS], ['GET', defaultTenant],
        ['PUT', `${defaultTenant}/plan`, { planCode: 'ENTERPRISE' }], ['PUT', `${defaultTenant}/limits`, { ...NO_LIMITS, maxSeats: 99 }]
      ] as Array<[string, string, unknown?]>) {
        expect((await client.request(method, path, body)).status, path).toBe(401);
      }
    }
  });

  it('show an admin the studio\'s own plan and usage, and nobody else', async () => {
    const response = await tenantAdmin.get('/api/plan');
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual({
      planCode: 'STARTER', features: STARTER.features, limits: { maxSeats: 3, maxLocations: 1, maxActiveMembers: 500 },
      usage: { seats: 2, locations: 1, members: await repos.members.count(server.ctx) }
    });
    expect((await staff.get('/api/plan')).status).toBe(403);
    expect((await member.client.get('/api/plan')).status).toBe(403);
    expect((await new ApiClient(server.baseUrl).get('/api/plan')).status).toBe(401);
  });
});
