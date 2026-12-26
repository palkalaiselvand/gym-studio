// Platform sign-in (#18) and the audit log (#19): the vendor's accounts, sessions, and cookie are apart from the
// tenants', and every platform action and refused attempt is recorded.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import type { PlatformUserRecord } from '../../src/application/platform.js';
import { hashPassword } from '../../src/auth.js';
import type { PlatformAuditEvent, PlatformAuditPage } from '../../src/types.js';
import { ApiClient, PLATFORM_COOKIE, signInPlatform } from '../helpers/client.js';
import { activeMember, signInAdmin } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { ADMIN, PLATFORM_ADMIN } from '../helpers/server.js';
import { log } from '../../src/logger.js';

const LOGIN = '/api/platform/auth/login';
const SALES = { email: 'sales@vendor.test', password: 'platform-sales-password-1' };

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let adminId: string;

async function addUser(id: string, email: string, password: string, overrides: Partial<PlatformUserRecord> = {}): Promise<PlatformUserRecord> {
  const user: PlatformUserRecord = {
    id: `PLU-${id}`, email, passwordHash: await hashPassword(password), role: 'platform-sales', active: true,
    mustChangePassword: false, createdAt: new Date().toISOString(), ...overrides
  };
  await repos.platformUsers.insert(user);
  return user;
}

const newest = async (): Promise<PlatformAuditEvent> => (await repos.platformAudit.list({ limit: 1 }))[0];
const anonymous = () => new ApiClient(server.baseUrl, PLATFORM_COOKIE);

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
  adminId = (await admin.get('/api/platform/auth/me')).body.data.user.id;
  await addUser('sales', SALES.email, SALES.password);
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('platform sign-in', () => {
  it('opens a session with its own cookie, sent to platform routes only', async () => {
    const response = await anonymous().post(LOGIN, { email: ` ${PLATFORM_ADMIN.email.toUpperCase()} `, password: PLATFORM_ADMIN.password });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual({
      user: { id: adminId, email: PLATFORM_ADMIN.email, role: 'platform-admin', active: true, mustChangePassword: false, createdAt: expect.any(String) },
      csrfToken: expect.any(String)
    });
    const [cookie, ...others] = response.headers.getSetCookie();
    expect(others).toEqual([]);
    expect(cookie).toMatch(/^gym_platform_session=[\w-]{43}; Path=\/api\/platform; HttpOnly; SameSite=Strict; Max-Age=43200$/);
    expect(await newest()).toMatchObject({ action: 'session.signed-in', outcome: 'success', actorPlatformUserId: adminId });
  });

  it('answers "me" with the account and its CSRF token, never the password hash', async () => {
    const me = await admin.get('/api/platform/auth/me');
    expect(me.body.data.csrfToken).toBe(admin.csrfToken);
    expect(me.text).not.toContain('passwordHash');
  });

  it('refuses a wrong password, an unknown email, and a disabled account alike, and records each', async () => {
    await addUser('off', 'off@vendor.test', SALES.password, { active: false });
    for (const [email, password, actor] of [
      [SALES.email, 'not-the-password-1', 'PLU-sales'], ['nobody@vendor.test', SALES.password, null], ['off@vendor.test', SALES.password, 'PLU-off']
    ] as const) {
      const response = await anonymous().post(LOGIN, { email, password });
      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Invalid email or password');
      const recorded = await newest();
      expect(recorded).toMatchObject({ action: 'session.signed-in', outcome: 'failed', actorPlatformUserId: actor });
      expect(JSON.stringify(recorded)).not.toContain('vendor.test');
    }
    await signInPlatform(server.baseUrl, SALES); // clears the failures of this address
  });

  it('starts no session on a password that was changed while it was being checked', async () => {
    const user = (await repos.platformUsers.findByEmail(SALES.email))!;
    vi.spyOn(repos.platformUsers, 'findById').mockResolvedValueOnce({ ...user, passwordHash: 'changed' });
    expect((await anonymous().post(LOGIN, SALES)).status).toBe(401);
    await signInPlatform(server.baseUrl, SALES);
  });

  it('signs out', async () => {
    const client = await signInPlatform(server.baseUrl, SALES);
    const cookie = client.sessionCookie;
    const response = await client.post('/api/platform/auth/logout');
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()[0]).toMatch(/^gym_platform_session=; Path=\/api\/platform; HttpOnly; SameSite=Strict; Max-Age=0$/);
    client.sessionCookie = cookie;
    expect((await client.get('/api/platform/auth/me')).status).toBe(401);
  });

  it('needs the CSRF token for writes', async () => {
    for (const csrf of [false, 'wrong'] as const) {
      const response = await admin.post('/api/platform/auth/logout', undefined, { csrf });
      expect(response.status).toBe(403);
      expect(response.body.error).toBe('CSRF validation failed');
    }
    expect((await admin.get('/api/platform/auth/me')).status).toBe(200);
  });

  it('ends an expired session, and the session of an account that was disabled', async () => {
    await repos.platformSessions.deleteForUser('PLU-sales');
    const expired = await signInPlatform(server.baseUrl, SALES);
    await server.sql(`UPDATE platform_sessions SET data = data || '{"expiresAt": "2020-01-01T00:00:00.000Z"}' WHERE user_id = 'PLU-sales'`);
    expect((await expired.get('/api/platform/auth/me')).body.error).toBe('Session expired; sign in again');
    expect(await server.sql(`SELECT count(*)::int AS count FROM platform_sessions WHERE user_id = 'PLU-sales'`)).toEqual([{ count: 0 }]);

    const disabled = await addUser('leaver', 'leaver@vendor.test', SALES.password);
    const client = await signInPlatform(server.baseUrl, { email: disabled.email, password: SALES.password });
    await repos.platformUsers.save({ ...disabled, active: false });
    expect((await client.get('/api/platform/auth/me')).status).toBe(401);
    expect(await server.sql(`SELECT count(*)::int AS count FROM platform_sessions WHERE user_id = 'PLU-leaver'`)).toEqual([{ count: 0 }]);
  });
});

