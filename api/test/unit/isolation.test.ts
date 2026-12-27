/// <reference types="vite/client" />
// The cross-tenant isolation suite (milestone 6.3 step (e), Pillar 8 Epic 8.1 item 8). Tenant A is the default
// tenant with its seeded and created records; tenant B has its own admin, staff, member, and records. For every
// tenant-scoped endpoint, B's users cannot list, read, update, or delete A's records: lists hold none of them, and
// a request naming one of them answers 404, never 403. The cases run twice: with row-level security on, and with
// it disabled, so the application's own tenant filtering is proven on its own (RLS alone is proven by the
// adapter tests in test/contract/postgres.test.ts).
//
// ROUTES lists every route the API mounts, with how it is covered; the first test fails when a route is added
// without an entry here, or an entry outlives its route.
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Router } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { saveStudio } from '../../src/application/studio.js';
import { systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import { razorpay } from '../../src/application/payments/razorpay.js';
import type { FacilityAsset, StudioDetails } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollMember, enrollmentBody, setPlan, signInAdmin, STAFF_PASSWORD, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { tenantRecord } from '../helpers/tenants.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const seedStudio = JSON.parse(fs.readFileSync(path.resolve(HERE, '../../../database/seeds/demo/studio.json'), 'utf-8')) as StudioDetails;
const TENANT_B = '00000000-0000-4000-8000-0000000000b2';
const B = '/api/public/t/tenant-b';
const B_ADMIN = { email: 'owner@tenant-b.test', password: 'tenant-b-owner-password-1' };

/** Every route the API mounts, and how this suite (or another file) covers it. */
const ROUTES: Record<string, string> = {
  'GET /api/members': 'list holds none of A\'s members',
  'GET /api/members/:id': '404 for A\'s member',
  'PUT /api/members/:id': '404 for A\'s member',
  'DELETE /api/members/:id': '404 for A\'s member',
  'PATCH /api/members/:id/duplicate-review': '404 for A\'s member',
  'POST /api/members/:id/freeze': '404 for A\'s member',
  'POST /api/members/:id/resume': '404 for A\'s member',
  'POST /api/members/:id/upgrade': '404 for A\'s member',
  'POST /api/members/:id/downgrade': '404 for A\'s member',
  'POST /api/members/:id/cancel-plan-change': '404 for A\'s member',
  'POST /api/members/:id/cancel': '404 for A\'s member',
  'POST /api/members/:id/activate': '404 for A\'s member',
  'POST /api/members/:id/renew': '404 for A\'s member',
  'POST /api/members/:id/check-in': '404 for A\'s member',
  'GET /api/auth/users': 'list holds none of A\'s accounts',
  'POST /api/auth/users': 'creates in B only, even with an email A uses',
  'PATCH /api/auth/users/:id': '404 for A\'s staff account',
  'GET /api/auth/invites': 'list holds none of A\'s invitations',
  'POST /api/auth/invites': 'invites into B only, even with an email A uses',
  'DELETE /api/auth/invites/:id': 'leaves A\'s invitation working',
  'GET /api/setup': 'B\'s own checklist, not A\'s',
  'GET /api/membership-plans': 'B\'s own plans and GSTIN, not A\'s',
  'PUT /api/membership-plans': 'saves B\'s plans only',
  'GET /api/waiver': 'B\'s own waiver, not A\'s',
  'PUT /api/waiver': 'saves B\'s waiver only',
  'GET /api/payments/settings': 'B\'s own Razorpay account, not A\'s',
  'PUT /api/payments/settings': 'connects B\'s account only',
  'DELETE /api/payments/settings': 'disconnects B\'s account only',
  'GET /api/payments/options': 'B\'s own account decides',
  'GET /api/payments': 'list holds none of A\'s payments, even naming A\'s member',
  'POST /api/payments/checkout': 'orders on B\'s account only (payments.test.ts covers the rest)',
  'POST /api/payments/confirm': '404 for A\'s order',
  'POST /api/payments/autopay': 'subscribes on B\'s account only (autopay.test.ts covers the rest)',
  'POST /api/payments/autopay/confirm': '404 for A\'s subscription',
  'DELETE /api/payments/autopay': '404 for A\'s member',
  'POST /api/payments/:id/refund': '404 for A\'s payment',
  'GET /api/notifications': 'B\'s own messages only',
  'GET /api/studio/domains': 'B\'s own domains only',
  'POST /api/studio/domains': 'refuses a domain A uses (domains.test.ts); adds to B only',
  'POST /api/studio/domains/:domain/verify': '404 for A\'s domain',
  'DELETE /api/studio/domains/:domain': '404 for A\'s domain, which stays',
  'GET /api/public/hosts/:host': 'names the studio of its own host only, no tenant data (domains.test.ts)',
  'GET /api/public/tls-check': 'yes or no for a host, no tenant data (domains.test.ts)',
  'PUT /api/setup': 'saves B\'s checklist only',
  'GET /api/auth/me': 'session: answers for the session\'s own tenant (session-tenant.test.ts)',
  'POST /api/auth/logout': 'session: ends the session in its own tenant (session-tenant.test.ts)',
  'GET /api/classes/bookings/me': 'holds only the member\'s own bookings',
  'GET /api/classes/waitlist/me': 'holds only the member\'s own waitlist entries',
  'GET /api/classes/cancelled/me': 'holds only the member\'s own places in cancelled classes',
  'GET /api/classes/:id/waitlist': '404 for A\'s class',
  'POST /api/classes/:id/waitlist': '404 for A\'s class',
  'DELETE /api/classes/:id/waitlist': '404 for A\'s class',
  'POST /api/classes/:id/book': '404 for A\'s class',
  'POST /api/classes/:id/cancel': '404 for A\'s class',
  'GET /api/schedule': 'plan holds none of A\'s classes, rooms, instructors, requests, or locations',
  'POST /api/schedule/classes': 'creates in B only; A\'s location, room, and instructor are unknown there',
  'PUT /api/schedule/classes/:id': '404 for A\'s class',
  'PATCH /api/schedule/classes/:id/status': '404 for A\'s class',
  'POST /api/schedule/rooms': 'creates in B only; A\'s location is unknown there',
  'PUT /api/schedule/rooms/:id': '404 for A\'s room',
  'POST /api/schedule/instructors': 'creates in B only',
  'PUT /api/schedule/instructors/:id': '404 for A\'s instructor',
  'POST /api/schedule/substitutions': '404 for A\'s class',
  'PATCH /api/schedule/substitutions/:id': '404 for A\'s request',
  'GET /api/facility/tickets': 'list holds none of A\'s tickets',
  'GET /api/facility/summary': 'counts only B\'s assets and tickets',
  'POST /api/facility/tickets': '404 for A\'s asset',
  'PATCH /api/facility/tickets/:id/status': '404 for A\'s ticket',
  'POST /api/facility/assets/:id/report': '404 for A\'s asset',
  'GET /api/facility/assets': 'facility depth: B sees none of A\'s assets',
  'POST /api/facility/assets': 'facility depth: 400 at A\'s location',
  'PUT /api/facility/assets/:id': 'facility depth: 404 for A\'s asset',
  'GET /api/facility/schedules': 'facility depth: B sees none of A\'s schedules',
  'POST /api/facility/schedules': 'facility depth: 404 for A\'s asset',
  'PUT /api/facility/schedules/:id': 'facility depth: 404 for A\'s schedule',
  'POST /api/facility/schedules/:id/complete': 'facility depth: 404 for A\'s schedule',
  'GET /api/facility/hygiene': 'facility depth: B sees none of A\'s areas and cleans',
  'POST /api/facility/hygiene/areas': 'facility depth: 400 at A\'s location',
  'PUT /api/facility/hygiene/areas/:id': 'facility depth: 404 for A\'s area',
  'POST /api/facility/hygiene/logs': 'facility depth: 404 for A\'s area',
  'GET /api/orientations/me': 'holds only the member\'s own requests',
  'POST /api/orientations': 'creates for the member\'s own tenant',
  'DELETE /api/orientations/:id': '404 for A\'s request',
  'GET /api/orientations': 'list holds none of A\'s requests',
  'PATCH /api/orientations/:id/status': '404 for A\'s request',
  'GET /api/orientations/slots': 'B\'s own times only',
  'GET /api/wallet/options': 'server settings only, no tenant data',
  'GET /api/wallet/apple': 'issues for the member\'s own studio only (wallet.test.ts)',
  'POST /api/wallet/google': 'issues for the member\'s own studio only (wallet.test.ts)',
  'DELETE /api/wallet/members/:id': '404 for A\'s member, whose passes stay',
  'POST /api/orientations/slots': 'offers the time in B only; refuses A\'s location',
  'DELETE /api/orientations/slots/:id': '404 for A\'s time, which stays',
  'GET /api/orientations/slots/open': 'B\'s own free times only',
  'POST /api/orientations/slots/:id/book': '404 for A\'s time',
  'GET /api/network/partners/:id/waiver': '404 for an agreement that is not the member\'s studio\'s (network.test.ts)',
  'POST /api/network/partners/:id/waiver': 'stored at the partner the member\'s own agreement names only (network.test.ts)',
  'GET /api/access/pass': 'issues for the member\'s own tenant',
  'POST /api/access/verify': 'refuses A\'s pass: it is signed with A\'s key (403, as for any invalid pass)',
  'PUT /api/branding': 'changes B\'s branding only',
  'PUT /api/studio': 'changes B\'s studio only',
  'GET /api/support/diagnostics': 'counts B\'s records only',
  'GET /api/support/export': 'exports B\'s records only',
  'POST /api/public/t/:slug/auth/login': 'session: signs in to the URL\'s tenant (session-tenant.test.ts)',
  'GET /api/public/t/:slug/invites/:token': 'B\'s address: 404 for A\'s invitation link',
  'POST /api/public/t/:slug/invites/:token/accept': 'B\'s address: 404 for A\'s invitation link, which still works at A',
  'GET /api/public/t/:slug/branding': 'B\'s address: B\'s branding, not A\'s',
  'GET /api/public/t/:slug/studio': 'B\'s address: B\'s studio, not A\'s',
  'GET /api/public/t/:slug/classes': 'B\'s address: none of A\'s classes',
  'GET /api/public/t/:slug/facility/assets': 'B\'s address: none of A\'s assets',
  'GET /api/public/t/:slug/enrollments/plans': 'B\'s address: B\'s plans and prices, not A\'s',
  'GET /api/public/t/:slug/enrollments/waiver': 'B\'s address: B\'s waiver, not A\'s',
  'POST /api/public/t/:slug/enrollments': 'enrolls into the URL\'s tenant only (public-endpoints.test.ts)',
  'POST /api/public/t/:slug/payments/razorpay/webhook': 'B\'s address with A\'s order changes nothing of A\'s',
  'GET /api/public/t/:slug/referrals/:code': 'loyalty: A\'s code is not valid at B',
  'GET /api/loyalty/me': 'loyalty: B\'s member sees only their own points',
  'GET /api/network/me': 'network: B\'s member sees only B\'s locations and agreements',
  'GET /api/network/rules': 'network: B sees none of A\'s rules',
  'POST /api/network/rules': 'network: 400 for A\'s locations',
  'PUT /api/network/rules/:id': 'network: 404 for A\'s rule',
  'PUT /api/network/members/:id/home': 'network: 404 for A\'s member',
  'GET /api/network/visits': 'network: B sees none of A\'s ledger',
  'GET /api/network/agreements': 'network: B sees none of A\'s agreements with others',
  'POST /api/network/agreements': 'network: an agreement is between two studios by design; both must agree (network.test.ts)',
  'POST /api/network/agreements/:id/accept': 'network: 404 for A\'s agreement',
  'PUT /api/network/agreements/:id/terms': 'network: 404 for A\'s agreement',
  'POST /api/network/agreements/:id/end': 'network: 404 for A\'s agreement',
  'GET /api/offerings/me': 'offerings: B\'s member sees only their own',
  'GET /api/offerings/members/:id': 'offerings: 404 for A\'s member',
  'GET /api/offerings/policy': 'offerings: each tenant keeps its own policy',
  'PUT /api/offerings/policy': 'offerings: B\'s change leaves A\'s policy',
  'GET /api/offerings/recovery': 'offerings: B sees none of A\'s services',
  'POST /api/offerings/recovery': 'offerings: 400 at A\'s location',
  'PUT /api/offerings/recovery/:id': 'offerings: 404 for A\'s service',
  'GET /api/offerings/recovery/:id/slots': 'offerings: 404 for A\'s service',
  'POST /api/offerings/recovery/:id/book': 'offerings: 404 for A\'s service',
  'GET /api/offerings/recovery/bookings': 'offerings: B sees none of A\'s bookings',
  'POST /api/offerings/recovery/bookings/:id/cancel': 'offerings: 404 for A\'s booking',
  'PATCH /api/offerings/recovery/bookings/:id': 'offerings: 404 for A\'s booking',
  'POST /api/offerings/pt/credits': 'offerings: 404 for A\'s member',
  'POST /api/offerings/pt/sessions': 'offerings: 404 for A\'s member',
  'GET /api/offerings/pt/sessions': 'offerings: B sees none of A\'s sessions',
  'POST /api/offerings/pt/sessions/:id/cancel': 'offerings: 404 for A\'s session',
  'PATCH /api/offerings/pt/sessions/:id': 'offerings: 404 for A\'s session',
  'GET /api/loyalty/perks': 'loyalty: B sees none of A\'s perks',
  'POST /api/loyalty/perks': 'loyalty: adds to B\'s catalog only (loyalty.test.ts)',
  'PUT /api/loyalty/perks/:id': 'loyalty: 404 for A\'s perk',
  'POST /api/loyalty/perks/:id/redeem': 'loyalty: 404 for A\'s perk',
  'POST /api/loyalty/coupons/check': 'loyalty: 404 for A\'s coupon code',
  'GET /api/loyalty/members/:id': 'loyalty: 404 for A\'s member',
  'POST /api/loyalty/members/:id/adjust': 'loyalty: 404 for A\'s member',
  'POST /api/platform/auth/login': 'platform: the vendor\'s accounts, no tenant data (platform-auth.test.ts)',
  'GET /api/platform/auth/me': 'platform: refuses tenant sessions; answers for the platform account (platform-auth.test.ts)',
  'POST /api/platform/auth/logout': 'platform: refuses tenant sessions; ends the platform session (platform-auth.test.ts)',
  'POST /api/platform/auth/password': 'platform: refuses tenant sessions; changes the platform account (platform-auth.test.ts)',
  'GET /api/locations': 'list holds none of A\'s locations',
  'POST /api/locations': 'creates in B only',
  'PATCH /api/locations/:id': '404 for A\'s location',
  'GET /api/plan': 'answers for the caller\'s own tenant only (plans.test.ts)',
  'GET /api/platform/plans': 'platform: refuses tenant sessions; plan definitions only (plans.test.ts)',
  'PUT /api/platform/plans/:code': 'platform: refuses tenant sessions; plan definitions only (plans.test.ts)',
  'GET /api/platform/tenants': 'platform: refuses tenant sessions; tenant metadata and counts only (plans.test.ts)',
  'GET /api/platform/tenants/:id': 'platform: refuses tenant sessions; tenant metadata and counts only (plans.test.ts)',
  'GET /api/platform/tenants/:id/metrics': 'platform admins only: request counts and usage, no tenant records (rate-limits.test.ts)',
  'PUT /api/platform/tenants/:id/plan': 'platform: refuses tenant sessions; tenant metadata and counts only (plans.test.ts)',
  'PUT /api/platform/tenants/:id/limits': 'platform: refuses tenant sessions; tenant metadata and counts only (plans.test.ts)',
  'POST /api/platform/tenants': 'platform: refuses tenant sessions; creates a new tenant only (onboarding.test.ts)',
  'POST /api/platform/tenants/:id/suspend': 'platform: refuses tenant sessions; tenant status only (lifecycle.test.ts)',
  'POST /api/platform/tenants/:id/reactivate': 'platform: refuses tenant sessions; tenant status only (lifecycle.test.ts)',
  'POST /api/platform/tenants/:id/offboard': 'platform: refuses tenant sessions; tenant status only (lifecycle.test.ts)',
  'POST /api/platform/tenants/:id/delete': 'platform: refuses tenant sessions; tenant status only (lifecycle.test.ts)',
  'GET /api/platform/tenants/:id/export': 'platform: refuses tenant sessions; the named offboarding tenant\'s data only (lifecycle.test.ts)',
  'GET /api/platform/diagnostics': 'platform: refuses tenant sessions; counts and job status only, no tenant data (platform-diagnostics.test.ts)',
  'GET /api/platform/demos/templates': 'platform: refuses tenant sessions; template definitions only (demos.test.ts)',
  'GET /api/platform/demos': 'platform: refuses tenant sessions; demo metadata and counts only (demos.test.ts)',
  'POST /api/platform/demos': 'platform: refuses tenant sessions; creates a new demo tenant only (demos.test.ts)',
  'POST /api/platform/demos/:id/extend': 'platform: refuses tenant sessions and non-demo tenants (demos.test.ts)',
  'POST /api/platform/demos/:id/reset': 'platform: refuses non-demo tenants; resets the named demo only (demos.test.ts)',
  'POST /api/platform/demos/:id/credentials': 'platform: refuses non-demo tenants; the named demo\'s accounts only (demos.test.ts)',
  'DELETE /api/platform/demos/:id': 'platform: refuses non-demo tenants; removes the named demo only (demos.test.ts)',
  'GET /api/platform/users': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'POST /api/platform/users': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'POST /api/platform/users/:id/disable': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'POST /api/platform/users/:id/enable': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'PUT /api/platform/users/:id/role': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'POST /api/platform/users/:id/reset-password': 'platform: refuses tenant sessions; the vendor\'s accounts only (platform-users.test.ts)',
  'GET /api/platform/audit': 'platform: refuses tenant sessions; ids and settings only, no member data (platform-auth.test.ts)'
};

let server: InProcessServer;
let repos: Repositories;
let tenantB: TenantContext;

// Tenant A (default): its admin, a staff account, an active member with a booking, a pass, and an orientation
// request, and a maintenance ticket.
let aAdmin: ApiClient;
let aStaff: { id: string; email: string; client: ApiClient };
let aMember: EnrolledMember;
let aOrientationId: string;
let aTicketId: string;
let aPassToken: string;
let aSubstitutionId: string;
const A_CLASS = 'CLS-3';
const A_ASSET = 'AST-1001';

// Tenant B: its admin, staff, and an active member, and a studio with one class and one asset.
let bAdmin: ApiClient;
let bStaff: ApiClient;
let bMember: ApiClient;
let bMemberId: string;

async function signInAtB(email: string, password: string): Promise<ApiClient> {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post(`${B}/auth/login`, { email, password });
  expect(response.status, response.text).toBe(200);
  return client;
}

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;

  aAdmin = await signInAdmin(server);
  aStaff = await createStaff(server, aAdmin);
  aMember = await activeMember(server, aAdmin);
  expect((await aMember.client.post(`/api/classes/${A_CLASS}/book`)).status).toBe(200);
  aOrientationId = (await aMember.client.post('/api/orientations', { preferredDate: '2099-01-01', preferredTime: '10:00' })).body.data.id;
  aTicketId = (await aStaff.client.post('/api/facility/tickets', { assetId: A_ASSET, issueType: 'Noise', description: 'Squeaks' })).body.data.id;
  aPassToken = (await aMember.client.get('/api/access/pass')).body.data.token;

  // The seeded class CLS-3 meets on Mondays; 2099-01-05 is one.
  const requested = await aStaff.client.post('/api/schedule/substitutions', { classId: A_CLASS, date: '2099-01-05' });
  expect(requested.status, requested.text).toBe(201);
  aSubstitutionId = requested.body.data.id;

  await repos.tenants.insert(tenantRecord(TENANT_B, 'tenant-b', { name: 'Tenant B' }));
  tenantB = systemContext('test', TENANT_B);
  const locationId = await unitOfWork().run(tenantB, (tx) => saveStudio(tenantB, { ...seedStudio, name: 'Tenant B Studio' }, tx));
  await repos.classes.insertMany(tenantB, [{ ...seedStudio.classes[0], id: 'CLS-B1', locationId }]);
  await repos.facilityAssets.insertMany(tenantB, [{ ...(seedStudio.facilityAssets as FacilityAsset[])[0], id: 'AST-B1', tagCode: 'B-1', locationId }]);
  await repos.users.insert(tenantB, {
    id: 'USR-B-ADMIN', email: B_ADMIN.email, passwordHash: await hashPassword(B_ADMIN.password), role: 'admin',
    memberId: null, studioId: 'apex-main', createdAt: new Date().toISOString(), active: true
  });
  bAdmin = await signInAtB(B_ADMIN.email, B_ADMIN.password);
  const bStaffEmail = uniqueEmail('b-staff');
  expect((await bAdmin.post('/api/auth/users', { email: bStaffEmail, password: STAFF_PASSWORD, role: 'staff' })).status).toBe(201);
  bStaff = await signInAtB(bStaffEmail, STAFF_PASSWORD);
  bMember = new ApiClient(server.baseUrl);
  const enrolled = await bMember.post(`${B}/enrollments`, enrollmentBody());
  expect(enrolled.status, enrolled.text).toBe(201);
  bMemberId = enrolled.body.data.memberId;
  expect((await bAdmin.post(`/api/members/${bMemberId}/activate`, { offlinePaymentConfirmed: true })).status).toBe(200);
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('route coverage', () => {
  it('has an isolation entry for every route the API mounts, and none for routes that are gone', async () => {
    // The mounts as server.ts declares them, so a new router is found without editing this suite.
    const source = fs.readFileSync(path.resolve(HERE, '../../src/server.ts'), 'utf-8');
    const files = new Map([...source.matchAll(/import (\w+) from '\.\/routes\/(\w+)\.js'/g)].map(([, name, file]) => [name, file]));
    const routers = import.meta.glob<{ default: Router }>('../../src/routes/*.ts', { eager: true });
    const mounted: string[] = [];
    for (const [, mount, name] of source.matchAll(/app\.use\('([^']+)', (\w+)\)/g)) {
      const file = files.get(name);
      if (!file) continue;
      const module = routers[`../../src/routes/${file}.ts`];
      expect(module, `router ${file}`).toBeDefined();
      const router = module.default;
      for (const layer of router.stack) {
        if (!layer.route) continue;
        const routePath = layer.route.path === '/' ? '' : layer.route.path;
        for (const method of Object.keys((layer.route as unknown as { methods: Record<string, boolean> }).methods)) {
          mounted.push(`${method.toUpperCase()} ${mount}${routePath}`);
        }
      }
    }
    expect(mounted.length).toBeGreaterThan(60);
    expect(mounted.sort()).toEqual(Object.keys(ROUTES).sort());
  });
});

/** The ids of tenant A's members, accounts, and requests, read straight from A. */
async function aIds() {
  const ctx = server.ctx;
  return {
    members: new Set((await repos.members.list(ctx)).map((member) => member.id)),
    users: new Set((await repos.users.list(ctx)).map((user) => user.id)),
    orientations: new Set((await repos.orientationRequests.list(ctx)).map((request) => request.id)),
    classes: new Set((await repos.classes.list(ctx)).map((cls) => cls.id)),
    assets: new Set((await repos.facilityAssets.list(ctx)).map((asset) => asset.id)),
    tickets: new Set((await repos.maintenanceTickets.list(ctx)).map((ticket) => ticket.id)),
    locations: new Set((await repos.locations.list(ctx)).map((location) => location.id))
  };
}

let offeringRuns = 0;
const noneOf = (found: Array<{ id: string }>, forbidden: Set<string>) => found.filter((record) => forbidden.has(record.id));

function isolationCases(): void {
  it('lists none of A\'s records to B\'s staff and members', async () => {
    const a = await aIds();
    expect(noneOf((await bAdmin.get('/api/members')).body.data, a.members)).toEqual([]);
    expect(noneOf((await bAdmin.get('/api/auth/users')).body.data, a.users)).toEqual([]);
    expect(noneOf((await bStaff.get('/api/orientations')).body.data, a.orientations)).toEqual([]);
    const bLocations = (await bStaff.get('/api/locations')).body.data;
    expect(bLocations).toHaveLength(1);
    expect(noneOf(bLocations, a.locations)).toEqual([]);
    // B's own counts, which differ from A's.
    expect((await bAdmin.get('/api/plan')).body.data.usage).toMatchObject({ locations: 1, members: await repos.members.count(tenantB) });
    expect(await repos.members.count(tenantB)).toBeLessThan(a.members.size);
    expect((await bMember.get('/api/orientations/me')).body.data.every((request: { memberId: string }) => request.memberId === bMemberId)).toBe(true);
    expect((await bMember.get('/api/classes/bookings/me')).body.data).toEqual([]);
    expect((await bMember.get('/api/classes/waitlist/me')).body.data).toEqual([]);
    for (const [route, forbidden] of [['/classes', a.classes], ['/facility/assets', a.assets]] as const) {
      expect(noneOf((await bMember.get(`${B}${route}`)).body.data, forbidden), route).toEqual([]);
    }
    expect(noneOf((await bStaff.get('/api/facility/tickets')).body.data, a.tickets)).toEqual([]);
    const bTickets = await repos.maintenanceTickets.count(tenantB);
    const summary = (await bStaff.get('/api/facility/summary')).body.data;
    expect(summary.totalAssets).toBe(await repos.facilityAssets.count(tenantB));
    expect(summary.openTickets).toBeLessThanOrEqual(bTickets);
    expect((await new ApiClient(server.baseUrl).get(`${B}/studio`)).body.data.name).toBe('Tenant B Studio');
  });

  it('answers 404 to B\'s admin for every request that names A\'s member', async () => {
    const id = aMember.memberId;
    const requests: Array<[string, string, unknown?]> = [
      ['GET', `/api/members/${id}`],
      ['PUT', `/api/members/${id}`, { phone: '555-0000' }],
      ['PATCH', `/api/members/${id}/duplicate-review`, { status: 'reviewed' }],
      ['POST', `/api/members/${id}/freeze`, {}],
      ['POST', `/api/members/${id}/resume`, {}],
      ['POST', `/api/members/${id}/upgrade`, {}],
      ['POST', `/api/members/${id}/downgrade`, {}],
      ['POST', `/api/members/${id}/cancel-plan-change`, {}],
      ['POST', `/api/members/${id}/cancel`, {}],
      ['POST', `/api/members/${id}/activate`, { offlinePaymentConfirmed: true }],
      ['POST', `/api/members/${id}/renew`, { offlinePaymentConfirmed: true, months: 1 }],
      ['POST', `/api/members/${id}/check-in`, {}],
      ['DELETE', `/api/members/${id}`]
    ];
    for (const [method, route, body] of requests) {
      const response = await bAdmin.request(method, route, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(404);
    }
    expect(await repos.members.findById(server.ctx, id)).toMatchObject({ id });
  });

  it('answers 404 to B\'s users for A\'s staff account, classes, assets, tickets, and requests', async () => {
    const [aLocation] = await repos.locations.list(server.ctx);
    const cases: Array<[ApiClient, string, string, unknown?]> = [
      [bAdmin, 'PATCH', `/api/auth/users/${aStaff.id}`, { active: false }],
      [bAdmin, 'PATCH', `/api/locations/${aLocation.id}`, { name: 'Taken by B' }],
      [bStaff, 'GET', `/api/classes/${A_CLASS}/waitlist`],
      [bMember, 'POST', `/api/classes/${A_CLASS}/waitlist`],
      [bMember, 'DELETE', `/api/classes/${A_CLASS}/waitlist`],
      [bMember, 'POST', `/api/classes/${A_CLASS}/book`],
      [bMember, 'POST', `/api/classes/${A_CLASS}/cancel`],
      [bStaff, 'POST', '/api/facility/tickets', { assetId: A_ASSET, issueType: 'Noise', description: 'From B' }],
      [bStaff, 'PATCH', `/api/facility/tickets/${aTicketId}/status`, { status: 'Closed' }],
      [bMember, 'POST', `/api/facility/assets/${A_ASSET}/report`, { issueType: 'Noise', description: 'From B' }],
      [bStaff, 'PATCH', `/api/orientations/${aOrientationId}/status`, { status: 'confirmed' }],
      [bMember, 'DELETE', `/api/orientations/${aOrientationId}`],
      [bStaff, 'DELETE', `/api/wallet/members/${aMember.memberId}`]
    ];
    for (const [client, method, route, body] of cases) {
      const response = await client.request(method, route, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(404);
    }
    expect((await repos.users.findById(server.ctx, aStaff.id))!.active).toBe(true);
    expect(await repos.locations.list(server.ctx)).toEqual([aLocation]);
    expect((await repos.maintenanceTickets.findById(server.ctx, aTicketId))!.status).toBe('Open');
    expect((await repos.orientationRequests.findPending(server.ctx, aOrientationId))).not.toBeNull();
    expect(await repos.classBookings.findForMember(server.ctx, aMember.memberId, A_CLASS)).not.toBeNull();
  });

  it('keeps the network apart: B neither sees nor changes A\'s rules, ledger, agreements, and home locations', async () => {
    const [aMain] = await repos.locations.list(server.ctx);
    const aSecond = `LOC-ISO-${Math.random().toString(36).slice(2, 8)}`;
    await repos.locations.insert(server.ctx, { ...aMain, id: aSecond, name: 'A second', createdAt: '2999-01-01T00:00:00.000Z' });
    // B can change rules and agreements on its plan, so what stops it is only that the records are A's.
    await setPlan(server, { planCode: 'GROWTH', slug: 'tenant-b' });
    const open = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };
    const rule = { id: `RMR-ISO-${Math.random()}`, fromLocationId: aMain.id, toLocationId: aSecond, ...open, active: true, createdAt: new Date().toISOString() };
    await repos.roamingRules.insert(server.ctx, rule);
    const visit = {
      id: `NVS-ISO-${Math.random()}`, kind: 'location' as const, memberId: aMember.memberId, memberRef: null, homeLocationId: aMain.id, visitedLocationId: aSecond,
      agreementId: null, partnerName: null, feeCents: 0, month: new Date().toISOString().slice(0, 7), at: new Date().toISOString()
    };
    await repos.networkVisits.insert(server.ctx, visit);
    const agreement = {
      id: `AGR-ISO-${Math.random()}`, pairId: 'PAIR-ISO', partnerTenantId: `00000000-0000-4000-8000-${Date.now().toString().padStart(12, '0').slice(-12)}`,
      partnerName: 'Elsewhere',
      status: 'awaiting-us' as const, ourTerms: null, partnerTerms: open, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    await repos.networkAgreements.insert(server.ctx, agreement);

    expect(noneOf((await bStaff.get('/api/network/rules')).body.data, new Set([rule.id]))).toEqual([]);
    expect(noneOf((await bStaff.get('/api/network/visits')).body.data.visits, new Set([visit.id]))).toEqual([]);
    expect(noneOf((await bStaff.get('/api/network/agreements')).body.data, new Set([agreement.id]))).toEqual([]);
    const mine = (await bMember.get('/api/network/me')).body.data;
    expect(mine.places.map((place: { id: string }) => place.id)).not.toContain(aSecond);
    expect(mine.homeLocationId).not.toBe(aMain.id);

    const cases: Array<[ApiClient, number, string, string, unknown?]> = [
      [bAdmin, 400, 'POST', '/rules', { fromLocationId: aMain.id, toLocationId: aSecond, ...open }],
      [bAdmin, 404, 'PUT', `/rules/${rule.id}`, open],
      [bStaff, 404, 'PUT', `/members/${aMember.memberId}/home`, { locationId: aSecond }],
      [bAdmin, 404, 'POST', `/agreements/${agreement.id}/accept`, { terms: open }],
      [bAdmin, 404, 'PUT', `/agreements/${agreement.id}/terms`, { terms: open }],
      [bAdmin, 404, 'POST', `/agreements/${agreement.id}/end`]
    ];
    for (const [client, status, method, route, body] of cases) {
      const response = await client.request(method, `/api/network${route}`, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(status);
    }
    expect(await repos.roamingRules.findById(server.ctx, rule.id)).toEqual(rule);
    expect((await repos.networkAgreements.findById(server.ctx, agreement.id))!.status).toBe('awaiting-us');
    expect((await repos.members.findById(server.ctx, aMember.memberId))!.homeLocationId).toBeUndefined();
    await repos.networkAgreements.delete(server.ctx, agreement.id);
    await repos.networkVisits.delete(server.ctx, visit.id);
    await repos.roamingRules.delete(server.ctx, rule.id);
    await server.sql('DELETE FROM locations WHERE id = $1', [aSecond]);
    await setPlan(server, { planCode: 'STARTER', slug: 'tenant-b' });
  });

  it('keeps offerings apart: B neither sees nor changes A\'s recovery services, bookings, credits, and sessions', async () => {
    const [aLocation] = await repos.locations.list(server.ctx);
    const caps = { Basic: null, Silver: null, Gold: null, Platinum: null, VIP: null };
    const service = (await aStaff.client.post('/api/offerings/recovery', {
      name: `A sauna ${Math.random()}`, slotMinutes: 30, units: 2, opensAt: '00:00', closesAt: '23:30', monthlyCaps: caps
    })).body.data;
    // Each run of these cases books another day.
    offeringRuns += 1;
    const tomorrow = new Date(Date.now() + (1 + offeringRuns) * 86_400_000).toISOString().slice(0, 10);
    const booking = await aMember.client.post(`/api/offerings/recovery/${service.id}/book`, { date: tomorrow, startTime: '10:00' });
    expect(booking.status, booking.text).toBe(201);
    const instructor = (await aStaff.client.get('/api/schedule')).body.data.instructors.find((one: { active: boolean }) => one.active);
    expect((await aStaff.client.post('/api/offerings/pt/credits', { memberId: aMember.memberId, credits: 1, expiresInDays: null, note: 'A pack' })).status).toBe(201);
    const session = await aStaff.client.post('/api/offerings/pt/sessions', {
      memberId: aMember.memberId, instructorId: instructor.id, date: tomorrow, startTime: '05:00', durationMinutes: 60
    });
    expect(session.status, session.text).toBe(201);
    const policy = (await aAdmin.get('/api/offerings/policy')).body.data;

    expect(noneOf((await bStaff.get('/api/offerings/recovery')).body.data, new Set([service.id]))).toEqual([]);
    expect(noneOf((await bStaff.get(`/api/offerings/recovery/bookings?date=${tomorrow}`)).body.data, new Set([booking.body.data.id]))).toEqual([]);
    expect(noneOf((await bStaff.get('/api/offerings/pt/sessions')).body.data, new Set([session.body.data.id]))).toEqual([]);
    expect((await bMember.get('/api/offerings/me')).body.data.memberId).toBe(bMemberId);
    expect((await bAdmin.put('/api/offerings/policy', { cancelCutoffHours: 1, noShowLimit: 9, windowDays: 9, blockDays: 9 })).status).toBe(200);
    expect((await aAdmin.get('/api/offerings/policy')).body.data).toEqual(policy);

    const details = { name: 'B', slotMinutes: 30, units: 1, opensAt: '06:00', closesAt: '20:00', monthlyCaps: caps };
    const cases: Array<[ApiClient, number, string, string, unknown?]> = [
      [bStaff, 400, 'POST', '/recovery', { ...details, locationId: aLocation.id }],
      [bStaff, 404, 'PUT', `/recovery/${service.id}`, details],
      [bMember, 404, 'GET', `/recovery/${service.id}/slots?date=${tomorrow}`],
      [bMember, 404, 'POST', `/recovery/${service.id}/book`, { date: tomorrow, startTime: '10:00' }],
      [bStaff, 404, 'POST', `/recovery/bookings/${booking.body.data.id}/cancel`],
      [bStaff, 404, 'PATCH', `/recovery/bookings/${booking.body.data.id}`, { status: 'no-show' }],
      [bStaff, 404, 'POST', '/pt/credits', { memberId: aMember.memberId, credits: 5, expiresInDays: null, note: 'From B' }],
      [bStaff, 404, 'POST', '/pt/sessions', { memberId: aMember.memberId, instructorId: instructor.id, date: tomorrow, startTime: '08:00', durationMinutes: 60 }],
      [bStaff, 404, 'POST', `/pt/sessions/${session.body.data.id}/cancel`],
      [bStaff, 404, 'PATCH', `/pt/sessions/${session.body.data.id}`, { status: 'no-show' }],
      [bStaff, 404, 'GET', `/members/${aMember.memberId}`]
    ];
    for (const [client, status, method, route, body] of cases) {
      const response = await client.request(method, `/api/offerings${route}`, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(status);
    }
    expect((await repos.recoveryBookings.findById(server.ctx, booking.body.data.id))!.status).toBe('booked');
    expect((await repos.ptSessions.findById(server.ctx, session.body.data.id))!.status).toBe('booked');
  });

  it('keeps loyalty apart: B neither sees nor uses A\'s perks, coupons, codes, and members\' points', async () => {
    const perkId = `PRK-A-${Math.random()}`;
    await repos.perks.insert(server.ctx, {
      id: perkId, merchantName: 'A coffee', category: 'Coffee', offer: 'Free', benefit: '', pointsCost: 0, validDays: 30, limitPerMember: null,
      active: true, createdAt: new Date().toISOString()
    });
    const aCode = (await aMember.client.get('/api/loyalty/me')).body.data.referralCode;
    const coupon = (await aMember.client.post(`/api/loyalty/perks/${perkId}/redeem`)).body.data;
    expect(coupon.code).toBeDefined();

    expect((await new ApiClient(server.baseUrl).get(`${B}/referrals/${aCode}`)).body.data).toEqual({ valid: false });
    expect(noneOf((await bStaff.get('/api/loyalty/perks')).body.data, new Set([perkId]))).toEqual([]);
    expect((await bMember.get('/api/loyalty/me')).body.data.memberId).toBe(bMemberId);
    const perk = { merchantName: 'B', category: 'Coffee', offer: 'B', pointsCost: 0, validDays: 30, limitPerMember: null };
    const cases: Array<[ApiClient, string, string, unknown?]> = [
      [bAdmin, 'PUT', `/api/loyalty/perks/${perkId}`, perk],
      [bMember, 'POST', `/api/loyalty/perks/${perkId}/redeem`],
      [bStaff, 'POST', '/api/loyalty/coupons/check', { code: coupon.code }],
      [bStaff, 'GET', `/api/loyalty/members/${aMember.memberId}`],
      [bAdmin, 'POST', `/api/loyalty/members/${aMember.memberId}/adjust`, { points: 5, note: 'From B' }]
    ];
    for (const [client, method, route, body] of cases) {
      const response = await client.request(method, route, body);
      expect([404, 403], `${method} ${route}: ${response.text}`).toContain(response.status);
      if (method !== 'PUT') expect(response.status, `${method} ${route}: ${response.text}`).toBe(404);
    }
    expect((await repos.perkCoupons.findById(server.ctx, coupon.id))!.usedAt).toBeNull();
    expect((await repos.perks.findById(server.ctx, perkId))!.merchantName).toBe('A coffee');
  });

  it('keeps facility depth apart: B\'s staff neither see nor change A\'s assets, schedules, and cleaning rounds', async () => {
    const [aLocation] = await repos.locations.list(server.ctx);
    const schedule = await aStaff.client.post('/api/facility/schedules', {
      assetId: A_ASSET, title: 'A check', intervalDays: 7, checklist: ['Look'], nextDueOn: '2099-01-01'
    });
    expect(schedule.status, schedule.text).toBe(201);
    const area = (await aStaff.client.post('/api/facility/hygiene/areas', { name: `A lockers ${Math.random()}`, intervalMinutes: 60 })).body.data;
    expect((await aStaff.client.post('/api/facility/hygiene/logs', { areaId: area.id })).status).toBe(201);

    expect(noneOf((await bStaff.get('/api/facility/assets')).body.data, new Set([A_ASSET]))).toEqual([]);
    expect((await bStaff.get('/api/facility/schedules')).body.data).toEqual([]);
    expect((await bStaff.get('/api/facility/hygiene')).body.data).toEqual({ areas: [], recent: [] });
    const asset = { tagCode: 'B-NEW', category: 'Cardio', make: 'M', model: 'M', serialNumber: '', commissionDate: '2024-01-01',
      warrantyExpiration: '2030-01-01', locationZone: 'Z', locationFloor: '', hasIoT: false };
    const cases: Array<[number, string, string, unknown]> = [
      [400, 'POST', '/assets', { ...asset, locationId: aLocation.id }],
      [404, 'PUT', `/assets/${A_ASSET}`, asset],
      [404, 'POST', '/schedules', { assetId: A_ASSET, title: 'B', intervalDays: 7, checklist: ['Look'], nextDueOn: '2099-01-01' }],
      [404, 'PUT', `/schedules/${schedule.body.data.id}`, { assetId: A_ASSET, title: 'B', intervalDays: 7, checklist: ['Look'], nextDueOn: '2099-01-01' }],
      [404, 'POST', `/schedules/${schedule.body.data.id}/complete`, { checkedItems: ['Look'] }],
      [400, 'POST', '/hygiene/areas', { name: 'B', intervalMinutes: 60, locationId: aLocation.id }],
      [404, 'PUT', `/hygiene/areas/${area.id}`, { name: 'B', intervalMinutes: 60 }],
      [404, 'POST', '/hygiene/logs', { areaId: area.id }]
    ];
    for (const [status, method, route, body] of cases) {
      const response = await bStaff.request(method, `/api/facility${route}`, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(status);
    }
    expect((await repos.maintenanceSchedules.findById(server.ctx, schedule.body.data.id))!.title).toBe('A check');
    expect((await repos.hygieneAreas.findById(server.ctx, area.id))!.name).toBe(area.name);
  });

  it('keeps the class schedule apart: B\'s staff neither see, change, nor use A\'s classes, rooms, instructors, and requests', async () => {
    const plan = (await aStaff.client.get('/api/schedule')).body.data;
    const [aRoom, aInstructor, aLocation] = [plan.rooms[0], plan.instructors[0], plan.locations[0]];
    const known = new Set([...plan.classes, ...plan.rooms, ...plan.instructors, ...plan.substitutions, ...plan.locations].map(({ id }: { id: string }) => id));
    expect(known).toContain(aSubstitutionId);
    const details = { name: 'B', category: 'Yoga', intensity: 'Low', days: ['Mon'], startTime: '10:00', durationMinutes: 30, capacity: 5 };
    const cases: Array<[number, string, string, unknown]> = [
      [404, 'PUT', `/classes/${A_CLASS}`, details],
      [404, 'PATCH', `/classes/${A_CLASS}/status`, { status: 'cancelled' }],
      [404, 'PUT', `/rooms/${aRoom.id}`, { name: 'B', active: false }],
      [404, 'PUT', `/instructors/${aInstructor.id}`, { name: 'From B', specialties: [], active: false }],
      [404, 'POST', '/substitutions', { classId: A_CLASS, date: '2099-01-12' }],
      [404, 'PATCH', `/substitutions/${aSubstitutionId}`, { status: 'cancelled' }],
      // A record of A named in the body reads like one that does not exist.
      [400, 'POST', '/classes', { ...details, locationId: aLocation.id }],
      [400, 'POST', '/classes', { ...details, roomId: aRoom.id }],
      [400, 'POST', '/classes', { ...details, instructorId: aInstructor.id }],
      [400, 'POST', '/rooms', { name: 'B', locationId: aLocation.id }]
    ];
    for (const [status, method, route, body] of cases) {
      const response = await bStaff.request(method, `/api/schedule${route}`, body);
      expect(response.status, `${method} ${route}: ${response.text}`).toBe(status);
    }

    // What B creates, even with a name A uses, is B's alone.
    const created = [
      await bStaff.post('/api/schedule/rooms', { name: `${aRoom.name} ${Date.now()}` }),
      await bStaff.post('/api/schedule/instructors', { name: aInstructor.name, specialties: [] })
    ];
    for (const response of created) expect(response.status, response.text).toBe(201);
    const bPlan = (await bStaff.get('/api/schedule')).body.data;
    for (const records of Object.values(bPlan) as Array<Array<{ id: string }>>) expect(noneOf(records, known)).toEqual([]);
    expect(bPlan.rooms.length).toBeGreaterThan(0);
    const after = (await aStaff.client.get('/api/schedule')).body.data;
    expect(after).toEqual(plan);
    expect((await bMember.get('/api/classes/cancelled/me')).body.data).toEqual([]);

    const exported = (await bAdmin.get('/api/support/export')).body.data;
    for (const records of [exported.rooms, exported.instructors, exported.classSubstitutions]) expect(noneOf(records, known)).toEqual([]);
  });

  it('keeps invitations and the setup checklist apart: B neither sees, withdraws, nor uses A\'s', async () => {
    const email = uniqueEmail('invited');
    const aInvite = await aAdmin.post('/api/auth/invites', { email, role: 'staff' });
    expect(aInvite.status, aInvite.text).toBe(201);
    const { id, url } = aInvite.body.data as { id: string; url: string };
    const token = url.split('/').pop()!;
    const bInvite = await bAdmin.post('/api/auth/invites', { email, role: 'staff' });
    expect(bInvite.status, bInvite.text).toBe(201);
    expect((await bAdmin.get('/api/auth/invites')).body.data.map((invite: { id: string }) => invite.id)).toEqual([bInvite.body.data.id]);
    expect((await bAdmin.delete(`/api/auth/invites/${id}`)).status).toBe(200);
    expect((await new ApiClient(server.baseUrl).get(`${B}/invites/${token}`)).status).toBe(404);
    expect((await new ApiClient(server.baseUrl).post(`${B}/invites/${token}/accept`, { password: STAFF_PASSWORD })).status).toBe(404);
    const preview = await new ApiClient(server.baseUrl).get(`/api/public/t/${(await repos.tenants.findById(server.ctx.tenantId))!.slug}/invites/${token}`);
    expect(preview.status, preview.text).toBe(200);
    expect((await aAdmin.delete(`/api/auth/invites/${id}`)).status).toBe(200);
    expect((await bAdmin.delete(`/api/auth/invites/${bInvite.body.data.id}`)).status).toBe(200);

    expect((await bAdmin.put('/api/setup', { done: ['branding'], dismissed: true })).status).toBe(200);
    expect((await aAdmin.get('/api/setup')).body.data).toEqual({ done: [], dismissed: false });
    expect((await bAdmin.get('/api/setup')).body.data).toEqual({ done: ['branding'], dismissed: true });
    expect((await bAdmin.put('/api/setup', { done: [], dismissed: false })).status).toBe(200);
  });

  it('keeps plans, prices, the GSTIN, and the waiver apart: B\'s changes reach neither A\'s admin nor A\'s join page', async () => {
    const aSlug = (await repos.tenants.findById(server.ctx.tenantId))!.slug;
    const aPlans = (await aAdmin.get('/api/membership-plans')).body.data;
    const aWaiver = (await aAdmin.get('/api/waiver')).body.data;
    const bPlans = aPlans.plans.map((plan: { monthlyPrice: number }) => ({ ...plan, monthlyPrice: plan.monthlyPrice + 1 }));
    expect((await bAdmin.put('/api/membership-plans', { plans: bPlans, gstin: '29ABCDE1234F1Z5' })).status).toBe(200);
    expect((await bAdmin.put('/api/waiver', { text: 'Tenant B waiver. '.repeat(5) })).status).toBe(200);
    expect((await aAdmin.get('/api/membership-plans')).body.data).toEqual(aPlans);
    expect((await aAdmin.get('/api/waiver')).body.data).toEqual(aWaiver);
    expect((await bMember.get('/api/membership-plans')).body.data.gstin).toBe('29ABCDE1234F1Z5');
    const visitor = new ApiClient(server.baseUrl);
    expect((await visitor.get(`/api/public/t/${aSlug}/enrollments/plans`)).body.data[0].gst).toBeNull();
    expect((await visitor.get(`${B}/enrollments/plans`)).body.data[0]).toMatchObject({ monthlyPrice: bPlans[0].monthlyPrice, gst: { gstin: '29ABCDE1234F1Z5' } });
    expect((await visitor.get(`/api/public/t/${aSlug}/enrollments/waiver`)).body.data.version).toBe(aWaiver.version);
    expect((await visitor.get(`${B}/enrollments/waiver`)).body.data.text).toMatch(/^Tenant B waiver/);
    expect((await bAdmin.put('/api/membership-plans', { plans: aPlans.plans, gstin: null })).status).toBe(200);
  });

  it('keeps Razorpay accounts and payments apart: B never sees, confirms, or pays A\'s orders or automatic renewals', async () => {
    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString('base64');
    vi.spyOn(razorpay, 'verifyKeys').mockResolvedValue();
    vi.spyOn(razorpay, 'createOrder').mockImplementation(async (keys, order) => ({
      id: `order_${keys.keyId}_${order.receipt.replaceAll('-', '')}`, amount: order.amount, currency: 'INR', receipt: order.receipt, status: 'created'
    }));
    const keys = (keyId: string) => ({ keyId, keySecret: `${keyId}-secret`, webhookSecret: `${keyId}-hook` });
    expect((await aAdmin.put('/api/payments/settings', keys('rzp_test_TenantA01'))).status).toBe(200);
    expect((await bAdmin.get('/api/payments/settings')).body.data.connected).toBe(false);
    expect((await bMember.get('/api/payments/options')).body.data.online).toBe(false);
    expect((await bAdmin.put('/api/payments/settings', keys('rzp_test_TenantB01'))).status).toBe(200);
    expect((await aAdmin.get('/api/payments/settings')).body.data.keyId).toBe('rzp_test_TenantA01');

    const pending = await enrollMember(server);
    const aOrder = (await pending.client.post('/api/payments/checkout', { purpose: 'activation' })).body.data;
    expect(aOrder.keyId).toBe('rzp_test_TenantA01');
    expect((await bAdmin.get(`/api/payments?memberId=${pending.memberId}`)).body.data).toEqual([]);
    const signature = createHmac('sha256', 'rzp_test_TenantB01-secret').update(`${aOrder.orderId}|pay_b`).digest('hex');
    const confirmed = await bMember.post('/api/payments/confirm', { razorpayOrderId: aOrder.orderId, razorpayPaymentId: 'pay_b', razorpaySignature: signature });
    expect(confirmed.status).toBe(404);
    const event = JSON.stringify({ event: 'order.paid', payload: { payment: { entity: { id: 'pay_b', order_id: aOrder.orderId, amount: aOrder.amount } } } });
    const hook = await fetch(`${server.baseUrl}${B}/payments/razorpay/webhook`, {
      method: 'POST', body: event,
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', 'rzp_test_TenantB01-hook').update(event).digest('hex') }
    });
    expect(hook.status).toBe(200);
    expect((await repos.members.findById(server.ctx, pending.memberId))!.membership.status).toBe('pending');
    expect((await repos.memberPayments.findById(server.ctx, aOrder.paymentId))!.status).toBe('created');

    vi.spyOn(razorpay, 'createPlan').mockResolvedValue({ id: 'plan_a' });
    vi.spyOn(razorpay, 'createSubscription').mockResolvedValue({ id: 'sub_TenantA01', plan_id: 'plan_a', status: 'created', paid_count: 0 });
    vi.spyOn(razorpay, 'cancelSubscription').mockResolvedValue({ id: 'sub_TenantA01', plan_id: 'plan_a', status: 'cancelled', paid_count: 0 });
    const aAutopay = (await aMember.client.post('/api/payments/autopay', {})).body.data;
    expect(aAutopay.keyId).toBe('rzp_test_TenantA01');
    const subscriptionSignature = createHmac('sha256', 'rzp_test_TenantB01-secret').update('pay_b|sub_TenantA01').digest('hex');
    const bConfirm = await bMember.post('/api/payments/autopay/confirm', { razorpayPaymentId: 'pay_b', razorpaySubscriptionId: 'sub_TenantA01', razorpaySignature: subscriptionSignature });
    expect(bConfirm.status).toBe(404);
    expect((await bStaff.delete(`/api/payments/autopay?memberId=${aMember.memberId}`)).status).toBe(404);
    const aEndDate = (await repos.members.findById(server.ctx, aMember.memberId))!.membership.endDate;
    const charged = JSON.stringify({
      event: 'subscription.charged',
      payload: {
        subscription: { entity: { id: 'sub_TenantA01', notes: { memberId: aMember.memberId } } },
        payment: { entity: { id: 'pay_charge_b', order_id: 'order_charge_b', amount: aAutopay.amount, status: 'captured' } }
      }
    });
    await fetch(`${server.baseUrl}${B}/payments/razorpay/webhook`, {
      method: 'POST', body: charged,
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', 'rzp_test_TenantB01-hook').update(charged).digest('hex') }
    });
    const aAfter = (await repos.members.findById(server.ctx, aMember.memberId))!.membership;
    expect(aAfter.endDate).toBe(aEndDate);
    expect(aAfter.autopay?.status).toBe('created');
    expect((await aMember.client.delete('/api/payments/autopay')).status).toBe(200);
    // A's paid payment is not B's to refund, and B's refund events never touch it.
    await repos.memberPayments.save(server.ctx, { ...(await repos.memberPayments.findById(server.ctx, aOrder.paymentId))!, status: 'paid', providerPaymentId: 'pay_a_paid' });
    vi.spyOn(razorpay, 'refundPayment').mockResolvedValue({ id: 'rfnd_b', payment_id: 'pay_a_paid', amount: 100, status: 'processed' });
    expect((await bAdmin.post(`/api/payments/${aOrder.paymentId}/refund`, { reason: 'Not B\'s payment' })).status).toBe(404);
    const refundEvent = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { id: 'rfnd_b', payment_id: 'pay_a_paid', amount: 100, status: 'processed' } } } });
    await fetch(`${server.baseUrl}${B}/payments/razorpay/webhook`, {
      method: 'POST', body: refundEvent,
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', 'rzp_test_TenantB01-hook').update(refundEvent).digest('hex') }
    });
    expect((await repos.memberPayments.findById(server.ctx, aOrder.paymentId))!.refunds).toBeUndefined();
    expect(razorpay.refundPayment).not.toHaveBeenCalled();

    expect((await bAdmin.delete('/api/payments/settings')).status).toBe(200);
    expect((await aAdmin.get('/api/payments/settings')).body.data.connected).toBe(true);
    expect((await aAdmin.delete('/api/payments/settings')).status).toBe(200);
    vi.restoreAllMocks();
  });

  it('keeps each studio\'s messages to itself', async () => {
    const id = `MSG-ISOLATION-${randomBytes(4).toString('hex')}`;
    await repos.notifications.insert(server.ctx, {
      id, channel: 'email', to: 'a-member@example.test', template: 'renewal-due', subject: 'A only', status: 'sent',
      attempts: 1, memberId: aMember.memberId, createdAt: new Date().toISOString(), sendAfter: new Date().toISOString(),
      sentAt: new Date().toISOString(), error: null, body: 'A only', dedupeKey: `isolation:${id}`
    });
    expect((await aAdmin.get('/api/notifications')).body.data.messages.map(({ id }: { id: string }) => id)).toContain(id);
    expect((await bAdmin.get('/api/notifications')).body.data.messages.map(({ id }: { id: string }) => id)).not.toContain(id);
  });

  it('keeps each studio\'s orientation times to itself', async () => {
    const id = `ORS-ISOLATION-${randomBytes(4).toString('hex')}`;
    const main = (await repos.locations.list(server.ctx))[0];
    await repos.orientationSlots.insert(server.ctx, {
      id, date: '2099-01-01', time: '09:00', durationMinutes: 30, trainerName: 'A only', locationId: main.id, notes: '', createdAt: new Date().toISOString(), createdBy: 'USR-A'
    });
    try {
      expect((await aStaff.client.get('/api/orientations/slots')).body.data.map((slot: { id: string }) => slot.id)).toContain(id);
      expect((await bStaff.get('/api/orientations/slots')).body.data.map((slot: { id: string }) => slot.id)).not.toContain(id);
      expect((await bMember.get('/api/orientations/slots/open')).body.data.map((slot: { id: string }) => slot.id)).not.toContain(id);
      expect((await bMember.post(`/api/orientations/slots/${id}/book`, {})).status).toBe(404);
      expect((await bStaff.delete(`/api/orientations/slots/${id}`)).status).toBe(404);
      const offered = await bStaff.post('/api/orientations/slots', { date: '2099-01-02', time: '09:00', durationMinutes: 30, trainerName: 'B', locationId: main.id });
      expect(offered.status).toBe(400);
      expect(await repos.orientationSlots.findById(server.ctx, id)).not.toBeNull();
    } finally {
      await repos.orientationSlots.delete(server.ctx, id);
    }
  });

  it('keeps each studio\'s domains to itself', async () => {
    const domain = `a-${randomBytes(4).toString('hex')}.isolation.example`;
    await repos.domains.insert({
      domain, tenantId: server.ctx.tenantId, token: 'a', status: 'pending', createdAt: new Date().toISOString(),
      verifiedAt: null, lastCheckedAt: null, lastError: null
    });
    try {
      expect((await aAdmin.get('/api/studio/domains')).body.data.domains.map((row: { domain: string }) => row.domain)).toContain(domain);
      expect((await bAdmin.get('/api/studio/domains')).body.data.domains).toEqual([]);
      expect((await bAdmin.post(`/api/studio/domains/${domain}/verify`, {})).status).toBe(404);
      expect((await bAdmin.delete(`/api/studio/domains/${domain}`)).status).toBe(404);
      expect(await repos.domains.findByDomain(domain)).toMatchObject({ tenantId: server.ctx.tenantId, status: 'pending', lastCheckedAt: null });
    } finally {
      await repos.domains.delete(domain);
    }
  });

  it('refuses A\'s access pass to B\'s staff', async () => {
    const response = await bStaff.post('/api/access/verify', { token: aPassToken });
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Access pass is invalid');
  });

  it('keeps B\'s writes in B: accounts, enrollments, orientation requests, passes, branding, and the studio', async () => {
    const before = { branding: (await new ApiClient(server.baseUrl).get('/api/public/t/studio/branding')).body.data, studio: (await new ApiClient(server.baseUrl).get('/api/public/t/studio/studio')).body.data };
    // An email A uses can hold a separate account in B (created by the first run of these cases).
    if (!await repos.users.findByEmail(tenantB, aStaff.email)) {
      const shared = await bAdmin.post('/api/auth/users', { email: aStaff.email, password: STAFF_PASSWORD, role: 'staff' });
      expect(shared.status, shared.text).toBe(201);
      await bAdmin.patch(`/api/auth/users/${shared.body.data.id}`, { active: false });
    }
    expect((await repos.users.findByEmail(tenantB, aStaff.email))!.id).not.toBe(aStaff.id);
    expect((await repos.users.findByEmail(server.ctx, aStaff.email))!.id).toBe(aStaff.id);

    const enrolled = await bStaff.post(`${B}/enrollments`, enrollmentBody());
    // At A's address, B's staff session is refused: the address, not the session, names the tenant.
    expect((await bStaff.post('/api/public/t/studio/enrollments', enrollmentBody())).status).toBe(403);
    expect(enrolled.status, enrolled.text).toBe(201);
    expect(await repos.members.findById(server.ctx, enrolled.body.data.memberId)).toBeNull();
    expect(await repos.members.findById(tenantB, enrolled.body.data.memberId)).not.toBeNull();

    const request = await bMember.post('/api/orientations', { preferredDate: '2099-02-01', preferredTime: '11:00' });
    if (request.status === 201) {
      expect(await repos.orientationRequests.findPending(server.ctx, request.body.data.id)).toBeNull();
      expect((await bMember.delete(`/api/orientations/${request.body.data.id}`)).status).toBe(200);
    } else {
      expect(request.status).toBe(409);
    }
    expect((await bMember.get('/api/access/pass')).status).toBe(200);
    expect(await repos.accessPasses.findUnconsumed(server.ctx, bMemberId, 'x')).toBeNull();

    expect((await bAdmin.put('/api/branding', { name: 'Tenant B Brand', tagline: 'B', primaryColor: '#123ABC', theme: 'light', fontFamily: 'system', countryCode: 'DE' })).status).toBe(200);
    expect((await bAdmin.put('/api/studio', { tagline: 'Edited in B' })).status).toBe(200);
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/branding')).body.data).toEqual(before.branding);
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/studio')).body.data).toEqual(before.studio);
    expect((await new ApiClient(server.baseUrl).get(`${B}/branding`)).body.data.name).toBe('Tenant B Brand');
  });

  it('shows none of B\'s records at the default tenant\'s address', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    expect((await anonymous.get('/api/public/t/studio/classes')).body.data.map((cls: { id: string }) => cls.id)).not.toContain('CLS-B1');
    expect((await anonymous.get('/api/public/t/studio/facility/assets')).body.data.map((asset: { id: string }) => asset.id)).not.toContain('AST-B1');
    expect((await anonymous.get('/api/public/t/studio/studio')).body.data.name).not.toBe('Tenant B Studio');
  });

  it('exports and counts only B\'s records for B\'s admin', async () => {
    const a = await aIds();
    const exported = (await bAdmin.get('/api/support/export')).body.data;
    expect(noneOf(exported.members, a.members)).toEqual([]);
    expect(noneOf(exported.orientationRequests, a.orientations)).toEqual([]);
    expect(noneOf(exported.maintenanceTickets, a.tickets)).toEqual([]);
    expect(exported.classes.map((cls: { id: string }) => cls.id)).toEqual(['CLS-B1']);
    const counts = (await bAdmin.get('/api/support/diagnostics')).body.data.recordCounts;
    expect(counts.members).toBe(await repos.members.count(tenantB));
    expect(counts.classes).toBe(1);
  });
}

describe('with row-level security on', () => {
  isolationCases();
});

describe('with application filtering only (row-level security disabled)', () => {
  const setRowLevelSecurity = (on: boolean) => server.sql(`DO $$ DECLARE t text; BEGIN
    FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relrowsecurity = ${!on} AND EXISTS (
        SELECT FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname)
    LOOP EXECUTE format('ALTER TABLE %I ${on ? 'ENABLE' : 'DISABLE'} ROW LEVEL SECURITY', t); END LOOP; END $$`);

  beforeAll(async () => {
    await setRowLevelSecurity(false);
    expect(await server.sql(`SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relrowsecurity`)).toEqual([{ count: 0 }]);
  });

  afterAll(async () => {
    await setRowLevelSecurity(true);
  });

  isolationCases();
});
