// The suspension drill (#27; it replaces the expired-license drill). A platform admin suspends the studio: its admin
// and staff can read but not change, while member access, check-in, access verification, facility safety work, and
// member self-service go on. Reactivation lifts the restriction at once.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlatformTenant } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { activeMember, createStaff, enrollMember, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { PLATFORM_ADMIN, startServer, type TestServer } from '../helpers/server.js';

const SUSPENDED = 'Your studio’s account is suspended, so changes are unavailable. Contact your provider.';

describe('a suspended studio', () => {
  let server: TestServer;
  let platform: ApiClient;
  let tenantPath: string;
  let admin: ApiClient;
  let staff: ApiClient;
  let member: EnrolledMember;
  let pending: EnrolledMember;

  beforeAll(async () => {
    server = await startServer();
    platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
    const tenants: PlatformTenant[] = (await platform.get('/api/platform/tenants')).body.data;
    tenantPath = `/api/platform/tenants/${tenants.find((tenant) => tenant.slug === 'studio')!.id}`;
    admin = await signInAdmin(server);
    staff = (await createStaff(server, admin)).client;
    member = await activeMember(server, admin);
    pending = await enrollMember(server);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('is suspended by a platform admin, and its session answers say so', async () => {
    const suspended = await platform.post(`${tenantPath}/suspend`);
    expect(suspended.status, suspended.text).toBe(200);
    expect(suspended.body.data).toMatchObject({ status: 'suspended', statusChangedAt: expect.any(String), deletableAfter: null });
    expect((await admin.get('/api/auth/me')).body.data.tenantStatus).toBe('suspended');
  });

  // `:pending` and `:member` are replaced with the IDs created in beforeAll.
  const deniedWrites: Array<[label: string, as: 'admin' | 'staff', method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown]> = [
    ['activate a membership', 'admin', 'POST', '/api/members/:pending/activate', { offlinePaymentConfirmed: true }],
    ['edit a member', 'admin', 'PUT', '/api/members/:member', { phone: '5550000000' }],
    ['delete a member', 'admin', 'DELETE', '/api/members/:member'],
    ['create a staff account', 'admin', 'POST', '/api/auth/users', { email: 'blocked@suite.test', password: 'suite-staff-password-1', role: 'staff' }],
    ['invite someone', 'admin', 'POST', '/api/auth/invites', { email: 'blocked@suite.test', role: 'staff' }],
    ['edit the studio', 'admin', 'PUT', '/api/studio', { tagline: 'Blocked' }],
    ['change branding', 'admin', 'PUT', '/api/branding', { studioName: 'Blocked' }],
    ['reset demo data', 'admin', 'POST', '/api/seed/reset'],
    ['activate a membership as staff', 'staff', 'POST', '/api/members/:pending/activate', { offlinePaymentConfirmed: true }],
    ['enroll someone at the front desk', 'staff', 'POST', '/api/public/t/studio/enrollments', {}]
  ];

  it.each(deniedWrites)('denies an attempt to %s', async (_label, as, method, path, body) => {
    const resolved = path.replace(':pending', pending.memberId).replace(':member', member.memberId);
    const response = await (as === 'admin' ? admin : staff).request(method, resolved, body);
    expect(response.status, response.text).toBe(403);
    expect(response.body.error).toBe(SUSPENDED);
  });

  it('left the data unchanged', async () => {
    const pendingRecord = await admin.get(`/api/members/${pending.memberId}`);
    expect(pendingRecord.body.data.membership.status).toBe('pending');
    expect((await admin.get(`/api/members/${member.memberId}`)).status).toBe(200);
  });

  it('still lets the admin and staff read', async () => {
    expect((await admin.get('/api/members')).status).toBe(200);
    expect((await admin.get('/api/support/export')).status).toBe(200);
    expect((await staff.get('/api/members')).status).toBe(200);
  });

  it('still allows staff check-in', async () => {
    const response = await staff.post(`/api/members/${member.memberId}/check-in`, {});
    expect(response.status, response.text).toBe(200);
  });

  it('still allows QR access: the member gets a pass and staff verify it', async () => {
    const pass = await member.client.get('/api/access/pass');
    expect(pass.status).toBe(200);
    const verified = await staff.post('/api/access/verify', { token: pass.body.data.token });
    expect(verified.status, verified.text).toBe(200);
    expect(verified.body.data).toMatchObject({ accessGranted: true, memberId: member.memberId });
  });

  it('still allows facility safety work', async () => {
    const ticket = await admin.post('/api/facility/tickets', { assetId: 'AST-1001', issueType: 'Belt', description: 'Slipping' });
    expect(ticket.status, ticket.text).toBe(201);
    const update = await admin.patch(`/api/facility/tickets/${ticket.body.data.id}/status`, { status: 'Resolved' });
    expect(update.status).toBe(200);
  });

  it('keeps member self-service and new sign-ups working', async () => {
    expect((await member.client.post('/api/classes/CLS-3/book')).status).toBe(200);
    expect((await member.client.put(`/api/members/${member.memberId}`, { phone: '5551112222' })).status).toBe(200);
    await enrollMember(server);
  });

  it('still lets staff sign in and out', async () => {
    const other = await signInAdmin(server);
    expect((await other.post('/api/auth/logout')).status).toBe(200);
  });

  it('cannot be suspended twice', async () => {
    const again = await platform.post(`${tenantPath}/suspend`);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('The tenant is suspended, so it cannot be suspended');
  });

  it('lifts the restriction at once when reactivated', async () => {
    const reactivated = await platform.post(`${tenantPath}/reactivate`);
    expect(reactivated.status, reactivated.text).toBe(200);
    expect(reactivated.body.data.status).toBe('active');
    const activated = await admin.post(`/api/members/${pending.memberId}/activate`, { offlinePaymentConfirmed: true });
    expect(activated.status, activated.text).toBe(200);
    expect((await admin.get('/api/auth/me')).body.data.tenantStatus).toBe('active');
    expect((await platform.post(`${tenantPath}/reactivate`)).body.error).toBe('The tenant is active, so it cannot be reactivated');
  });
});

describe('a production deployment without a license', () => {
  let server: TestServer;
  let admin: ApiClient;

  beforeAll(async () => {
    server = await startServer({ NODE_ENV: 'production' });
    admin = await signInAdmin(server);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('lets the admin make changes: only the studio’s status restricts them now', async () => {
    expect((await new ApiClient(server.baseUrl).get('/api/license')).body.data.status).toBe('unlicensed');
    expect((await admin.put('/api/studio', { tagline: 'Allowed' })).status).toBe(200);
    expect((await admin.put('/api/license', { sku: 'ENTERPRISE' })).status).toBe(405);
  });

  it('marks the session cookie Secure', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/auth/login', {
      email: 'admin@suite.test',
      password: 'suite-admin-password-1'
    });
    expect(response.headers.getSetCookie().find((value) => value.startsWith('gym_session='))).toMatch(/; Secure/);
  });

  it('clears the session cookie with the Secure flag on sign-out', async () => {
    const response = await admin.post('/api/auth/logout');
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().find((value) => value.startsWith('gym_session='))).toMatch(/Max-Age=0; Secure/);
  });
});
