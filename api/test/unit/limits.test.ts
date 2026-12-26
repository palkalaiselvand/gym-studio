// Staff seats (#23) and locations (#24): the plan's limits hold over HTTP, whatever arrives at the same moment.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import type { StudioLocation } from '../../src/types.js';
import { ApiClient, signIn } from '../helpers/client.js';
import { activeMember, createStaff, setPlan, signInAdmin, STAFF_PASSWORD, uniqueEmail } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const USERS = '/api/auth/users';
const LOCATIONS = '/api/locations';
const FULL = 'Seat limit reached (3 of 3). Contact your provider to add seats.';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;

const newStaff = () => admin.post(USERS, { email: uniqueEmail('staff'), password: STAFF_PASSWORD, role: 'staff' });
const seats = async () => (await repos.usage.get(server.ctx)).seats;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
});

// Each test starts on STARTER, with only the admin's seat taken.
beforeEach(async () => {
  for (const user of await repos.users.listByRoles(server.ctx, ['staff', 'franchise-owner'])) {
    await repos.users.save(server.ctx, { ...user, active: false });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  silenceConsole();
  await setPlan(server);
});

describe('staff seats', () => {
  it('are taken by staff and franchise owners, not members, up to the limit', async () => {
    await createStaff(server, admin);
    await createStaff(server, admin, 'franchise-owner');
    await activeMember(server, admin);
    expect((await admin.get('/api/plan')).body.data).toMatchObject({ limits: { maxSeats: 3 }, usage: { seats: 3 } });
    const refused = await newStaff();
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ success: false, error: FULL });
    expect(await seats()).toBe(3);
  });

  it('say that an email is taken before that the seats are', async () => {
    const { email } = await createStaff(server, admin);
    await createStaff(server, admin);
    expect((await admin.post(USERS, { email, password: STAFF_PASSWORD, role: 'staff' })).status).toBe(409);
  });

  it('never exceed the limit when accounts are created at the same moment', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, newStaff));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 201, 403, 403, 403, 403]);
    expect(await seats()).toBe(3);
  });

  it('are freed by disabling an account, and needed to enable it again', async () => {
    const first = await createStaff(server, admin);
    await createStaff(server, admin);
    const patch = (body: unknown) => admin.patch(`${USERS}/${first.id}`, body);
    // An account that is already active keeps its seat.
    expect((await patch({ active: true, role: 'franchise-owner' })).status).toBe(200);
    expect((await patch({ active: false })).status).toBe(200);
    expect((await newStaff()).status).toBe(201);

    const refused = await patch({ active: true, password: 'another-staff-password-1' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe(FULL);
    // A disabled account can still be edited, and the refused change left nothing behind.
    expect((await patch({ role: 'staff' })).status).toBe(200);
    await setPlan(server, { maxSeats: 4 });
    expect((await patch({ active: true })).status).toBe(200);
    await signIn(server.baseUrl, first.email, STAFF_PASSWORD);
  });

  it('never exceed the limit when one account is enabled while another is created', async () => {
    const disabled = await createStaff(server, admin);
    await admin.patch(`${USERS}/${disabled.id}`, { active: false });
    await createStaff(server, admin);
    const answers = await Promise.all([admin.patch(`${USERS}/${disabled.id}`, { active: true }), newStaff()]);
    expect(answers.filter((answer) => answer.status === 403)).toHaveLength(1);
    expect(await seats()).toBe(3);
  });

  it('keep the accounts of a tenant whose limit was lowered, and refuse more', async () => {
    const staff = await createStaff(server, admin);
    await setPlan(server, { maxSeats: 1 });
    expect((await staff.client.get('/api/auth/me')).status).toBe(200);
    expect((await newStaff()).body.error).toBe('Seat limit reached (2 of 1). Contact your provider to add seats.');
  });

  it('keep an account\'s sessions when the change that would end them fails', async () => {
    const staff = await createStaff(server, admin);
    failWhen(repos.sessions, 'deleteForUser');
    expect((await admin.patch(`${USERS}/${staff.id}`, { active: false })).status).toBe(500);
    expect((await staff.client.get('/api/auth/me')).status).toBe(200);
  });
});

