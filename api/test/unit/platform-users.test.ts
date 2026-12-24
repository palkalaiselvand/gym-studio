// Platform admins manage the vendor's accounts (#21).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { unitOfWork, type Repositories } from '../../src/application/persistence.js';
import type { PlatformAuditEvent, PlatformRole } from '../../src/types.js';
import { ApiClient, PLATFORM_COOKIE, signInPlatform } from '../helpers/client.js';
import { signInAdmin, uniqueEmail } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';

const USERS = '/api/platform/users';
const LAST_ADMIN = 'This is the last active platform administrator. Make another account an administrator first.';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let adminId: string;

const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];

/** Creates an account and signs it in with a password of its own. */
async function create(role: PlatformRole) {
  const email = uniqueEmail(role);
  const response = await admin.post(USERS, { email, role });
  expect(response.status, response.text).toBe(201);
  const { user, temporaryPassword } = response.body.data;
  const client = await signInPlatform(server.baseUrl, { email, password: temporaryPassword });
  const password = `chosen-password-${user.id}`;
  expect((await client.post('/api/platform/auth/password', { currentPassword: temporaryPassword, newPassword: password })).status).toBe(200);
  return { id: user.id as string, email, password, client };
}

const isSignedIn = async (client: ApiClient) => (await client.get('/api/platform/auth/me')).status === 200;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  adminId = (await admin.get('/api/platform/auth/me')).body.data.user.id;
});

