import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, MEMBER_PASSWORD, setPlan, setStarterFeatures, signInAdmin } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

let server: TestServer;
let admin: ApiClient;
let staff: ApiClient;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
  staff = (await createStaff(server, admin)).client;
});

afterAll(async () => {
  await server?.stop();
});

describe('studio details', () => {
  it('are public', async () => {
    const response = await new ApiClient(server.baseUrl).get('/api/studio');
    expect(response.status).toBe(200);
    expect(response.body.data.classes).toHaveLength(5);
  });

  it('never include maintenance tickets, which name who reported them', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    expect((await anonymous.get('/api/studio')).body.data).not.toHaveProperty('maintenanceTickets');
    const updated = await admin.put('/api/studio', { maintenanceTickets: [{ id: 'T', reporterName: 'someone@suite.test' }] });
    expect(updated.status).toBe(200);
    expect(updated.body.data).not.toHaveProperty('maintenanceTickets');
    expect((await anonymous.get('/api/studio')).text).not.toContain('someone@suite.test');
  });

  it('can be edited by an admin only', async () => {
    const updated = await admin.put('/api/studio', { tagline: 'Edited by the suite' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.tagline).toBe('Edited by the suite');
    expect((await new ApiClient(server.baseUrl).get('/api/studio')).body.data.tagline).toBe('Edited by the suite');
    expect((await staff.put('/api/studio', { tagline: 'Staff edit' })).status).toBe(403);
  });

  it('are unchanged by an edit that has no body', async () => {
    const before = (await admin.get('/api/studio')).body.data;
    const response = await admin.put('/api/studio');
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual(before);
  });

  it('gates partner-network edits on the plan\'s network-roaming feature, ignoring unchanged network data', async () => {
    const current = (await admin.get('/api/studio')).body.data;
    const blocked = await admin.put('/api/studio', { partnerGyms: [] });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe("This feature is not included in your studio's STARTER plan.");

    expect((await admin.put('/api/studio', { partnerGyms: current.partnerGyms, tagline: 'Same network data' })).status).toBe(200);

    await setPlan(server, { planCode: 'GROWTH' });
    const allowed = await admin.put('/api/studio', { partnerGyms: [], merchantPerks: [] });
    expect(allowed.status, allowed.text).toBe(200);
    expect(allowed.body.data.partnerGyms).toEqual([]);
    await setPlan(server);
  });
});

describe('branding', () => {
  const valid = { name: 'Suite Studio', tagline: 'Strong together', primaryColor: '#123ABC', theme: 'light', fontFamily: 'system', countryCode: 'DE' };

  it('serves defaults publicly before any change', async () => {
    const response = await new ApiClient(server.baseUrl).get('/api/branding');
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ name: 'Gym Studio', currency: 'USD' });
  });

  it('lets an admin save valid branding, which then formats enrollment prices', async () => {
    expect((await admin.put('/api/branding', { ...valid, name: 'x' })).status).toBe(400);
    const saved = await admin.put('/api/branding', valid);
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data).toMatchObject({ name: 'Suite Studio', primaryColor: '#123abc', currency: 'EUR', locale: 'de-DE' });
    expect((await new ApiClient(server.baseUrl).get('/api/branding')).body.data.name).toBe('Suite Studio');
    expect((await staff.put('/api/branding', valid)).status).toBe(403);
  });

  it('requires the plan\'s brand-customization feature', async () => {
    await setStarterFeatures(server, ['member-directory', 'class-booking']);
    const response = await admin.put('/api/branding', valid);
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/not included/);
    await setStarterFeatures(server);
  });
});

describe('the class-booking feature', () => {
  it('blocks booking and waitlisting when the plan does not include class-booking', async () => {
    const member = await activeMember(server, admin);
    await setStarterFeatures(server, ['member-directory', 'brand-customization']);
    expect((await member.client.post('/api/classes/CLS-3/book')).status).toBe(403);
    expect((await member.client.post('/api/classes/CLS-3/waitlist')).status).toBe(403);
    await setStarterFeatures(server);
  });
});

describe('diagnostics', () => {
  it('reports runtime, configuration, and record counts to admins only, uncached', async () => {
    const response = await admin.get('/api/support/diagnostics');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body.data).toMatchObject({
      applicationVersion: '1.0.0',
      runtime: 'test',
      storage: 'PostgreSQL',
      license: { status: 'active', sku: 'STARTER' },
      configuration: { licenseVerificationConfigured: false, bootstrapAdminConfigured: true }
    });
    expect(response.body.data.recordCounts).toMatchObject({ studios: 1, classes: 5 });
    expect(response.body.data.recordCounts.members).toBeGreaterThanOrEqual(8);
    expect(JSON.stringify(response.body)).not.toMatch(/suite-admin-password/);
    expect((await staff.get('/api/support/diagnostics')).status).toBe(403);
  });
});

describe('demo data reset', () => {
  it('is admin-only', async () => {
    expect((await staff.post('/api/seed/reset')).status).toBe(403);
  });

  it('refuses when the seed data would exceed the plan\'s member limit', async () => {
    await setPlan(server, { maxActiveMembers: 5 });
    const response = await admin.post('/api/seed/reset');
    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/more members than the plan of your studio allows/);
    await setPlan(server);
  });

  it('restores the seed members and removes member accounts, keeping staff and branding', async () => {
    const member = await activeMember(server, admin);
    const response = await admin.post('/api/seed/reset');
    expect(response.status).toBe(200);

    expect((await admin.get('/api/members')).body.count).toBe(7);
    expect((await admin.get('/api/facility/assets')).body.data).toHaveLength(3);
    expect((await admin.get('/api/facility/tickets')).body.data).toHaveLength(2);
    expect((await new ApiClient(server.baseUrl).login(member.email, MEMBER_PASSWORD)).status).toBe(401);
    expect((await staff.get('/api/members')).status).toBe(200);
    expect((await new ApiClient(server.baseUrl).get('/api/branding')).body.data.name).toBe('Suite Studio');
  });
});