describe('locations', () => {
  const list = async (client = admin): Promise<StudioLocation[]> => {
    const response = await client.get(LOCATIONS);
    expect(response.status, response.text).toBe(200);
    return response.body.data;
  };

  beforeEach(async () => {
    const [main] = await repos.locations.list(server.ctx);
    await server.sql('DELETE FROM locations WHERE id <> $1', [main.id]);
  });

  it('start with the main one, which holds the studio record\'s contact details', async () => {
    const studio = (await admin.get('/api/public/t/studio/studio')).body.data;
    const [main, ...others] = await list();
    expect(others).toEqual([]);
    expect(main).toMatchObject({ name: 'Main location', timezone: 'Asia/Kolkata', address: studio.address, phone: studio.phone, hours: studio.hours, isMain: true });

    const response = await admin.patch(`${LOCATIONS}/${main.id}`, { name: 'Head office', phone: '000 111 2222' });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual({ ...main, name: 'Head office', phone: '000 111 2222' });
    expect((await admin.get('/api/public/t/studio/studio')).body.data.phone).toBe('000 111 2222');
    // Editing the studio record keeps the name and time zone.
    expect((await admin.put('/api/studio', { phone: main.phone })).status).toBe(200);
    expect(await list()).toEqual([{ ...main, name: 'Head office' }]);
  });

  it('are added up to the plan\'s limit', async () => {
    const refused = await admin.post(LOCATIONS, { name: 'Second site' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('Location limit reached (1 of 1). Contact your provider to add locations.');

    await setPlan(server, { planCode: 'GROWTH' });
    const bare = await admin.post(LOCATIONS, { name: ' Second site ' });
    expect(bare.status, bare.text).toBe(201);
    expect(bare.body.data).toEqual({
      id: expect.stringMatching(/^LOC-/), name: 'Second site', timezone: 'Asia/Kolkata', address: '', cityStateZip: '', phone: '', email: '',
      hours: { weekdays: '', saturday: '', sunday: '' }, isMain: false, createdAt: expect.any(String)
    });
    const details = {
      name: 'Third site', timezone: 'Asia/Dubai', address: '3 Sample Road', cityStateZip: 'Sample City 000000', phone: '000 333 4444',
      email: 'third@suite.test', hours: { weekdays: '6-22', saturday: '8-20', sunday: 'closed' }
    };
    expect((await admin.post(LOCATIONS, details)).body.data).toMatchObject(details);
    expect((await admin.post(LOCATIONS, { name: 'Fourth site' })).body.error).toMatch(/^Location limit reached \(3 of 3\)/);
    expect((await list()).map((location) => [location.name, location.isMain])).toEqual([['Head office', true], ['Second site', false], ['Third site', false]]);
    expect((await admin.get('/api/plan')).body.data.usage.locations).toBe(3);
  });

  it('never exceed the limit when they are added at the same moment', async () => {
    await setPlan(server, { maxLocations: 3 });
    const answers = await Promise.all(Array.from({ length: 5 }, (_, index) => admin.post(LOCATIONS, { name: `Site ${index}` })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 201, 403, 403, 403]);
    expect(await list()).toHaveLength(3);
  });

  it('show empty text for details that were never given', async () => {
    const [main] = await repos.locations.list(server.ctx);
    const { id, name, timezone, createdAt } = main;
    await repos.locations.save(server.ctx, { id, name, timezone, createdAt } as never);
    expect(await list()).toEqual([{
      id, name, timezone, createdAt, address: '', cityStateZip: '', phone: '', email: '', hours: { weekdays: '', saturday: '', sunday: '' }, isMain: true
    }]);
    await repos.locations.save(server.ctx, main);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no name', { timezone: 'Asia/Kolkata' }, 'Enter a location name between 2 and 100 characters'],
    ...['Mars/Base', 'IST', '+05:30', 'asia/kolkata', '', 42].map((timezone): [string, Record<string, unknown>, string] =>
      [`time zone ${timezone}`, { name: 'Site', timezone }, 'Enter a time zone by its IANA name, such as Asia/Kolkata']),
    ['an email that is not one', { name: 'Site', email: 'nobody' }, 'Enter a valid email address'],
    ['an address that is too long', { name: 'Site', address: 'x'.repeat(301) }, 'The address can have up to 300 characters'],
    ['hours that are not text', { name: 'Site', hours: { weekdays: 9, saturday: '', sunday: '' } }, 'Enter the weekday hours as text']
  ])('refuse %s', async (_label, body, error) => {
    const response = await admin.post(LOCATIONS, body);
    expect(response.status).toBe(400);
    expect(response.body.error).toBe(error);
  });

  it('accept every form of IANA name', async () => {
    const [main] = await list();
    for (const timezone of ['UTC', 'America/Argentina/Buenos_Aires', 'America/Port-au-Prince', 'Etc/GMT+5', 'Asia/Kolkata']) {
      expect((await admin.patch(`${LOCATIONS}/${main.id}`, { timezone })).body.data?.timezone).toBe(timezone);
    }
    expect((await admin.patch(`${LOCATIONS}/${main.id}`, { timezone: 'Kolkata' })).status).toBe(400);
  });

  it('are seen by staff, changed by admins only, and 404 when unknown', async () => {
    const [main] = await list();
    const staff = (await createStaff(server, admin)).client;
    expect(await list(staff)).toEqual([main]);
    const member = (await activeMember(server, admin)).client;
    expect((await member.get(LOCATIONS)).status).toBe(403);
    expect((await new ApiClient(server.baseUrl).get(LOCATIONS)).status).toBe(401);
    for (const client of [staff, member]) {
      expect((await client.post(LOCATIONS, { name: 'Mine' })).status).toBe(403);
      expect((await client.patch(`${LOCATIONS}/${main.id}`, { name: 'Mine' })).status).toBe(403);
    }
    expect((await admin.patch(`${LOCATIONS}/LOC-NONE`, { name: 'Nowhere' })).status).toBe(404);
    expect(await list()).toEqual([main]);
  });
});
