// Configuration, caps, export, diagnostics, and access passes are per tenant (milestone 6.3, #16): a tenant's
// admin changes and sees only that tenant, and one tenant's usage never counts against another's limits.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPersistence, unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { saveStudio } from '../../src/application/studio.js';
import { systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import type { Member, StudioDetails } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { enrollmentBody, setPlan, signInAdmin } from '../helpers/fixtures.js';
import { silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { tenantRecord } from '../helpers/tenants.js';

const SEEDS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo');
const seedStudio = JSON.parse(fs.readFileSync(path.join(SEEDS, 'studio.json'), 'utf-8')) as StudioDetails;
const seedMember = (JSON.parse(fs.readFileSync(path.join(SEEDS, 'members.json'), 'utf-8')) as Member[])[0];
const TENANT_B = '00000000-0000-4000-8000-0000000000b2';
const B = '/api/public/t/tenant-b';
const B_ADMIN = { email: 'owner@tenant-b.test', password: 'tenant-b-owner-password-1' };
const BRANDING = { name: 'Tenant B Brand', tagline: 'Only in B', primaryColor: '#123ABC', theme: 'light', fontFamily: 'system', countryCode: 'DE' };

/** A promise the test resolves later. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

let server: InProcessServer;
let repos: Repositories;
let tenantB: TenantContext;
let admin: ApiClient;
let tenantBAdmin: ApiClient;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await repos.tenants.insert(tenantRecord(TENANT_B, 'tenant-b', { name: 'tenant-b' }));
  tenantB = systemContext('test', TENANT_B);
  await unitOfWork().run(tenantB, (tx) => saveStudio(tenantB, { ...seedStudio, name: 'Tenant B Studio' }, tx));
  await repos.members.insert(tenantB, { ...seedMember, id: 'MEM-B-1' });
  await repos.users.insert(tenantB, {
    id: 'USR-B-ADMIN', email: B_ADMIN.email, passwordHash: await hashPassword(B_ADMIN.password), role: 'admin',
    // The deployment-wide STUDIO_ID every account carries (apex-main when unset); access passes are checked against it.
    memberId: null, studioId: 'apex-main', createdAt: new Date().toISOString(), active: true
  });
  tenantBAdmin = new ApiClient(server.baseUrl);
  expect((await tenantBAdmin.post(`${B}/auth/login`, B_ADMIN)).status).toBe(200);
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('a tenant admin changes only their own tenant', () => {
  it('saves branding for their tenant only', async () => {
    const before = (await new ApiClient(server.baseUrl).get('/api/public/t/studio/branding')).body.data;
    expect((await tenantBAdmin.put('/api/branding', BRANDING)).status).toBe(200);
    expect((await new ApiClient(server.baseUrl).get(`${B}/branding`)).body.data).toMatchObject({ name: 'Tenant B Brand', tagline: 'Only in B' });
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/branding')).body.data).toEqual(before);
  });

  it('edits the studio record of their tenant only', async () => {
    expect((await tenantBAdmin.put('/api/studio', { tagline: 'Edited in B' })).status).toBe(200);
    expect((await new ApiClient(server.baseUrl).get(`${B}/studio`)).body.data).toMatchObject({ name: 'Tenant B Studio', tagline: 'Edited in B' });
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/studio')).body.data.tagline).not.toBe('Edited in B');
  });
});

describe('export and diagnostics', () => {
  it('export only the caller\'s tenant', async () => {
    const exported = (await tenantBAdmin.get('/api/support/export')).body.data;
    expect(exported.members.map((member: Member) => member.id)).toEqual(['MEM-B-1']);
    expect(exported.studioProfile).toEqual(expect.objectContaining({ name: 'Tenant B Studio' }));
    expect(exported.classes).toEqual([]);
    expect(exported.userAccounts.map((user: { email: string }) => user.email)).toEqual([B_ADMIN.email]);
    const defaultExport = (await admin.get('/api/support/export')).body.data;
    expect(defaultExport.members.map((member: Member) => member.id)).not.toContain('MEM-B-1');
    expect(defaultExport.userAccounts.map((user: { email: string }) => user.email)).not.toContain(B_ADMIN.email);
  });

  it('count only the caller\'s tenant\'s records', async () => {
    const counts = (await tenantBAdmin.get('/api/support/diagnostics')).body.data.recordCounts;
    expect(counts).toMatchObject({ members: 1, locations: 1, classes: 0, assets: 0, userAccounts: 1 });
    expect((await admin.get('/api/support/diagnostics')).body.data.recordCounts.members).toBeGreaterThan(1);
  });
});

describe('access passes', () => {
  it('are signed with the tenant\'s own key: another tenant\'s staff cannot verify them', async () => {
    const member = new ApiClient(server.baseUrl);
    const enrolled = await member.post(`${B}/enrollments`, enrollmentBody());
    expect(enrolled.status, enrolled.text).toBe(201);
    const { memberId } = enrolled.body.data;
    expect((await tenantBAdmin.post(`/api/members/${memberId}/activate`, { offlinePaymentConfirmed: true })).status).toBe(200);

    const { token } = (await member.get('/api/access/pass')).body.data;
    const elsewhere = await admin.post('/api/access/verify', { token });
    expect(elsewhere.status).toBe(403);
    expect((await tenantBAdmin.post('/api/access/verify', { token })).status).toBe(200);
    expect(await repos.settings.getAccessPassKey(tenantB)).not.toEqual(await repos.settings.getAccessPassKey(server.ctx));
  });
});

describe('member caps', () => {
  it('count each tenant\'s own members', async () => {
    const membersInB = await repos.members.count(tenantB);
    await setPlan(server, { maxActiveMembers: membersInB + 1 });
    await setPlan(server, { slug: 'tenant-b', maxActiveMembers: membersInB + 1 });
    try {
      // The default tenant, far over this cap, cannot enroll; tenant B can, once.
      expect((await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody())).status).toBe(403);
      expect((await new ApiClient(server.baseUrl).post(`${B}/enrollments`, enrollmentBody())).status).toBe(201);
      expect((await new ApiClient(server.baseUrl).post(`${B}/enrollments`, enrollmentBody())).status).toBe(403);
    } finally {
      await setPlan(server);
      await setPlan(server, { slug: 'tenant-b' });
    }
  });

  it('never let two enrollments take the last place, even while the first is still being saved', async () => {
    const membersInB = await repos.members.count(tenantB);
    await setPlan(server, { slug: 'tenant-b', maxActiveMembers: membersInB + 1 });
    try {
      // The first enrollment stops after storing its member, before its transaction commits.
      const memberStored = deferred();
      const commit = deferred();
      const insertEnrollment = repos.enrollments.insert.bind(repos.enrollments);
      vi.spyOn(repos.enrollments, 'insert').mockImplementationOnce(async (...args) => {
        memberStored.resolve();
        await commit.promise;
        return insertEnrollment(...args);
      });
      const runs = vi.spyOn(getPersistence().unitOfWork, 'run');
      const enroll = () => new ApiClient(server.baseUrl).post(`${B}/enrollments`, enrollmentBody());

      const first = enroll();
      await memberStored.promise;
      const second = enroll();
      // The second one is now past its own checks and waits for the first to finish.
      await vi.waitFor(() => expect(runs).toHaveBeenCalledTimes(2), { timeout: 10_000 });
      commit.resolve();

      expect([(await first).status, (await second).status]).toEqual([201, 403]);
      expect(await repos.members.count(tenantB)).toBe(membersInB + 1);
    } finally {
      await setPlan(server, { slug: 'tenant-b' });
    }
  });
});
