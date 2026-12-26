// Onboarding a studio from the platform console (#25), single-use invitations (#25, #26), and the first-run
// checklist (#26).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { INVITE_LIFETIME_MS } from '../../src/application/invites.js';
import type { Repositories, TenantInviteRecord } from '../../src/application/persistence.js';
import { systemContext } from '../../src/application/tenancy.js';
import { tokenHash } from '../../src/http/session-cookie.js';
import type { CreatedTenant, PlatformAuditEvent, PlatformTenant } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { createStaff, signInAdmin, STAFF_PASSWORD, uniqueEmail } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';

const TENANTS = '/api/platform/tenants';
const OWNER_PASSWORD = 'new-studio-owner-password-1';

let server: InProcessServer;
let repos: Repositories;
let platformAdmin: ApiClient;
let defaultAdmin: ApiClient;
let defaultSlug: string;
let slugs = 0;

const anonymous = () => new ApiClient(server.baseUrl);
const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];
const tokenOf = (url: string) => url.split('/').pop()!;

function studio(overrides: Record<string, unknown> = {}) {
  slugs += 1;
  return {
    name: 'Lotus Yoga Pune',
    slug: `lotus-${slugs}`,
    planCode: 'GROWTH',
    location: { name: 'Koregaon Park', address: '7 North Main Road', timezone: 'Asia/Kolkata', countryCode: 'IN' },
    ownerEmail: uniqueEmail('Owner'),
    ...overrides
  };
}

async function onboard(overrides: Record<string, unknown> = {}): Promise<CreatedTenant> {
  const response = await platformAdmin.post(TENANTS, studio(overrides));
  expect(response.status, response.text).toBe(201);
  return response.body.data;
}