// Only the bootstrapped administrator is active when a test starts.
beforeEach(async () => {
  for (const user of await repos.platformUsers.list()) {
    if (user.id !== adminId) await repos.platformUsers.save({ ...user, active: false });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('creating accounts', () => {
  it('returns a temporary password once, stores only its hash, and records the creation without the email', async () => {
    const email = uniqueEmail('Sales');
    const response = await admin.post(USERS, { email: ` ${email.toUpperCase()} `, role: 'platform-sales' });
    expect(response.status, response.text).toBe(201);
    const { user, temporaryPassword } = response.body.data;
    expect(user).toEqual({ id: expect.stringMatching(/^PLU-/), email: email.toLowerCase(), role: 'platform-sales', active: true, mustChangePassword: true, createdAt: expect.any(String) });
    expect(temporaryPassword).toMatch(/^[\w-]{27}$/);

    const listed = await admin.get(USERS);
    expect(listed.body.data).toContainEqual(user);
    expect(listed.text).not.toMatch(/passwordHash|temporaryPassword/);
    expect(JSON.stringify(await repos.platformUsers.findById(user.id))).not.toContain(temporaryPassword);

    const recorded = await newest();
    expect(recorded).toMatchObject({ action: 'platform-user.created', outcome: 'success', actorPlatformUserId: adminId, targetPlatformUserId: user.id, details: { role: 'platform-sales' } });
    expect(JSON.stringify(recorded)).not.toMatch(new RegExp(`${temporaryPassword}|suite\\.test`));
  });

  it('refuses an email that is taken, even when two requests race for it, and one that is not an email or role', async () => {
    const email = uniqueEmail('race');
    const responses = await Promise.all([1, 2].map(() => admin.post(USERS, { email, role: 'platform-sales' })));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await newest()).toMatchObject({ action: 'platform-user.created', outcome: 'failed', targetPlatformUserId: null });
    expect((await admin.post(USERS, { email: 'nobody', role: 'platform-sales' })).body.error).toBe('Enter a valid email address');
    expect((await admin.post(USERS, { email: uniqueEmail('x'), role: 'admin' })).body.error).toBe('Role must be platform-admin or platform-sales');
  });
});

describe('changing accounts', () => {
  it('disables an account, which ends its sessions, and enables it again', async () => {
    const user = await create('platform-sales');
    const disabled = await admin.post(`${USERS}/${user.id}/disable`);
    expect(disabled.status, disabled.text).toBe(200);
    expect(disabled.body.data).toMatchObject({ id: user.id, active: false });
    expect(await newest()).toMatchObject({ action: 'platform-user.disabled', outcome: 'success', targetPlatformUserId: user.id });
    const signIn = () => new ApiClient(server.baseUrl, PLATFORM_COOKIE).post('/api/platform/auth/login', user);
    expect(await isSignedIn(user.client)).toBe(false);
    expect((await signIn()).status).toBe(401);

    expect((await admin.post(`${USERS}/${user.id}/enable`)).body.data.active).toBe(true);
    expect(await newest()).toMatchObject({ action: 'platform-user.enabled', outcome: 'success' });
    expect((await signIn()).status).toBe(200);
    // Enabling did not bring the old session back.
    expect(await isSignedIn(user.client)).toBe(false);
  });

  it('changes a role, which ends the account\'s sessions unless it already had that role', async () => {
    const user = await create('platform-admin');
    expect((await admin.put(`${USERS}/${user.id}/role`, { role: 'platform-admin' })).status).toBe(200);
    expect(await isSignedIn(user.client)).toBe(true);
    const demoted = await admin.put(`${USERS}/${user.id}/role`, { role: 'platform-sales' });
    expect(demoted.body.data).toMatchObject({ role: 'platform-sales', active: true });
    expect(await newest()).toMatchObject({ action: 'platform-user.role-changed', outcome: 'success', details: { role: 'platform-sales', previousRole: 'platform-admin' } });
    expect(await isSignedIn(user.client)).toBe(false);
    expect((await admin.put(`${USERS}/${user.id}/role`, { role: 'owner' })).status).toBe(400);
  });

  it('resets a password: the old one and its sessions end, and the temporary one must be changed', async () => {
    const user = await create('platform-sales');
    const reset = await admin.post(`${USERS}/${user.id}/reset-password`);
    expect(reset.status, reset.text).toBe(200);
    expect(reset.body.data.user).toMatchObject({ id: user.id, mustChangePassword: true });
    expect(await isSignedIn(user.client)).toBe(false);
    expect((await new ApiClient(server.baseUrl, PLATFORM_COOKIE).post('/api/platform/auth/login', user)).status).toBe(401);
    const { temporaryPassword } = reset.body.data;
    await signInPlatform(server.baseUrl, { email: user.email, password: temporaryPassword });
    const recorded = (await repos.platformAudit.list({ action: 'platform-user.password-reset', limit: 1 }))[0];
    expect(recorded).toMatchObject({ outcome: 'success', actorPlatformUserId: adminId, targetPlatformUserId: user.id, details: {} });
  });

  it('answers 404 for an account that does not exist, and records the attempt', async () => {
    const missing = 'PLU-00000000-0000-4000-8000-000000000000';
    expect((await admin.post(`${USERS}/${missing}/disable`)).status).toBe(404);
    expect(await newest()).toMatchObject({ action: 'platform-user.disabled', outcome: 'failed', targetPlatformUserId: missing });
    // Anything that is not an id could be any text, so it is not recorded.
    expect((await admin.post(`${USERS}/someone@vendor.test/disable`)).status).toBe(400);
    expect(await newest()).toMatchObject({ action: 'platform-user.disabled', outcome: 'failed', targetPlatformUserId: null });
  });
});

describe('the last active platform administrator', () => {
  it('cannot be disabled or demoted, whatever other accounts there are', async () => {
    await create('platform-sales');
    for (const attempt of [
      () => admin.post(`${USERS}/${adminId}/disable`), () => admin.put(`${USERS}/${adminId}/role`, { role: 'platform-sales' })
    ]) {
      const response = await attempt();
      expect(response.status).toBe(409);
      expect(response.body.error).toBe(LAST_ADMIN);
      expect((await newest()).outcome).toBe('failed');
    }
    expect(await isSignedIn(admin)).toBe(true);
  });

  it('remains when two administrators disable each other at the same moment', async () => {
    const other = await create('platform-admin');
    // Neither unit of work starts before both requests have passed their session checks.
    const uow = unitOfWork();
    const runPlatform = uow.runPlatform.bind(uow);
    let arrived = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => { open = resolve; });
    vi.spyOn(uow, 'runPlatform').mockImplementation(async (work) => {
      arrived += 1;
      if (arrived === 2) open();
      await both;
      return runPlatform(work);
    });
    const responses = await Promise.all([admin.post(`${USERS}/${other.id}/disable`), other.client.post(`${USERS}/${adminId}/disable`)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await repos.platformUsers.list()).filter((user) => user.active && user.role === 'platform-admin')).toHaveLength(1);

    vi.restoreAllMocks();
    await repos.platformUsers.save({ ...(await repos.platformUsers.findById(adminId))!, active: true });
    admin = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  });
});

describe('who may manage accounts', () => {
  const requests: Array<[string, string, unknown?]> = [
    ['GET', USERS], ['POST', USERS, { email: 'new@vendor.test', role: 'platform-admin' }], ['POST', `${USERS}/:id/disable`],
    ['POST', `${USERS}/:id/enable`], ['PUT', `${USERS}/:id/role`, { role: 'platform-admin' }], ['POST', `${USERS}/:id/reset-password`]
  ];

  it('not platform-sales: each attempt is refused and recorded', async () => {
    const sales = await create('platform-sales');
    for (const [method, route, body] of requests) {
      const response = await sales.client.request(method, route.replace(':id', sales.id), body);
      expect(response.status, `${method} ${route}`).toBe(403);
      expect(await newest()).toMatchObject({
        outcome: 'denied', actorPlatformUserId: sales.id, targetPlatformUserId: route.includes(':id') ? sales.id : null
      });
    }
    expect(await repos.platformUsers.findById(sales.id)).toMatchObject({ role: 'platform-sales', active: true });
  });

  it('not a tenant session', async () => {
    const tenantAdmin = await signInAdmin(server);
    for (const [method, route, body] of requests) {
      expect((await tenantAdmin.request(method, route.replace(':id', adminId), body)).status, `${method} ${route}`).toBe(401);
    }
  });
});

describe('when the database fails', () => {
  it('answers 500, changes nothing, and records the failure', async () => {
    const user = await create('platform-sales');
    failWhen(repos.platformUsers, 'save');
    const cases: Array<[string, string, unknown, string]> = [
      ['POST', `${user.id}/disable`, undefined, 'The platform account could not be disabled'],
      ['POST', `${user.id}/enable`, undefined, 'The platform account could not be enabled'],
      ['PUT', `${user.id}/role`, { role: 'platform-admin' }, 'The role could not be changed'],
      ['POST', `${user.id}/reset-password`, undefined, 'The password could not be reset']
    ];
    for (const [method, route, body, error] of cases) {
      const response = await admin.request(method, `${USERS}/${route}`, body);
      expect(response.status).toBe(500);
      expect(response.body.error).toBe(error);
      expect(await newest()).toMatchObject({ outcome: 'failed', targetPlatformUserId: user.id });
    }
    failWhen(repos.platformUsers, 'list');
    expect((await admin.get(USERS)).status).toBe(500);
  });

  it('undoes a change that cannot be recorded', async () => {
    const user = await create('platform-sales');
    failWhen(repos.platformAudit, 'insert');
    expect((await admin.post(`${USERS}/${user.id}/disable`)).status).toBe(500);
    expect((await repos.platformUsers.findById(user.id))!.active).toBe(true);
    expect(await isSignedIn(user.client)).toBe(true);
  });
});
