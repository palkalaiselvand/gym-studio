// Class management over HTTP (/api/schedule): classes, rooms, instructors, and substitutes, and what members see of them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, signInAdmin, todayUtc } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The first date after `after` that falls on the weekday. */
function next(day: string, after = todayUtc()): string {
  let date = addDays(after, 1);
  while (DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] !== day) date = addDays(date, 1);
  return date;
}

let server: TestServer;
let admin: ApiClient;
let staff: ApiClient;
let staffEmail: string;
let owner: ApiClient;
let visitor: ApiClient;
let names = 0;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
  const account = await createStaff(server, admin);
  staff = account.client;
  staffEmail = account.email;
  owner = (await createStaff(server, admin, 'franchise-owner')).client;
  visitor = new ApiClient(server.baseUrl);
});

afterAll(async () => {
  await server?.stop();
});

async function ok<T = any>(request: Promise<{ status: number; text: string; body: any }>, status = 200): Promise<T> {
  const response = await request;
  expect(response.status, response.text).toBe(status);
  return response.body.data;
}

async function refused(request: Promise<{ status: number; text: string; body: any }>, status: number, message: string | RegExp): Promise<void> {
  const response = await request;
  expect(response.status, response.text).toBe(status);
  expect(response.body.error).toMatch(message);
}

const plan = () => ok(staff.get('/api/schedule'));
const newRoom = (name = `Room ${names += 1}`) => ok(staff.post('/api/schedule/rooms', { name }), 201);
const newInstructor = (name = `Instructor ${names += 1}`, specialties: string[] = ['Yoga']) =>
  ok(staff.post('/api/schedule/instructors', { name, specialties }), 201);
const details = (overrides: Record<string, unknown> = {}) => ({
  name: 'Evening Flow', category: 'Yoga', intensity: 'Low', days: ['Mon', 'Wed'], startTime: '18:30', durationMinutes: 45, capacity: 10, ...overrides
});
const newClass = (overrides: Record<string, unknown> = {}) => ok(staff.post('/api/schedule/classes', details(overrides)), 201);
const listed = async (id: string) => (await ok<Array<{ id: string }>>(visitor.get('/api/classes'))).find((cls) => cls.id === id) as any;

describe('who may plan classes', () => {
  it('lets admins and staff change the plan, and franchise owners read it', async () => {
    for (const client of [admin, staff, owner]) {
      expect(Object.keys(await ok(client.get('/api/schedule'))).sort()).toEqual(['classes', 'instructors', 'locations', 'rooms', 'substitutions']);
    }
    await ok(admin.post('/api/schedule/rooms', { name: 'Admin room' }), 201);
    const member = await activeMember(server, admin);
    const writes: Array<[string, string]> = [
      ['POST', '/classes'], ['PUT', '/classes/CLS-1'], ['PATCH', '/classes/CLS-1/status'], ['POST', '/rooms'], ['PUT', '/rooms/R'],
      ['POST', '/instructors'], ['PUT', '/instructors/I'], ['POST', '/substitutions'], ['PATCH', '/substitutions/S']
    ];
    for (const [method, route] of writes) {
      for (const client of [owner, member.client]) {
        expect((await client.request(method, `/api/schedule${route}`, {})).status, `${method} ${route}`).toBe(403);
      }
      expect((await visitor.request(method, `/api/schedule${route}`, {})).status, `${method} ${route}`).toBe(401);
    }
    expect((await member.client.get('/api/schedule')).status).toBe(403);
    expect((await visitor.get('/api/schedule')).status).toBe(401);
  });
});

describe('seeded classes', () => {
  it('have times, and name rooms and instructors of the roster', async () => {
    const { classes, rooms, instructors, locations } = await plan();
    const cls = classes.find((candidate: { id: string }) => candidate.id === 'CLS-1');
    expect(cls).toMatchObject({ startTime: '07:00', durationMinutes: 50, locationId: locations[0].id });
    expect(rooms.find((room: { id: string }) => room.id === cls.roomId).name).toBe(cls.room);
    expect(instructors.find((instructor: { id: string }) => instructor.id === cls.instructorId)).toMatchObject({
      name: cls.trainer, active: true, specialties: expect.arrayContaining([cls.category])
    });
  });
});