/** Accepts the invitation and returns the signed-in client. */
async function accept(created: { tenant: { slug: string }; invite: { url: string } }, password = OWNER_PASSWORD): Promise<ApiClient> {
  const client = anonymous();
  const response = await client.post(`/api/public/t/${created.tenant.slug}/invites/${tokenOf(created.invite.url)}/accept`, { password });
  expect(response.status, response.text).toBe(201);
  return client;
}

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  platformAdmin = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  defaultAdmin = await signInAdmin(server);
  defaultSlug = (await repos.tenants.findById(server.ctx.tenantId))!.slug;
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('onboarding a studio', () => {
  it('creates the tenant, its first location, branding for its country, and an invitation for its first admin', async () => {
    const body = studio({ slug: '  Lotus-Main ', ownerEmail: 'Owner@Lotus.test' });
    const response = await platformAdmin.post(TENANTS, body);
    expect(response.status, response.text).toBe(201);
    const { tenant, invite } = response.body.data as CreatedTenant;
    expect(tenant).toMatchObject({
      slug: 'lotus-main', name: 'Lotus Yoga Pune', status: 'active', isDemo: false, planCode: 'GROWTH',
      overrides: { maxSeats: null, maxLocations: null, maxActiveMembers: null }, usage: { seats: 1, locations: 1, members: 0 }
    });
    expect(invite).toMatchObject({ email: 'owner@lotus.test', role: 'admin', url: expect.stringMatching(/^\/t\/lotus-main\/invite\/[\w-]{43}$/) });
    expect(Date.parse(invite.expiresAt) - Date.now()).toBeGreaterThan(INVITE_LIFETIME_MS - 60_000);

    const ctx = systemContext('test', tenant.id);
    expect(await repos.locations.list(ctx)).toEqual([expect.objectContaining({ name: 'Koregaon Park', address: '7 North Main Road', timezone: 'Asia/Kolkata' })]);
    // Only the token's hash is stored.
    expect((await repos.invites.listOpen(ctx, new Date().toISOString()))[0].tokenHash).toBe(tokenHash(tokenOf(invite.url)));
    const branding = (await anonymous().get('/api/public/t/lotus-main/branding')).body.data;
    expect(branding).toMatchObject({ name: 'Lotus Yoga Pune', countryCode: 'IN', currency: 'INR', locale: 'en-IN' });
    expect((await anonymous().get('/api/public/t/lotus-main/studio')).body.data).toMatchObject({ name: 'Lotus Yoga Pune', classes: [], address: '7 North Main Road' });
    expect((await platformAdmin.get(TENANTS)).body.data.map((listed: PlatformTenant) => listed.slug)).toContain('lotus-main');

    // The audit entry names the tenant and plan, never the owner's email.
    const entry = await newest();
    expect(entry).toMatchObject({ action: 'tenant.created', outcome: 'success', tenantId: tenant.id, details: { planCode: 'GROWTH' } });
    expect(JSON.stringify(entry)).not.toContain('lotus.test');
  });

  it('keeps the limits it is given', async () => {
    const { tenant } = await onboard({ planCode: 'STARTER', overrides: { maxSeats: 5, maxLocations: null, maxActiveMembers: 50 } });
    expect(tenant).toMatchObject({ planCode: 'STARTER', overrides: { maxSeats: 5, maxActiveMembers: 50 }, limits: { maxSeats: 5, maxActiveMembers: 50 } });
  });

  it('refuses a taken or reserved address and anything it cannot store, and creates nothing', async () => {
    const before = (await repos.tenants.list()).length;
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ slug: defaultSlug }, 409, 'Another studio already uses that address'],
      [{ slug: 'platform' }, 400, 'That address is reserved; choose another'],
      [{ slug: 'ab' }, 400, 'Use 3 to 50 lower-case letters'],
      [{ slug: '-lotus' }, 400, 'Use 3 to 50 lower-case letters'],
      [{ slug: 'lotus yoga' }, 400, 'Use 3 to 50 lower-case letters'],
      [{ name: 'L' }, 400, 'Enter a studio name between 2 and 60 characters'],
      [{ planCode: 'GOLD' }, 400, ''],
      [{ ownerEmail: 'not-an-email' }, 400, 'email'],
      [{ location: { name: 'Main', timezone: 'Mars/Olympus', countryCode: 'IN' } }, 400, 'time zone'],
      [{ location: { name: 'Main', timezone: 'Asia/Kolkata', countryCode: 'XX' } }, 400, 'Choose the studio’s country from the list'],
      [{ location: undefined }, 400, '']
    ];
    for (const [overrides, status, message] of cases) {
      const response = await platformAdmin.post(TENANTS, studio(overrides));
      expect(response.status, `${JSON.stringify(overrides)}: ${response.text}`).toBe(status);
      expect(response.body.error).toContain(message);
    }
    expect((await repos.tenants.list()).length).toBe(before);
    expect(await newest()).toMatchObject({ action: 'tenant.created', outcome: 'failed', tenantId: null });
  });

  it('is for platform administrators only', async () => {
    await repos.platformUsers.insert({
      id: 'PLU-ONBOARD-SALES', email: 'onboard-sales@vendor.test', passwordHash: (await repos.platformUsers.list())[0].passwordHash,
      role: 'platform-sales', active: true, mustChangePassword: false, createdAt: new Date().toISOString()
    });
    const sales = await signInPlatform(server.baseUrl, { email: 'onboard-sales@vendor.test', password: PLATFORM_ADMIN.password });
    const refused = await sales.post(TENANTS, studio());
    expect(refused.status).toBe(403);
    expect(await newest()).toMatchObject({ action: 'tenant.created', outcome: 'denied', actorPlatformUserId: 'PLU-ONBOARD-SALES' });
    expect((await defaultAdmin.post(TENANTS, studio())).status).toBe(401);
  });

  it('stores nothing when a step fails', async () => {
    const body = studio();
    failWhen(repos.invites, 'insert');
    const response = await platformAdmin.post(TENANTS, body);
    expect(response.body).toEqual({ success: false, error: 'The studio could not be created' });
    expect(response.status).toBe(500);
    expect(await repos.tenants.findBySlug(body.slug)).toBeNull();
    expect(await newest()).toMatchObject({ action: 'tenant.created', outcome: 'failed' });
  });
});

