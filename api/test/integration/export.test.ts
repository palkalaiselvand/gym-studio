import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { ADMIN, startServer, type TestServer } from '../helpers/server.js';

let server: TestServer;
let admin: ApiClient;
let member: EnrolledMember;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
  member = await activeMember(server, admin);
  await member.client.post('/api/classes/CLS-3/book');
  await member.client.get('/api/access/pass');
});

afterAll(async () => {
  await server?.stop();
});

describe('admin data export', () => {
  it('downloads a versioned JSON export as an uncached attachment', async () => {
    const response = await admin.get('/api/support/export');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/application\/json/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="gym-studio-export-.+\.json"$/);
    // Format version 2 (#39): every collection the studio owns, and the studio it is.
    expect(response.body).toMatchObject({
      format: 'gym-studio-tenant-export', schemaVersion: 2,
      tenant: { slug: 'studio', name: 'Default studio', status: 'active', planCode: 'STARTER', isDemo: false }
    });
    expect(Object.keys(response.body.data).sort()).toEqual([
      'branding',
      'classBookings',
      'classSubstitutions',
      'classWaitlist',
      'classes',
      'enrollments',
      'facilityAssets',
      'hygieneAreas',
      'hygieneLogs',
      'instructors',
      'locations',
      'loyaltyEntries',
      'maintenanceSchedules',
      'maintenanceTickets',
      'memberPayments',
      'members',
      'networkAgreements',
      'networkVisits',
      'notifications',
      'orientationRequests',
      'orientationSlots',
      'partnerWaivers',
      'perkCoupons',
      'perks',
      'ptCreditEntries',
      'ptSessions',
      'recoveryBookings',
      'recoveryServices',
      'referralCodes',
      'referrals',
      'roamingRules',
      'rooms',
      'setupProgress',
      'studioProfile',
      'userAccounts'
    ]);
  });

  it('contains the studio’s records, including ones created through the API', async () => {
    const { data } = (await admin.get('/api/support/export')).body;
    expect(data.members.map((item: { id: string }) => item.id)).toContain(member.memberId);
    expect(data.members.length).toBe(8); // 7 seeded + 1 enrolled
    expect(data.enrollments).toEqual([expect.objectContaining({ memberId: member.memberId, status: 'ACTIVE' })]);
    expect(data.classBookings).toEqual([expect.objectContaining({ memberId: member.memberId, classId: 'CLS-3' })]);
    expect(data.studioProfile).toMatchObject({ name: expect.any(String) });
    expect(data.locations).toEqual([expect.objectContaining({ name: 'Main location', timezone: 'Asia/Kolkata' })]);
    expect(data.classes).toHaveLength(5);
    expect(data.rooms).toHaveLength(5);
    expect(data.instructors.length).toBeGreaterThan(0);
    expect(data.classSubstitutions).toEqual([]);
    expect(data.userAccounts.map((user: { email: string }) => user.email)).toEqual(
      expect.arrayContaining([ADMIN.email, member.email])
    );
  });

  it('excludes secrets: password hashes, sessions, access-pass tokens, signing keys', async () => {
    const response = await admin.get('/api/support/export');
    expect(response.text).not.toMatch(/passwordHash|tokenHash|csrfToken|access-pass-signing-key/);
    expect(response.body.excluded).toEqual([
      'password hashes', 'the access-pass signing key', 'the payment account keys', 'sessions', 'open invitations and their links', 'access-pass tokens', 'wallet pass codes'
    ]);
    for (const user of response.body.data.userAccounts) {
      expect(Object.keys(user).sort()).toEqual(['active', 'createdAt', 'email', 'id', 'locationIds', 'memberId', 'role', 'studioId']);
    }
  });

  it('is available to admins only', async () => {
    const staff = await createStaff(server, admin);
    expect((await staff.client.get('/api/support/export')).status).toBe(403);
    expect((await member.client.get('/api/support/export')).status).toBe(403);
    expect((await new ApiClient(server.baseUrl).get('/api/support/export')).status).toBe(401);
  });
});