describe('creating and editing classes', () => {
  it('creates a class that members see and book', async () => {
    const [room, instructor] = [await newRoom('Sky Loft'), await newInstructor('Asha Rao', ['Pilates', 'Yoga', 'Yoga'])];
    const created = await newClass({ days: ['Wed', 'Mon', 'Mon'], roomId: room.id, instructorId: instructor.id });
    expect(created).toMatchObject({
      id: expect.stringMatching(/^CLS-/), days: ['Mon', 'Wed'], time: '06:30 PM - 07:15 PM', duration: '45 mins',
      trainer: 'Asha Rao', room: 'Sky Loft', capacity: 10, spotsLeft: 10, locationId: room.locationId
    });
    expect(instructor.specialties).toEqual(['Yoga', 'Pilates']);
    expect(await listed(created.id)).toEqual({ ...created, instructorSpecialties: ['Yoga', 'Pilates'] });
    const member = await activeMember(server, admin);
    await ok(member.client.post(`/api/classes/${created.id}/book`));
    expect((await listed(created.id)).spotsLeft).toBe(9);
    // The studio record shows the same live class, not a copy from when it was saved.
    const studio = await ok(visitor.get('/api/studio'));
    expect(studio.classes.find((cls: { id: string }) => cls.id === created.id).spotsLeft).toBe(9);
  });

  it('needs neither an instructor nor a room, and shows both as to be announced', async () => {
    const created = await newClass({ startTime: '00:00', durationMinutes: 480 });
    expect(created).toMatchObject({ trainer: 'To be announced', room: 'To be announced', time: '12:00 AM - 08:00 AM' });
    expect(created).not.toHaveProperty('roomId');
    expect(await listed(created.id)).toEqual(created);
  });

  it.each([
    [{ name: ' ' }, 'Enter a class name'],
    [{ category: 'Chess' }, 'Choose a class category'],
    [{ intensity: 'Mild' }, 'Choose an intensity'],
    [{ days: [] }, 'Choose the weekdays'],
    [{ days: ['Someday'] }, 'Choose the weekdays'],
    [{ startTime: '24:00' }, 'Enter a start time'],
    [{ durationMinutes: 4 }, 'between 5 and 480'],
    [{ durationMinutes: 30.5 }, 'between 5 and 480'],
    [{ startTime: '23:30', durationMinutes: 45 }, 'must end by midnight'],
    [{ capacity: 0 }, 'between 1 and 500'],
    [{ locationId: 'LOC-UNKNOWN' }, 'one of the studio\'s locations'],
    [{ roomId: 'ROOM-UNKNOWN' }, 'one of the location\'s rooms'],
    [{ instructorId: 'INS-UNKNOWN' }, 'from the roster']
  ])('refuses %j', async (overrides, message) => {
    await refused(staff.post('/api/schedule/classes', details(overrides)), 400, message);
  });

  it('answers 404 for a class that does not exist', async () => {
    await refused(staff.put('/api/schedule/classes/CLS-NONE', details()), 404, 'Class CLS-NONE not found');
    await refused(staff.patch('/api/schedule/classes/CLS-NONE/status', { status: 'active' }), 404, 'Class CLS-NONE not found');
  });

  it('keeps every booking when the time or capacity changes, and never goes below the spots taken', async () => {
    const cls = await newClass({ capacity: 3 });
    const members = [await activeMember(server, admin), await activeMember(server, admin)];
    for (const member of members) await ok(member.client.post(`/api/classes/${cls.id}/book`));

    await refused(staff.put(`/api/schedule/classes/${cls.id}`, details({ capacity: 1 })), 409, '2 spots are taken, so the capacity cannot be lower than 2');
    const edited = await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ name: 'Dawn Flow', capacity: 2, days: ['Sun'], startTime: '05:00' })));
    expect(edited).toMatchObject({ name: 'Dawn Flow', capacity: 2, spotsLeft: 0, days: ['Sun'], time: '05:00 AM - 05:45 AM' });
    for (const member of members) expect(await ok(member.client.get('/api/classes/bookings/me'))).toEqual([cls.id]);
  });

  it('gives new spots to the waiting members, oldest first', async () => {
    const cls = await newClass({ capacity: 1 });
    const [booker, first, second, third] = await Promise.all(Array.from({ length: 4 }, () => activeMember(server, admin)));
    await ok(booker.client.post(`/api/classes/${cls.id}/book`));
    for (const member of [first, second, third]) await ok(member.client.post(`/api/classes/${cls.id}/waitlist`));

    expect(await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ capacity: 3 })))).toMatchObject({ capacity: 3, spotsLeft: 0 });
    for (const member of [first, second]) {
      expect(await ok(member.client.get('/api/classes/bookings/me'))).toEqual([cls.id]);
      expect(await ok(member.client.get('/api/classes/waitlist/me'))).toEqual([]);
    }
    expect(await ok(staff.get(`/api/classes/${cls.id}/waitlist`))).toEqual([expect.objectContaining({ memberId: third.memberId, position: 1 })]);
    // More room than members waiting: the rest stays open.
    expect(await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ capacity: 9 })))).toMatchObject({ spotsLeft: 5 });
  });

  it('moves a class to another room and instructor, or to none', async () => {
    const [room, instructor] = [await newRoom(), await newInstructor()];
    const cls = await newClass({ roomId: room.id, instructorId: instructor.id });
    const cleared = await ok(staff.put(`/api/schedule/classes/${cls.id}`, details()));
    expect(cleared).toMatchObject({ trainer: 'To be announced', room: 'To be announced' });
    expect(cleared).not.toHaveProperty('instructorId');
    expect(await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ roomId: room.id })))).toMatchObject({ roomId: room.id, room: room.name });
  });
});