describe('an invitation link', () => {
  it('shows who it is for, then creates that account with the chosen password and signs it in, once', async () => {
    const created = await onboard({ ownerEmail: 'first.admin@lotus.test' });
    const link = `/api/public/t/${created.tenant.slug}/invites/${tokenOf(created.invite.url)}`;
    expect((await anonymous().get(link)).body.data).toEqual({ email: 'first.admin@lotus.test', role: 'admin', studioName: 'Lotus Yoga Pune' });

    const short = await anonymous().post(`${link}/accept`, { password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.error).toBe('Choose a password of 12 to 128 characters');

    const owner = anonymous();
    const accepted = await owner.post(`${link}/accept`, { password: OWNER_PASSWORD });
    expect(accepted.status, accepted.text).toBe(201);
    expect(accepted.body.data).toMatchObject({ tenantSlug: created.tenant.slug, user: { email: 'first.admin@lotus.test', role: 'admin', memberId: null } });
    expect((await owner.get('/api/auth/me')).body.data.user).toMatchObject({ email: 'first.admin@lotus.test', role: 'admin' });
    // The account replaces the invitation in the seat count.
    expect((await owner.get('/api/plan')).body.data.usage.seats).toBe(1);

    for (const response of [await anonymous().get(link), await anonymous().post(`${link}/accept`, { password: OWNER_PASSWORD })]) {
      expect(response.status).toBe(404);
      expect(response.body.error).toBe('This invitation link is not valid or has expired');
    }
    // The password chosen works at the studio's own sign-in.
    const again = await anonymous().post(`/api/public/t/${created.tenant.slug}/auth/login`, { email: 'first.admin@lotus.test', password: OWNER_PASSWORD });
    expect(again.status).toBe(200);
  });

  it('works for one of two requests that race to use it', async () => {
    const created = await onboard();
    const link = `/api/public/t/${created.tenant.slug}/invites/${tokenOf(created.invite.url)}/accept`;
    const answers = await Promise.all([1, 2, 3].map(() => anonymous().post(link, { password: OWNER_PASSWORD })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 404, 404]);
    expect(await repos.users.count(systemContext('test', created.tenant.id))).toBe(1);
  });

  it('answers the same for a link that is malformed, unknown, expired, or for an email that has an account', async () => {
    const created = await onboard();
    const ctx = systemContext('test', created.tenant.id);
    const base = `/api/public/t/${created.tenant.slug}/invites`;
    const expired: TenantInviteRecord = {
      id: 'INV-EXPIRED', tokenHash: tokenHash('e'.repeat(43)), email: 'late@lotus.test', role: 'staff',
      expiresAt: new Date(Date.now() - 1000).toISOString(), usedAt: null, createdAt: new Date().toISOString(), createdBy: 'PLU-1'
    };
    await repos.invites.insert(ctx, expired);
    for (const token of ['not-a-token', 'u'.repeat(43), 'e'.repeat(43)]) {
      expect((await anonymous().get(`${base}/${token}`)).status, token).toBe(404);
      expect((await anonymous().post(`${base}/${token}/accept`, { password: OWNER_PASSWORD })).status, token).toBe(404);
    }
    expect((await anonymous().get(`/api/public/t/no-such-studio/invites/${tokenOf(created.invite.url)}`)).status).toBe(404);

    // An account made meanwhile for the same address: the invitation stays unused.
    const owner = await accept(created);
    const second = await owner.post('/api/auth/invites', { email: 'second@lotus.test', role: 'staff' });
    await repos.users.insert(ctx, {
      id: 'USR-MEANWHILE', email: 'second@lotus.test', passwordHash: 'x', role: 'staff', memberId: null, studioId: 'apex-main',
      createdAt: new Date().toISOString(), active: true
    });
    const taken = await anonymous().post(`${base}/${tokenOf(second.body.data.url)}/accept`, { password: OWNER_PASSWORD });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe('An account already exists for this email address');
    expect((await owner.get('/api/auth/invites')).body.data.map((invite: { email: string }) => invite.email)).toEqual(['second@lotus.test']);
  });

  it('answers 404 when the link is used up between reading and using it, and 500 when it cannot be read', async () => {
    const created = await onboard();
    const link = `/api/public/t/${created.tenant.slug}/invites/${tokenOf(created.invite.url)}`;
    vi.spyOn(repos.invites, 'claim').mockResolvedValueOnce(false);
    expect((await anonymous().post(`${link}/accept`, { password: OWNER_PASSWORD })).status).toBe(404);
    failWhen(repos.invites, 'findByTokenHash');
    expect((await anonymous().get(link)).body).toEqual({ success: false, error: 'The invitation could not be loaded' });
    expect((await anonymous().post(`${link}/accept`, { password: OWNER_PASSWORD })).body).toEqual({ success: false, error: 'The invitation could not be accepted' });
  });
});

describe('inviting staff', () => {
  it('lists open invitations, holds a seat for each, and frees it when one is withdrawn', async () => {
    const owner = await accept(await onboard({ planCode: 'STARTER', overrides: { maxSeats: 2, maxLocations: null, maxActiveMembers: null } }));
    const invited = await owner.post('/api/auth/invites', { email: 'Coach@Lotus.test', role: 'franchise-owner' });
    expect(invited.status, invited.text).toBe(201);
    expect(invited.body.data).toMatchObject({ email: 'coach@lotus.test', role: 'franchise-owner', url: expect.stringMatching(/^\/t\/lotus-\d+\/invite\//) });
    expect((await owner.get('/api/auth/invites')).body.data).toEqual([
      { id: invited.body.data.id, email: 'coach@lotus.test', role: 'franchise-owner', expiresAt: invited.body.data.expiresAt, createdAt: expect.any(String) }
    ]);
    expect((await owner.get('/api/plan')).body.data.usage.seats).toBe(2);

    const full = await owner.post('/api/auth/invites', { email: 'third@lotus.test', role: 'staff' });
    expect(full.status).toBe(403);
    expect(full.body.error).toBe('Seat limit reached (2 of 2). Contact your provider to add seats.');
    expect((await owner.post('/api/auth/invites', { email: 'coach@lotus.test', role: 'staff' })).body.error).toBe('This email address already has an open invitation');

    expect((await owner.delete(`/api/auth/invites/${invited.body.data.id}`)).status).toBe(200);
    expect((await owner.get('/api/auth/invites')).body.data).toEqual([]);
    expect((await owner.post('/api/auth/invites', { email: 'third@lotus.test', role: 'staff' })).status).toBe(201);
  });

  it('gives an invited staff account its role', async () => {
    const created = await onboard();
    const owner = await accept(created);
    const invited = (await owner.post('/api/auth/invites', { email: 'desk@lotus.test', role: 'staff' })).body.data;
    const desk = await accept({ tenant: created.tenant, invite: invited }, STAFF_PASSWORD);
    expect((await desk.get('/api/auth/me')).body.data.user).toMatchObject({ email: 'desk@lotus.test', role: 'staff' });
    expect((await desk.get('/api/auth/invites')).status).toBe(403);
    expect((await owner.get('/api/auth/users')).body.data.map((user: { email: string }) => user.email)).toContain('desk@lotus.test');
  });

  it('refuses an address with an account, a role it cannot give, and anyone but an admin', async () => {
    const staff = await createStaff(server, defaultAdmin);
    const taken = await defaultAdmin.post('/api/auth/invites', { email: staff.email, role: 'staff' });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe('An account already exists for this email address');
    const member = await defaultAdmin.post('/api/auth/invites', { email: uniqueEmail('member'), role: 'member' });
    expect(member.body.error).toBe('Invite someone as admin, staff, or franchise-owner');
    for (const [method, route] of [['GET', '/api/auth/invites'], ['POST', '/api/auth/invites'], ['DELETE', '/api/auth/invites/INV-1']]) {
      const body = method === 'POST' ? { email: uniqueEmail('x'), role: 'staff' } : undefined;
      expect((await staff.client.request(method, route, body)).status, route).toBe(403);
    }
    expect((await defaultAdmin.delete('/api/auth/invites/bad id')).status).toBe(400);
  });

  it('answers 500 when invitations cannot be read or changed', async () => {
    failWhen(repos.invites, 'listOpen');
    expect((await defaultAdmin.get('/api/auth/invites')).body).toEqual({ success: false, error: 'Invitations could not be loaded' });
    expect((await defaultAdmin.post('/api/auth/invites', { email: uniqueEmail('x'), role: 'staff' })).body).toEqual({ success: false, error: 'The invitation could not be created' });
    failWhen(repos.invites, 'delete');
    expect((await defaultAdmin.delete('/api/auth/invites/INV-1')).body).toEqual({ success: false, error: 'The invitation could not be withdrawn' });
  });
});

describe('the first-run checklist', () => {
  it('starts empty, keeps what the admin marks, and is for admins only', async () => {
    const owner = await accept(await onboard());
    expect((await owner.get('/api/setup')).body.data).toEqual({ done: [], dismissed: false });
    const saved = await owner.put('/api/setup', { done: ['branding', 'staff', 'branding'], dismissed: false });
    expect(saved.body.data).toEqual({ done: ['branding', 'staff'], dismissed: false });
    expect((await owner.get('/api/setup')).body.data).toEqual({ done: ['branding', 'staff'], dismissed: false });
    for (const [body, message] of [
      [{ done: ['payroll'], dismissed: false }, 'Unknown setup step'],
      [{ done: [], dismissed: 'yes' }, 'Dismissed must be true or false'],
      [{ dismissed: false }, 'List the steps that are done']
    ] as const) {
      const refused = await owner.put('/api/setup', body);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe(message);
    }
    const staff = await createStaff(server, defaultAdmin);
    expect((await staff.client.get('/api/setup')).status).toBe(403);
    expect((await staff.client.put('/api/setup', { done: [], dismissed: true })).status).toBe(403);
  });

  it('answers 500 when the checklist cannot be read or saved', async () => {
    failWhen(repos.settings, 'getSetupProgress');
    expect((await defaultAdmin.get('/api/setup')).body).toEqual({ success: false, error: 'The setup checklist could not be loaded' });
    failWhen(repos.settings, 'saveSetupProgress');
    expect((await defaultAdmin.put('/api/setup', { done: [], dismissed: true })).body).toEqual({ success: false, error: 'The setup checklist could not be saved' });
  });
});
