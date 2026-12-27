// Staff restricted to their assigned locations (#76): an admin assigns locations to a staff or franchise-owner
// account, and the account then sees and changes only those locations' classes, rooms, and facility records.
import { beforeAll, describe, expect, it } from 'vitest';
import { checkedAssignment, inScope, scopeOf, withinScope } from '../../src/application/location-scope.js';
import type { Repositories } from '../../src/application/persistence.js';
import type { FacilityAsset } from '../../src/types.js';
import { signIn, type ApiClient } from '../helpers/client.js';
import { addDays, setPlan, signInAdmin, STAFF_PASSWORD, studioDate, uniqueEmail } from '../helpers/fixtures.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let mainId: string;
const OTHER = 'LOC-SCOPE-NORTH';

const asset = (id: string, locationId: string): FacilityAsset => ({
  id, locationId, tagCode: id, category: 'Cardio', make: 'Make', model: 'Model', serialNumber: id, commissionDate: '2024-01-01',
  warrantyExpiration: '2030-01-01', status: 'Operational', locationZone: 'Zone', locationFloor: '1', hasIoT: false, totalRunHours: 0,
  createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z'
});

const classBody = (locationId?: string) => ({
  name: 'Scoped class', category: 'Yoga', intensity: 'Low', days: ['Mon'], startTime: '06:00', durationMinutes: 45, capacity: 10,
  instructorId: null, roomId: null, ...(locationId !== undefined && { locationId })
});

/** A next date that falls on a Monday. */
function nextMonday(): string {
  let date = addDays(studioDate(), 1);
  while (new Date(`${date}T00:00:00Z`).getUTCDay() !== 1) date = addDays(date, 1);
  return date;
}

async function staffAt(locationIds: string[] | null | undefined, role: 'staff' | 'franchise-owner' = 'staff') {
  const email = uniqueEmail('scoped');
  const response = await admin.post('/api/auth/users', { email, password: STAFF_PASSWORD, role, ...(locationIds !== undefined && { locationIds }) });
  expect(response.status, response.text).toBe(201);
  return { id: response.body.data.id as string, account: response.body.data, client: await signIn(server.baseUrl, email, STAFF_PASSWORD) };
}

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  [{ id: mainId }] = await repos.locations.list(server.ctx);
  // Room for every account these tests make.
  await setPlan(server, { maxSeats: 100 });
  const main = (await repos.locations.list(server.ctx))[0];
  await repos.locations.insert(server.ctx, { ...main, id: OTHER, name: 'North', createdAt: '2999-01-01T00:00:00.000Z' });
  await repos.facilityAssets.insertMany(server.ctx, [asset('AST-SCOPE-MAIN', mainId), asset('AST-SCOPE-NORTH', OTHER)]);
});