describe('cancelling and restoring a class', () => {
  it('keeps the bookings and the waitlist, tells their members, and takes no new ones', async () => {
    const cls = await newClass({ capacity: 1 });
    const [booker, waiting, other] = await Promise.all(Array.from({ length: 3 }, () => activeMember(server, admin)));
    await ok(booker.client.post(`/api/classes/${cls.id}/book`));
    await ok(waiting.client.post(`/api/classes/${cls.id}/waitlist`));

    await refused(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'active' }), 409, 'already active');
    await refused(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'archived' }), 400, 'active or cancelled');
    const cancelled = await ok(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'cancelled' }));
    expect(cancelled.cancelledAt).toEqual(expect.any(String));
    await refused(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'cancelled' }), 409, 'already cancelled');

    expect(await listed(cls.id)).toBeUndefined();
    expect((await plan()).classes.map((candidate: { id: string }) => candidate.id)).toContain(cls.id);
    expect(await ok(booker.client.get('/api/classes/cancelled/me'))).toEqual([{ classId: cls.id, name: cls.name, status: 'booked' }]);
    expect(await ok(waiting.client.get('/api/classes/cancelled/me'))).toEqual([{ classId: cls.id, name: cls.name, status: 'waiting' }]);
    expect(await ok(other.client.get('/api/classes/cancelled/me'))).toEqual([]);

    await refused(other.client.post(`/api/classes/${cls.id}/book`), 409, 'The studio has cancelled this class');
    await refused(other.client.post(`/api/classes/${cls.id}/waitlist`), 409, 'The studio has cancelled this class');
    // More capacity or a member leaving moves nobody up while it is cancelled.
    await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ capacity: 2 })));
    expect((await ok(booker.client.post(`/api/classes/${cls.id}/cancel`))).promotedMemberId).toBeNull();
    expect(await ok(waiting.client.get('/api/classes/waitlist/me'))).toEqual([cls.id]);

    // Restored: the member who still waits gets one of the free spots.
    const restored = await ok(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'active' }));
    expect(restored).toMatchObject({ capacity: 2, spotsLeft: 1 });
    expect(restored).not.toHaveProperty('cancelledAt');
    expect(await ok(waiting.client.get('/api/classes/bookings/me'))).toEqual([cls.id]);
    expect(await ok(waiting.client.get('/api/classes/cancelled/me'))).toEqual([]);
  });

  it('frees the room and the instructor, and needs both free and in use to come back', async () => {
    const [room, instructor] = [await newRoom(), await newInstructor()];
    const first = await newClass({ name: 'First', roomId: room.id });
    const taught = await newClass({ name: 'Taught', instructorId: instructor.id });
    for (const { id } of [first, taught]) await ok(staff.patch(`/api/schedule/classes/${id}/status`, { status: 'cancelled' }));
    const second = await newClass({ name: 'Second', roomId: room.id, instructorId: instructor.id });
    await refused(staff.patch(`/api/schedule/classes/${first.id}/status`, { status: 'active' }), 409, /is taken at that time by "Second"/);
    await refused(staff.patch(`/api/schedule/classes/${taught.id}/status`, { status: 'active' }), 409, /already teaches "Second"/);

    await ok(staff.patch(`/api/schedule/classes/${second.id}/status`, { status: 'cancelled' }));
    await ok(staff.put(`/api/schedule/rooms/${room.id}`, { name: room.name, active: false }));
    await ok(staff.put(`/api/schedule/instructors/${instructor.id}`, { name: instructor.name, specialties: [], active: false }));
    await refused(staff.patch(`/api/schedule/classes/${first.id}/status`, { status: 'active' }), 409, 'is not in use');
    await refused(staff.patch(`/api/schedule/classes/${taught.id}/status`, { status: 'active' }), 409, 'is not teaching at the moment');
  });
});

