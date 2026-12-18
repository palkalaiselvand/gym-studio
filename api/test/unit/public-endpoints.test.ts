// The public endpoints of one tenant (milestone 6.3, #14): /api/public/t/{slug}/... serve the tenant the URL
// names, and the unprefixed public routes keep serving the default tenant (aliases until milestone 6.5).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { saveStudio } from '../../src/application/studio.js';
import { DEFAULT_TENANT_ID, systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import { DEFAULT_BRANDING } from '../../src/branding.js';
import type { FacilityAsset, MaintenanceTicket, StudioDetails } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { enrollmentBody, signInAdmin } from '../helpers/fixtures.js';
import { silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const SEEDS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo');
const seedStudio = JSON.parse(fs.readFileSync(path.join(SEEDS, 'studio.json'), 'utf-8')) as StudioDetails;
const TENANT_B = '00000000-0000-4000-8000-0000000000b2';
const B = '/api/public/t/tenant-b';
const B_ADMIN = { email: 'owner@tenant-b.test', password: 'tenant-b-owner-password-1' };

let server: InProcessServer;
let repos: Repositories;
let tenantB: TenantContext;
let anonymous: ApiClient;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  anonymous = new ApiClient(server.baseUrl);
  await repos.tenants.insert({ id: TENANT_B, slug: 'tenant-b', name: 'Tenant B', status: 'active', createdAt: new Date().toISOString() });
  tenantB = systemContext('test', TENANT_B);
  // Tenant B: its own studio, branding, one class, one asset with one ticket, and an admin.
  const locationId = await unitOfWork().run(tenantB, (tx) => saveStudio(tenantB, { ...seedStudio, name: 'Tenant B Studio' }, tx));
  await repos.settings.saveBranding(tenantB, { ...DEFAULT_BRANDING, name: 'Tenant B Brand' });
  await repos.classes.insertMany(tenantB, [{ ...seedStudio.classes[0], id: 'CLS-B1', locationId }]);
  const asset = { ...(seedStudio.facilityAssets as FacilityAsset[])[0], id: 'AST-B1', tagCode: 'B-1', locationId };
  await repos.facilityAssets.insertMany(tenantB, [asset]);
  await repos.maintenanceTickets.insert(tenantB, { ...(seedStudio.maintenanceTickets as MaintenanceTicket[])[0], id: 'TKT-B1', assetId: 'AST-B1', status: 'Open', locationId });
  await repos.users.insert(tenantB, {
    id: 'USR-B-ADMIN', email: B_ADMIN.email, passwordHash: await hashPassword(B_ADMIN.password), role: 'admin',
    memberId: null, studioId: 'tenant-b', createdAt: new Date().toISOString(), active: true
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

const ids = (records: Array<{ id: string }>): string[] => records.map((record) => record.id);

describe('reading a tenant\'s public data at its address', () => {
  it('serves the tenant\'s branding and studio, and the default tenant\'s on the unprefixed aliases', async () => {
    expect((await anonymous.get(`${B}/branding`)).body.data.name).toBe('Tenant B Brand');
    expect((await anonymous.get('/api/branding')).body.data.name).not.toBe('Tenant B Brand');
    expect((await anonymous.get(`${B}/studio`)).body.data.name).toBe('Tenant B Studio');
    expect((await anonymous.get('/api/studio')).body.data.name).toBe(seedStudio.name);
  });

  it('serves the tenant\'s classes and facility status only', async () => {
    expect(ids((await anonymous.get(`${B}/classes`)).body.data)).toEqual(['CLS-B1']);
    expect(ids((await anonymous.get('/api/classes')).body.data)).not.toContain('CLS-B1');
    expect(ids((await anonymous.get(`${B}/facility/assets`)).body.data)).toEqual(['AST-B1']);
    expect(ids((await anonymous.get(`${B}/facility/tickets`)).body.data)).toEqual(['TKT-B1']);
    expect((await anonymous.get(`${B}/facility/summary`)).body.data).toMatchObject({ totalAssets: 1, openTickets: 1 });
    expect((await anonymous.get('/api/facility/summary')).body.data.totalAssets).toBeGreaterThan(1);
  });

  it('serves the plan catalog and the waiver', async () => {
    expect((await anonymous.get(`${B}/enrollments/plans`)).body).toEqual((await anonymous.get('/api/enrollments/plans')).body);
    expect((await anonymous.get(`${B}/enrollments/waiver`)).body.data).toMatchObject({ legalReviewRequired: true });
  });

  it('answers 404 for an address that names no tenant', async () => {
    for (const route of ['/branding', '/studio', '/classes', '/facility/summary', '/enrollments/plans']) {
      expect((await anonymous.get(`/api/public/t/no-such-studio${route}`)).status, route).toBe(404);
    }
  });
});

describe('enrolling at a tenant\'s address', () => {
  it('creates the member, its account, and its session in that tenant only', async () => {
    const member = new ApiClient(server.baseUrl);
    const response = await member.post(`${B}/enrollments`, enrollmentBody());
    expect(response.status, response.text).toBe(201);
    const { memberId } = response.body.data;
    expect(await repos.members.findById(tenantB, memberId)).toMatchObject({ id: memberId });
    expect(await repos.members.findById(server.ctx, memberId)).toBeNull();
    expect(member.sessionCookie).toMatch(new RegExp(`^${TENANT_B}\\.`));
    expect((await member.get('/api/auth/me')).body.data.user).toMatchObject({ role: 'member', memberId });
  });

  it('lets the tenant\'s own staff enroll someone, and refuses staff signed in to another tenant', async () => {
    const tenantBAdmin = new ApiClient(server.baseUrl);
    expect((await tenantBAdmin.post(`${B}/auth/login`, B_ADMIN)).status).toBe(200);
    const created = await tenantBAdmin.post(`${B}/enrollments`, enrollmentBody());
    expect(created.status, created.text).toBe(201);
    expect(await repos.members.findById(tenantB, created.body.data.memberId)).not.toBeNull();

    const defaultAdmin = await signInAdmin(server);
    expect(defaultAdmin.sessionCookie).toMatch(new RegExp(`^${DEFAULT_TENANT_ID}\\.`));
    const refused = await defaultAdmin.post(`${B}/enrollments`, enrollmentBody());
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ success: false, error: 'You are signed in to another studio' });
  });
});
