// Sessions carry their tenant (milestone 6.3, #13): sign-in happens in a tenant (the URL's under
// /api/public/t/{slug}, the default tenant's on /api/auth/login), the session cookie names that tenant, and
// every signed-in request acts for it. A tenant named in the body, or a changed cookie, does not change it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { DEFAULT_TENANT_ID, systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import type { Member } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { ADMIN } from '../helpers/server.js';

const SEED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo/members.json');
const seedMember = (JSON.parse(fs.readFileSync(SEED, 'utf-8')) as Member[])[0];
const TENANT_B = '00000000-0000-4000-8000-0000000000b2';
// The same email as the default tenant's admin, with another password: accounts are per tenant.
const TENANT_B_ADMIN = { email: ADMIN.email, password: 'tenant-b-admin-password-1' };

let server: InProcessServer;
let repos: Repositories;
let tenantB: TenantContext;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  await repos.tenants.insert({ id: TENANT_B, slug: 'tenant-b', name: 'Tenant B', status: 'active', createdAt: new Date().toISOString() });
  tenantB = systemContext('test', TENANT_B);
  await repos.users.insert(tenantB, {
    id: 'USR-B-ADMIN',
    email: TENANT_B_ADMIN.email,
    passwordHash: await hashPassword(TENANT_B_ADMIN.password),
    role: 'admin',
    memberId: null,
    studioId: 'tenant-b',
    createdAt: new Date().toISOString(),
    active: true
  });
  await repos.members.insert(tenantB, { ...seedMember, id: 'MEM-B-1', name: 'Tenant B Member' });
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

async function signInToTenantB(): Promise<ApiClient> {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post('/api/public/t/tenant-b/auth/login', TENANT_B_ADMIN);
  expect(response.status, response.text).toBe(200);
  expect(response.body.data.tenantSlug).toBe('tenant-b');
  return client;
}

describe('signing in to a tenant', () => {
  it('signs in at the tenant\'s public address, and acts for that tenant only', async () => {
    const client = await signInToTenantB();
    expect(client.sessionCookie).toMatch(new RegExp(`^${TENANT_B}\\.`));
    const me = (await client.get('/api/auth/me')).body.data;
    expect(me.user).toMatchObject({ id: 'USR-B-ADMIN', email: ADMIN.email });
    expect(me.tenantSlug).toBe('tenant-b');
    const members = await client.get('/api/members');
    expect(members.body.data.map((member: Member) => member.id)).toEqual(['MEM-B-1']);
    // The session is stored in tenant B, where the cookie says to look, and nowhere else.
    const tokenHash = createHash('sha256').update(client.sessionCookie!.split('.')[1]).digest('hex');
    expect(await repos.sessions.findByTokenHash(tenantB, tokenHash)).toMatchObject({ userId: 'USR-B-ADMIN' });
    expect(await repos.sessions.findByTokenHash(server.ctx, tokenHash)).toBeNull();
  });

  it('keeps the default tenant on /api/auth/login, with its own account for the same email', async () => {
    const client = new ApiClient(server.baseUrl);
    expect((await client.login(ADMIN.email, ADMIN.password)).status).toBe(200);
    expect(client.sessionCookie).toMatch(new RegExp(`^${DEFAULT_TENANT_ID}\\.`));
    expect((await client.get('/api/auth/me')).body.data.tenantSlug).toBe('studio');
    const members = await client.get('/api/members');
    expect(members.body.data.map((member: Member) => member.id)).not.toContain('MEM-B-1');
    expect(members.body.data.length).toBeGreaterThan(1);
    // Each tenant's password works only in that tenant.
    expect((await new ApiClient(server.baseUrl).post('/api/public/t/tenant-b/auth/login', { email: ADMIN.email, password: ADMIN.password })).status).toBe(401);
    expect((await new ApiClient(server.baseUrl).login(TENANT_B_ADMIN.email, TENANT_B_ADMIN.password)).status).toBe(401);
  });

  it('ignores a tenant named in the request body', async () => {
    const client = new ApiClient(server.baseUrl);
    expect((await client.post('/api/auth/login', { ...TENANT_B_ADMIN, tenantId: TENANT_B })).status).toBe(401);
    const tenantBClient = await signInToTenantB();
    const listed = await tenantBClient.get(`/api/members?tenantId=${DEFAULT_TENANT_ID}`);
    expect(listed.body.data.map((member: Member) => member.id)).toEqual(['MEM-B-1']);
  });

  it('answers 404 for an address that names no tenant', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/public/t/no-such-studio/auth/login', TENANT_B_ADMIN);
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, error: 'Studio not found' });
  });

  it('answers 500 when the tenant cannot be looked up', async () => {
    failWhen(repos.tenants, 'findBySlug');
    const response = await new ApiClient(server.baseUrl).post('/api/public/t/tenant-b/auth/login', TENANT_B_ADMIN);
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ success: false, error: 'Studio could not be loaded', requestId: response.headers.get('x-request-id') });
  });
});

describe('the session cookie', () => {
  it('finds no session when its tenant is changed to another tenant', async () => {
    const client = await signInToTenantB();
    const [, token] = client.sessionCookie!.split('.');
    client.sessionCookie = `${DEFAULT_TENANT_ID}.${token}`;
    const response = await client.get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Session expired; sign in again');
  });

  it('is refused when its tenant is not a tenant id', async () => {
    const client = await signInToTenantB();
    const [, token] = client.sessionCookie!.split('.');
    client.sessionCookie = `tenant-b.${token}`;
    const response = await client.get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error).toBe('Session expired; sign in again');
    expect(client.sessionCookie).toBeNull();
  });

  it('still works without a tenant when it was issued before tenants (a default-tenant session)', async () => {
    const client = new ApiClient(server.baseUrl);
    await client.login(ADMIN.email, ADMIN.password);
    client.sessionCookie = client.sessionCookie!.split('.')[1];
    expect((await client.get('/api/auth/me')).body.data.user).toMatchObject({ email: ADMIN.email, role: 'admin' });
  });

  it('signs out of the session\'s own tenant', async () => {
    const client = await signInToTenantB();
    const replay = new ApiClient(server.baseUrl);
    replay.sessionCookie = client.sessionCookie;
    expect((await client.post('/api/auth/logout')).status).toBe(200);
    expect((await replay.get('/api/auth/me')).status).toBe(401);
  });
});