describe('rooms', () => {
  it('are created at a location, renamed on their classes, and unique by name', async () => {
    const { locations } = await plan();
    const room = await ok(staff.post('/api/schedule/rooms', { name: 'Garden', locationId: locations[0].id }), 201);
    expect(room).toMatchObject({ id: expect.stringMatching(/^ROOM-/), locationId: locations[0].id, active: true });
    await refused(staff.post('/api/schedule/rooms', { name: 'garden' }), 409, 'already has a room with that name');
    await refused(staff.post('/api/schedule/rooms', { name: 'X', locationId: 'LOC-UNKNOWN' }), 400, 'one of the studio\'s locations');
    await refused(staff.post('/api/schedule/rooms', {}), 400, 'Enter a room name');

    const cls = await newClass({ roomId: room.id });
    await ok(staff.put(`/api/schedule/rooms/${room.id}`, { name: 'Rose Garden', active: true }));
    expect((await listed(cls.id)).room).toBe('Rose Garden');
    const other = await newRoom();
    await refused(staff.put(`/api/schedule/rooms/${other.id}`, { name: 'ROSE GARDEN', active: true }), 409, 'already has a room with that name');
    await refused(staff.put(`/api/schedule/rooms/${room.id}`, { name: 'Rose Garden', active: false }), 409, /uses this room/);
    await refused(staff.put('/api/schedule/rooms/ROOM-NONE', { name: 'X', active: true }), 404, 'Room ROOM-NONE not found');
  });

  it('hold one class at a time, even when two are created at once', async () => {
    const room = await newRoom();
    const attempts = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      staff.post('/api/schedule/classes', details({ name: `Racer ${index}`, roomId: room.id }))));
    expect(attempts.map((attempt) => attempt.status).sort()).toEqual([201, 409, 409, 409]);
    // Back to back is fine, and so is another day.
    await newClass({ roomId: room.id, startTime: '19:15' });
    const other = await newClass({ roomId: room.id, days: ['Tue'] });
    await refused(staff.put(`/api/schedule/classes/${other.id}`, details({ roomId: room.id, days: ['Tue', 'Wed'] })), 409, /is taken at that time by "Racer \d" \(Mon, Wed, 06:30 PM - 07:15 PM\)/);
  });
});