describe('platform and tenant sessions', () => {
  it('never open each other\'s routes, even with the cookie renamed', async () => {
    const tenantAdmin = await signInAdmin(server);
    const member = (await activeMember(server, tenantAdmin)).client;
    for (const client of [tenantAdmin, member]) {
      const cookieValue = client.sessionCookie!;
      const [, bareToken] = cookieValue.split('.');
      for (const cookie of [`gym_session=${cookieValue}`, `gym_platform_session=${cookieValue}`, `gym_platform_session=${bareToken}`]) {
        for (const route of ['/api/platform/auth/me', '/api/platform/audit']) {
          expect((await fetch(`${server.baseUrl}${route}`, { headers: { Cookie: cookie } })).status, `${cookie} ${route}`).toBe(401);
        }
      }
    }
    const platformToken = admin.sessionCookie!;
    for (const cookie of [`gym_platform_session=${platformToken}`, `gym_session=${platformToken}`, `gym_session=${server.ctx.tenantId}.${platformToken}`]) {
      for (const route of ['/api/auth/me', '/api/members', '/api/auth/users', '/api/support/export', '/api/facility/tickets']) {
        expect((await fetch(`${server.baseUrl}${route}`, { headers: { Cookie: cookie } })).status, `${cookie} ${route}`).toBe(401);
      }
    }
  });

  it('are opened only by their own accounts', async () => {
    expect((await anonymous().post(LOGIN, ADMIN)).status).toBe(401);
    expect((await new ApiClient(server.baseUrl).post('/api/public/t/studio/auth/login', PLATFORM_ADMIN)).status).toBe(401);
    await signInPlatform(server.baseUrl, SALES);
    await signInAdmin(server);
  });
});

describe('changing the own password', () => {
  const PASSWORD = '/api/platform/auth/password';
  const NEXT = 'platform-changed-password-1';

  it('checks the current password and the new one', async () => {
    const client = await signInPlatform(server.baseUrl, SALES);
    for (const [body, error] of [
      [{ currentPassword: 'not-the-password-1', newPassword: NEXT }, 'Your current password is not correct'],
      [{ currentPassword: SALES.password, newPassword: 'short' }, 'The new password must contain 12 to 128 characters'],
      [{ currentPassword: SALES.password, newPassword: SALES.password }, 'The new password must differ from the current one'],
      [{ newPassword: NEXT }, 'Enter your current password']
    ] as const) {
      const response = await client.post(PASSWORD, body);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe(error);
      expect(await newest()).toMatchObject({ action: 'platform-user.password-changed', outcome: 'failed', actorPlatformUserId: 'PLU-sales' });
    }
  });

  it('is all a temporary password allows, and ends the account\'s other sessions', async () => {
    const user = await addUser('new', 'new@vendor.test', 'temporary-password-1', { role: 'platform-admin', mustChangePassword: true });
    const credentials = { email: user.email, password: 'temporary-password-1' };
    const other = await signInPlatform(server.baseUrl, credentials);
    const client = await signInPlatform(server.baseUrl, credentials);
    expect((await client.get('/api/platform/auth/me')).body.data.user.mustChangePassword).toBe(true);
    const blocked = await client.get('/api/platform/audit');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('Change your temporary password to continue');
    expect(await newest()).toMatchObject({ action: 'audit.viewed', outcome: 'denied', actorPlatformUserId: user.id });

    const changed = await client.post(PASSWORD, { currentPassword: credentials.password, newPassword: NEXT });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.body.data.user).toMatchObject({ id: user.id, mustChangePassword: false });
    expect(await newest()).toMatchObject({ action: 'platform-user.password-changed', outcome: 'success', targetPlatformUserId: user.id });
    expect((await client.get('/api/platform/audit')).status).toBe(200);
    expect((await other.get('/api/platform/auth/me')).status).toBe(401);
    expect((await anonymous().post(LOGIN, credentials)).status).toBe(401);
    await signInPlatform(server.baseUrl, { email: user.email, password: NEXT });
  });

  it('does not undo a reset or a disabling made in the meantime', async () => {
    const client = await signInPlatform(server.baseUrl, SALES);
    const user = (await repos.platformUsers.findByEmail(SALES.email))!;
    const find = repos.platformUsers.findById.bind(repos.platformUsers);
    let calls = 0;
    // The first read is the session's, the second the one inside the unit of work.
    vi.spyOn(repos.platformUsers, 'findById').mockImplementation(async (id) => {
      calls += 1;
      return calls === 2 ? { ...user, active: false } : find(id);
    });
    const response = await client.post(PASSWORD, { currentPassword: SALES.password, newPassword: NEXT });
    expect(response.status).toBe(409);
    expect(await repos.platformUsers.findByEmail(SALES.email)).toEqual(user);
  });
});