describe('assigning locations to staff accounts', () => {
  it('starts every account at all locations, and shows the assignment to the admin and at sign-in', async () => {
    const { account, client } = await staffAt(undefined);
    expect(account.locationIds).toBeNull();
    expect((await client.get('/api/auth/me')).body.data.user.locationIds).toBeNull();

    const scoped = await staffAt([OTHER, OTHER]);
    expect(scoped.account.locationIds).toEqual([OTHER]);
    expect((await scoped.client.get('/api/auth/me')).body.data.user.locationIds).toEqual([OTHER]);
    const listed = (await admin.get('/api/auth/users')).body.data.find((user: { id: string }) => user.id === scoped.id);
    expect(listed.locationIds).toEqual([OTHER]);
  });

  it('keeps the tenant\'s order, and takes effect at once without signing in again', async () => {
    const { id, client } = await staffAt(null, 'franchise-owner');
    const patched = await admin.patch(`/api/auth/users/${id}`, { locationIds: [OTHER, mainId] });
    expect(patched.status, patched.text).toBe(200);
    expect(patched.body.data.locationIds).toEqual([mainId, OTHER]);

    expect((await admin.patch(`/api/auth/users/${id}`, { locationIds: [OTHER] })).status).toBe(200);
    expect((await client.get('/api/locations')).body.data.map((location: { id: string }) => location.id)).toEqual([OTHER]);

    const restored = await admin.patch(`/api/auth/users/${id}`, { locationIds: null });
    expect(restored.body.data.locationIds).toBeNull();
    expect((await client.get('/api/locations')).body.data).toHaveLength(2);
    // Other changes leave the assignment as it is.
    expect((await admin.patch(`/api/auth/users/${id}`, { locationIds: [OTHER] })).status).toBe(200);
    expect((await admin.patch(`/api/auth/users/${id}`, { role: 'staff' })).body.data.locationIds).toEqual([OTHER]);
  });

  it('refuses an empty list, a location of no studio, and a list that is not one', async () => {
    const empty = await admin.post('/api/auth/users', { email: uniqueEmail('scoped'), password: STAFF_PASSWORD, role: 'staff', locationIds: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe('Choose one or more of the studio\'s locations, or all of them');
    const { id } = await staffAt(undefined);
    expect((await admin.patch(`/api/auth/users/${id}`, { locationIds: ['LOC-NOWHERE'] })).status).toBe(400);
    const wrong = await admin.patch(`/api/auth/users/${id}`, { locationIds: 'all' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe('Locations must be a list or null');
  });
});

describe('a staff account assigned to one location', () => {
  let north: ApiClient;
  let mainClass: string;
  let northClass: string;

  beforeAll(async () => {
    ({ client: north } = await staffAt([OTHER]));
    mainClass = (await admin.post('/api/schedule/classes', classBody(mainId))).body.data.id;
    northClass = (await admin.post('/api/schedule/classes', classBody(OTHER))).body.data.id;
  });

  it('sees only that location\'s classes, rooms, and requests in the plan, and every instructor', async () => {
    const instructor = (await admin.post('/api/schedule/instructors', { name: 'Anywhere Coach', specialties: [] })).body.data;
    const mainRoom = (await admin.post('/api/schedule/rooms', { name: 'Main Hall', locationId: mainId })).body.data;
    await admin.post('/api/schedule/rooms', { name: 'North Hall', locationId: OTHER });
    await admin.put(`/api/schedule/classes/${mainClass}`, { ...classBody(mainId), instructorId: instructor.id, roomId: mainRoom.id });
    const request = await admin.post('/api/schedule/substitutions', { classId: mainClass, date: nextMonday() });
    expect(request.status, request.text).toBe(201);

    const plan = (await north.get('/api/schedule')).body.data;
    expect(plan.classes.every((cls: { locationId: string }) => cls.locationId === OTHER)).toBe(true);
    expect(plan.classes.map((cls: { id: string }) => cls.id)).toContain(northClass);
    expect(plan.rooms.map((room: { name: string }) => room.name)).toEqual(['North Hall']);
    expect(plan.substitutions).toEqual([]);
    expect(plan.locations).toEqual([{ id: OTHER, name: 'North' }]);
    expect(plan.instructors.map((one: { id: string }) => one.id)).toContain(instructor.id);
    // The admin sees everything.
    expect((await admin.get('/api/schedule')).body.data.substitutions.length).toBeGreaterThan(0);
  });

  it('plans classes and rooms at its location, which is where they go when none is named', async () => {
    const created = await north.post('/api/schedule/classes', classBody());
    expect(created.status, created.text).toBe(201);
    expect(created.body.data.locationId).toBe(OTHER);
    const room = await north.post('/api/schedule/rooms', { name: 'North Studio' });
    expect(room.body.data.locationId).toBe(OTHER);
    expect((await north.put(`/api/schedule/rooms/${room.body.data.id}`, { name: 'North Studio 2', active: true })).status).toBe(200);
    expect((await north.put(`/api/schedule/classes/${northClass}`, classBody(OTHER))).status).toBe(200);
    expect((await north.patch(`/api/schedule/classes/${northClass}/status`, { status: 'cancelled' })).status).toBe(200);
    expect((await north.patch(`/api/schedule/classes/${northClass}/status`, { status: 'active' })).status).toBe(200);
  });

  it('cannot reach another location\'s classes, rooms, or requests, or move a class there', async () => {
    const elsewhere = 'Choose one of the studio\'s locations';
    expect((await north.post('/api/schedule/classes', classBody(mainId))).body.error).toBe(elsewhere);
    expect((await north.post('/api/schedule/rooms', { name: 'Sneaky', locationId: mainId })).body.error).toBe(elsewhere);
    expect((await north.put(`/api/schedule/classes/${northClass}`, classBody(mainId))).body.error).toBe(elsewhere);

    const missing = await north.put(`/api/schedule/classes/${mainClass}`, classBody(OTHER));
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe(`Class ${mainClass} not found`);
    expect((await north.patch(`/api/schedule/classes/${mainClass}/status`, { status: 'cancelled' })).status).toBe(404);
    expect((await north.post('/api/schedule/substitutions', { classId: mainClass, date: nextMonday() })).status).toBe(404);

    const plan = (await admin.get('/api/schedule')).body.data;
    const mainRoom = plan.rooms.find((room: { name: string }) => room.name === 'Main Hall');
    expect((await north.put(`/api/schedule/rooms/${mainRoom.id}`, { name: 'Taken', active: true })).status).toBe(404);
    const request = plan.substitutions.find((one: { classId: string }) => one.classId === mainClass);
    const refused = await north.patch(`/api/schedule/substitutions/${request.id}`, { status: 'cancelled' });
    expect(refused.status).toBe(404);
    expect(refused.body.error).toBe(`Substitute request ${request.id} not found`);
    expect((await north.patch('/api/schedule/substitutions/SUB-NOWHERE', { status: 'cancelled' })).status).toBe(404);
  });

  it('handles substitute requests for its own classes', async () => {
    const instructor = (await admin.post('/api/schedule/instructors', { name: 'North Coach', specialties: [] })).body.data;
    expect((await north.put(`/api/schedule/classes/${northClass}`, { ...classBody(OTHER), instructorId: instructor.id })).status).toBe(200);
    const request = await north.post('/api/schedule/substitutions', { classId: northClass, date: nextMonday() });
    expect(request.status, request.text).toBe(201);
    expect((await north.patch(`/api/schedule/substitutions/${request.body.data.id}`, { status: 'cancelled' })).status).toBe(200);
  });

  it('sees and changes only its location\'s maintenance tickets, and counts only them', async () => {
    const report = (assetId: string) => ({ assetId, severity: 'P3', issueType: 'Noise', description: 'Squeaks', reporterType: 'staff', photoUrls: [] });
    const mainTicket = (await admin.post('/api/facility/tickets', report('AST-SCOPE-MAIN'))).body.data;
    expect((await north.post('/api/facility/tickets', report('AST-SCOPE-MAIN'))).status).toBe(404);
    const northTicket = await north.post('/api/facility/tickets', report('AST-SCOPE-NORTH'));
    expect(northTicket.status, northTicket.text).toBe(201);

    const tickets = (await north.get('/api/facility/tickets')).body.data;
    expect(tickets.map((ticket: { id: string }) => ticket.id)).toEqual([northTicket.body.data.id]);
    expect((await north.get('/api/facility/summary')).body.data).toMatchObject({ totalAssets: 1, openTickets: 1 });

    expect((await north.patch(`/api/facility/tickets/${mainTicket.id}/status`, { status: 'Resolved' })).status).toBe(404);
    expect((await north.patch(`/api/facility/tickets/${northTicket.body.data.id}/status`, { status: 'Resolved' })).status).toBe(200);
    const asReport = { severity: 'P3', issueType: 'Noise', description: 'Squeaks', photoUrls: [] };
    expect((await north.post('/api/facility/assets/AST-SCOPE-MAIN/report', asReport)).status).toBe(404);
    expect((await north.post('/api/facility/assets/AST-SCOPE-NORTH/report', asReport)).status).toBe(201);
  });
});

describe('the scope rules', () => {
  it('give admins, members, and unassigned staff every location', () => {
    expect(scopeOf({ role: 'admin', locationIds: ['A'] })).toBeNull();
    expect(scopeOf({ role: 'member', locationIds: ['A'] })).toBeNull();
    expect(scopeOf({ role: 'staff', locationIds: null })).toBeNull();
    expect([...scopeOf({ role: 'staff', locationIds: ['A'] })!]).toEqual(['A']);
  });

  it('place a record that names no location at the main one', () => {
    const scope = new Set(['MAIN']);
    expect(inScope(scope, undefined, 'MAIN')).toBe(true);
    expect(inScope(scope, 'OTHER', 'MAIN')).toBe(false);
    expect(inScope(null, 'OTHER', 'MAIN')).toBe(true);
    expect(withinScope(scope, [{ locationId: 'OTHER' }, {}], 'MAIN')).toEqual([{}]);
    expect(withinScope(null, [{ locationId: 'OTHER' }], 'MAIN')).toHaveLength(1);
  });

  it('take null as all locations', async () => {
    expect(await checkedAssignment(server.ctx, repos, null)).toBeNull();
  });
});