describe('instructors', () => {
  it('teach one class at a time', async () => {
    const instructor = await newInstructor();
    await newClass({ name: 'Taken', instructorId: instructor.id });
    await refused(staff.post('/api/schedule/classes', details({ instructorId: instructor.id, startTime: '19:00' })), 409, /already teaches "Taken"/);
    const free = await newClass({ instructorId: instructor.id, startTime: '19:15' });
    await refused(staff.put(`/api/schedule/classes/${free.id}`, details({ instructorId: instructor.id, startTime: '19:00' })), 409, /already teaches "Taken"/);
  });

  it('are renamed on their classes, and leave only when they teach and cover nothing', async () => {
    const [instructor, substitute] = [await newInstructor(), await newInstructor()];
    const cls = await newClass({ instructorId: instructor.id });
    const renamed = await ok(staff.put(`/api/schedule/instructors/${instructor.id}`, { name: 'Noor Khan', specialties: ['HIIT'], active: true }));
    expect(renamed).toMatchObject({ id: instructor.id, name: 'Noor Khan', specialties: ['HIIT'] });
    expect(await listed(cls.id)).toMatchObject({ trainer: 'Noor Khan', instructorSpecialties: ['HIIT'] });

    const leave = (id: string) => staff.put(`/api/schedule/instructors/${id}`, { name: 'Gone', specialties: [], active: false });
    await refused(leave(instructor.id), 409, /They teach "Evening Flow"/);
    const request = await ok(staff.post('/api/schedule/substitutions', { classId: cls.id, date: next('Mon'), substituteId: substitute.id }), 201);
    await refused(leave(substitute.id), 409, `They are the substitute for a class on ${next('Mon')}`);
    await ok(staff.patch(`/api/schedule/substitutions/${request.id}`, { status: 'open' }));
    expect((await ok(leave(substitute.id))).active).toBe(false);
    await refused(leave('INS-NONE'), 404, 'Instructor INS-NONE not found');
    await refused(staff.post('/api/schedule/instructors', { name: 'X', specialties: [] }), 400, 'Enter the instructor');
    await refused(staff.post('/api/schedule/instructors', { name: 'Xavier', specialties: ['Chess'] }), 400, 'Choose specialties');
  });
});