describe('GET /api/platform/audit', () => {
  const list = async (query = ''): Promise<PlatformAuditPage> => {
    const response = await admin.get(`/api/platform/audit${query}`);
    expect(response.status, response.text).toBe(200);
    return response.body.data;
  };

  it('shows platform admins the newest events, filtered by action and tenant, a page at a time', async () => {
    const all = await list('?limit=200');
    expect(all.nextBefore).toBeNull();
    // The first event of all: the bootstrap at startup, by no account.
    expect(all.events.at(-1)).toMatchObject({ action: 'platform-user.created', outcome: 'success', actorPlatformUserId: null, targetPlatformUserId: adminId, details: { role: 'platform-admin' } });
    expect((await list()).events).toEqual(all.events.slice(0, 50));

    const first = await list('?limit=2');
    expect(first).toEqual({ events: all.events.slice(0, 2), nextBefore: all.events[1].id });
    expect((await list(`?limit=2&before=${first.nextBefore}`)).events).toEqual(all.events.slice(2, 4));

    const created = await list('?action=platform-user.created');
    expect(created.events).toEqual(all.events.filter((event) => event.action === 'platform-user.created'));
    expect((await list(`?tenantId=${server.ctx.tenantId}`)).events).toEqual([]);
  });

  it.each(['limit=0', 'limit=201', 'limit=x', 'action=nothing', 'tenantId=studio', 'before=x'])('refuses ?%s', async (query) => {
    expect((await admin.get(`/api/platform/audit?${query}`)).status).toBe(400);
  });

  it('is refused to platform-sales, and the attempt is recorded', async () => {
    const sales = await signInPlatform(server.baseUrl, SALES);
    const response = await sales.get('/api/platform/audit');
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('You are not authorized to perform this action');
    expect(await newest()).toMatchObject({ action: 'audit.viewed', outcome: 'denied', actorPlatformUserId: 'PLU-sales', tenantId: null });
  });

  it('still refuses when the attempt cannot be recorded, and logs that', async () => {
    const sales = await signInPlatform(server.baseUrl, SALES);
    failWhen(repos.platformAudit, 'insert');
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    expect((await sales.get('/api/platform/audit')).status).toBe(403);
    expect(logged).toHaveBeenCalledWith('The platform audit entry audit.viewed (denied) could not be stored', expect.any(Error), { route: '/api/platform/audit/' });
  });
});

describe('when the database fails', () => {
  it.each([
    ['sign-in', 'platformUsers', 'findByEmail', () => anonymous().post(LOGIN, SALES), 'Sign-in is temporarily unavailable'],
    ['the session lookup', 'platformSessions', 'findByTokenHash', () => admin.get('/api/platform/auth/me'), 'The request could not be completed'],
    ['sign-out', 'platformSessions', 'deleteByTokenHash', () => admin.post('/api/platform/auth/logout'), 'Sign-out failed'],
    ['a password change', 'platformUsers', 'save', () => admin.post('/api/platform/auth/password', { currentPassword: PLATFORM_ADMIN.password, newPassword: 'another-password-1' }), 'The password could not be changed'],
    ['the audit log', 'platformAudit', 'list', () => admin.get('/api/platform/audit'), 'The audit log could not be loaded']
  ] as const)('%s answers 500', async (_label, repo, method, call, error) => {
    failWhen(repos[repo] as object, method as never);
    const response = await call();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error });
  });

  it('signs nobody in without recording it', async () => {
    failWhen(repos.platformAudit, 'insert');
    const client = anonymous();
    expect((await client.post(LOGIN, SALES)).status).toBe(500);
    expect(client.sessionCookie).toBeNull();
  });
});

// Last: it locks this address out.
describe('sign-in throttling', () => {
  it('makes an address wait after 10 wrong passwords, at sign-in or for a password change, but not for tenant sign-in', async () => {
    const wrongChange = () => admin.post('/api/platform/auth/password', { currentPassword: 'wrong-password-1', newPassword: 'another-password-1' });
    await signInPlatform(server.baseUrl, SALES);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await anonymous().post(LOGIN, { ...SALES, password: 'wrong-password-1' })).status).toBe(401);
      expect((await wrongChange()).status).toBe(400);
    }
    const refused = await anonymous().post(LOGIN, SALES);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await wrongChange()).status).toBe(429);
    await signInAdmin(server);
  });
});