describe('substitutes', () => {
  it('are requested, assigned, dropped, and cancelled, with every step in the history', async () => {
    const [instructor, substitute] = [await newInstructor(), await newInstructor()];
    const cls = await newClass({ instructorId: instructor.id });
    const monday = next('Mon');
    const request = await ok(staff.post('/api/schedule/substitutions', { classId: cls.id, date: monday }), 201);
    expect(request).toMatchObject({ id: expect.stringMatching(/^SUB-/), status: 'open', instructorId: instructor.id, substituteId: null });
    // Nobody covers it yet, so members see no change.
    expect(await listed(cls.id)).not.toHaveProperty('substitutes');

    const route = `/api/schedule/substitutions/${request.id}`;
    await refused(staff.patch(route, { status: 'open' }), 409, 'A request that is open cannot become open');
    await refused(staff.patch(route, { status: 'assigned' }), 400, 'from the roster');
    await refused(staff.patch(route, { status: 'assigned', substituteId: 'INS-NONE' }), 400, 'from the roster');
    await refused(staff.patch(route, { status: 'assigned', substituteId: instructor.id }), 409, 'own instructor');
    await refused(staff.patch(route, { status: 'lost' }), 400, 'open, assigned or cancelled');
    expect(await ok(staff.patch(route, { status: 'assigned', substituteId: substitute.id }))).toMatchObject({ status: 'assigned', substituteId: substitute.id });
    const later = next('Wed', monday);
    await ok(staff.post('/api/schedule/substitutions', { classId: cls.id, date: later, substituteId: substitute.id }), 201);
    expect((await listed(cls.id)).substitutes).toEqual([{ date: monday, trainer: substitute.name }, { date: later, trainer: substitute.name }]);

    await refused(staff.patch(route, { status: 'assigned', substituteId: substitute.id }), 409, 'cannot become assigned');
    expect(await ok(staff.patch(route, { status: 'open' }))).toMatchObject({ status: 'open', substituteId: null });
    const ended = await ok(admin.patch(route, { status: 'cancelled' }));
    expect(ended.history).toEqual([
      { at: expect.any(String), action: 'requested', by: staffEmail },
      { at: expect.any(String), action: 'assigned', by: staffEmail, substituteId: substitute.id },
      { at: expect.any(String), action: 'reopened', by: staffEmail, substituteId: substitute.id },
      { at: expect.any(String), action: 'cancelled', by: 'admin@suite.test' }
    ]);
    await refused(staff.patch(route, { status: 'open' }), 409, 'A request that is cancelled cannot become open');
    // The date is free for a new request.
    await ok(staff.post('/api/schedule/substitutions', { classId: cls.id, date: monday }), 201);
    await refused(staff.patch('/api/schedule/substitutions/SUB-NONE', { status: 'open' }), 404, 'Substitute request SUB-NONE not found');
  });

  it('are requested for a coming date of an active class that has an instructor', async () => {
    const instructor = await newInstructor();
    const cls = await newClass({ instructorId: instructor.id });
    const post = (body: object) => staff.post('/api/schedule/substitutions', body);
    await refused(post({ classId: 'CLS-NONE', date: next('Mon') }), 404, 'Class CLS-NONE not found');
    await refused(post({ classId: cls.id, date: next('Tue') }), 400, `does not meet on ${next('Tue')}. It meets on Mon, Wed`);
    await refused(post({ classId: cls.id, date: addDays(todayUtc(), -7) }), 400, 'has not passed');
    await refused(post({ classId: cls.id, date: '2099-02-30' }), 400, 'Choose a date');
    await refused(post({ classId: (await newClass()).id, date: next('Mon') }), 409, 'has no instructor');
    await ok(post({ classId: cls.id, date: next('Mon') }), 201);
    await refused(post({ classId: cls.id, date: next('Mon') }), 409, 'already a substitute request');

    await ok(staff.patch(`/api/schedule/classes/${cls.id}/status`, { status: 'cancelled' }));
    await refused(post({ classId: cls.id, date: next('Wed') }), 409, 'The class is cancelled');
    // Cancelling the class ended its request.
    const [ended] = (await plan()).substitutions.filter((request: { classId: string }) => request.classId === cls.id);
    expect(ended).toMatchObject({ status: 'cancelled', history: [{ action: 'requested' }, { action: 'cancelled' }] });
  });

  it('must be free at that time on that date, and are busy once assigned', async () => {
    const [instructor, busy, retired] = [await newInstructor(), await newInstructor(), await newInstructor()];
    await ok(staff.put(`/api/schedule/instructors/${retired.id}`, { name: retired.name, specialties: [], active: false }));
    const cls = await newClass({ name: 'Covered', instructorId: instructor.id });
    const own = await newClass({ name: 'Own', instructorId: busy.id, days: ['Mon'], startTime: '19:00' });
    const monday = next('Mon');
    const cover = (date: string, substituteId: string, classId = cls.id) => staff.post('/api/schedule/substitutions', { classId, date, substituteId });
    await refused(cover(monday, retired.id), 409, 'is not teaching at the moment');
    await refused(cover(monday, busy.id), 409, `already teaches "Own" (Mon, 07:00 PM - 07:45 PM) at that time on ${monday}`);

    // Free on Monday once someone else is asked to teach their own class.
    const absent = await ok(staff.post('/api/schedule/substitutions', { classId: own.id, date: monday }), 201);
    const covering = await ok(cover(monday, busy.id), 201);
    await refused(staff.patch(`/api/schedule/substitutions/${absent.id}`, { status: 'cancelled' }), 409, `${busy.name} now teaches "Covered"`);
    // The instructor away on Monday could take the other class, but not a weekly one at the time they cover.
    await refused(staff.post('/api/schedule/classes', details({ days: ['Mon'], startTime: '18:00', durationMinutes: 40, instructorId: busy.id })),
      409, `already teaches "Covered" (Mon, Wed, 06:30 PM - 07:15 PM) at that time on ${monday}`);
    await newClass({ days: ['Tue'], instructorId: busy.id });
    await newClass({ days: ['Mon'], startTime: '08:00', instructorId: busy.id });

    // The covered class keeps its time and instructor while a request is live; other edits are fine.
    await refused(staff.put(`/api/schedule/classes/${cls.id}`, details({ instructorId: instructor.id, startTime: '17:00' })), 409, /upcoming substitute requests/);
    await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ name: 'Renamed', instructorId: instructor.id })));
    await ok(staff.patch(`/api/schedule/substitutions/${covering.id}`, { status: 'cancelled' }));
    await ok(staff.put(`/api/schedule/classes/${cls.id}`, details({ instructorId: instructor.id, startTime: '17:00' })));
    await ok(staff.patch(`/api/schedule/substitutions/${absent.id}`, { status: 'cancelled' }));
  });
});

describe('the demo reset', () => {
  it('replaces the plan with the seeded classes, rooms, and instructors', async () => {
    await newClass();
    await ok(admin.post('/api/seed/reset'));
    const after = await plan();
    expect(after.classes.map((cls: { id: string }) => cls.id).sort()).toEqual(['CLS-1', 'CLS-2', 'CLS-3', 'CLS-4', 'CLS-5']);
    expect(after.rooms).toHaveLength(5);
    expect(after.substitutions).toEqual([]);
  });
});
