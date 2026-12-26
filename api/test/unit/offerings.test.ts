// Offerings (#72): recovery amenities booked in time slices with monthly caps by tier, personal-training credits
// and sessions, and the no-show and late-cancellation policy.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addDays, creditLots, DEFAULT_POLICY, instantOf, isLate, localDay, slotTimes, standing
} from '../../src/application/offerings.js';
import type { Repositories } from '../../src/application/persistence.js';
import type { PtCreditEntry, RecoveryBooking, RecoveryService } from '../../src/types.js';
import type { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollMember, setPlan, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;
let owner: ApiClient;
let instructorId: string;

const OPEN = { Basic: null, Silver: null, Gold: null, Platinum: null, VIP: null };
const serviceBody = (overrides: object = {}) => ({
  name: `Sauna ${Math.random().toString(36).slice(2, 7)}`, description: 'Dry heat', slotMinutes: 30, units: 2, opensAt: '00:00', closesAt: '23:30',
  monthlyCaps: OPEN, ...overrides
});
/** A day well ahead, so its slots have not started and are outside every cutoff. */
const day = (ahead = 3): string => addDays(new Date().toISOString().slice(0, 10), ahead);
const policy = (overrides: object = {}) => admin.put('/api/offerings/policy', { ...DEFAULT_POLICY, ...overrides });

async function newService(overrides: object = {}): Promise<RecoveryService> {
  const response = await staff.post('/api/offerings/recovery', serviceBody(overrides));
  expect(response.status, response.text).toBe(201);
  return response.body.data;
}

const book = (member: EnrolledMember, service: RecoveryService, date = day(), startTime = '10:00') =>
  member.client.post(`/api/offerings/recovery/${service.id}/book`, { date, startTime });

async function grant(member: EnrolledMember, credits: number, expiresInDays: number | null = null) {
  const response = await staff.post('/api/offerings/pt/credits', { memberId: member.memberId, credits, expiresInDays, note: `${credits} pack` });
  expect(response.status, response.text).toBe(201);
  return response.body.data;
}

const session = (member: EnrolledMember, overrides: object = {}) => staff.post('/api/offerings/pt/sessions', {
  memberId: member.memberId, instructorId, date: day(), startTime: '07:00', durationMinutes: 60, ...overrides
});

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
  ({ client: staff } = await createStaff(server, admin));
  ({ client: owner } = await createStaff(server, admin, 'franchise-owner'));
  instructorId = (await staff.post('/api/schedule/instructors', { name: 'Coach Offerings', specialties: [] })).body.data.id;
});

beforeEach(async () => {
  await policy();
});

describe('the rules', () => {
  it('cut a day into slots that end by closing', () => {
    expect(slotTimes({ opensAt: '06:00', closesAt: '07:30', slotMinutes: 45 })).toEqual(['06:00', '06:45']);
    expect(slotTimes({ opensAt: '06:00', closesAt: '07:20', slotMinutes: 45 })).toEqual(['06:00']);
  });

  it('read a location\'s clock in its own time zone', () => {
    expect(instantOf('2026-07-01', '10:00', 'America/New_York').toISOString()).toBe('2026-07-01T14:00:00.000Z');
    expect(instantOf('2026-12-01', '10:00', 'America/New_York').toISOString()).toBe('2026-12-01T15:00:00.000Z');
    expect(instantOf('2026-12-01', '10:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-01T04:30:00.000Z');
    expect(localDay(new Date('2026-12-01T20:00:00.000Z'), 'Asia/Kolkata')).toBe('2026-12-02');
    expect(isLate(new Date('2026-12-01T12:00:00.000Z'), new Date('2026-12-01T09:00:00.000Z'), DEFAULT_POLICY)).toBe(true);
    expect(isLate(new Date('2026-12-01T14:00:00.000Z'), new Date('2026-12-01T09:00:00.000Z'), DEFAULT_POLICY)).toBe(false);
  });

  it('count strikes in the window, and block for a while after the limit', () => {
    const missed = (date: string, late = false) => ({ date, status: late ? 'cancelled' as const : 'no-show' as const, ...(late && { lateCancellation: true }) });
    const rules = { cancelCutoffHours: 4, noShowLimit: 2, windowDays: 30, blockDays: 7 };
    expect(standing([missed('2026-12-20')], rules, '2026-12-26')).toEqual({ strikes: 1, blockedUntil: null });
    expect(standing([missed('2026-12-20'), missed('2026-12-24', true), missed('2026-10-01')], rules, '2026-12-26'))
      .toEqual({ strikes: 2, blockedUntil: '2026-12-31' });
    expect(standing([missed('2026-12-01'), missed('2026-12-10')], rules, '2026-12-26')).toEqual({ strikes: 2, blockedUntil: null });
    expect(standing([{ date: '2026-12-20', status: 'attended' }, missed('2026-12-27')], rules, '2026-12-26')).toEqual({ strikes: 0, blockedUntil: null });
    expect(standing([missed('2026-12-27', true)], rules, '2026-12-26')).toEqual({ strikes: 1, blockedUntil: null });
  });

  it('keep credits in lots by their last day, the soonest first and the ones that never end last', () => {
    const entry = (credits: number, expiresOn: string | null): PtCreditEntry =>
      ({ id: String(Math.random()), memberId: 'M', credits, reason: 'package', expiresOn, at: '', by: '', note: '' });
    const lots = creditLots([entry(5, null), entry(3, '2027-02-01'), entry(-1, '2027-02-01'), entry(4, '2026-12-01'), entry(2, '2027-01-01'), entry(-2, '2027-01-01')], '2026-12-26');
    expect(lots).toEqual([{ expiresOn: '2027-02-01', credits: 2 }, { expiresOn: null, credits: 5 }]);
  });
});

describe('the policy', () => {
  it('starts as the default, and only an admin changes it', async () => {
    expect((await owner.get('/api/offerings/policy')).body.data).toEqual(DEFAULT_POLICY);
    expect((await policy({ blockDays: 10 })).body.data).toEqual({ ...DEFAULT_POLICY, blockDays: 10 });
    expect((await staff.get('/api/offerings/policy')).body.data.blockDays).toBe(10);
    expect((await staff.put('/api/offerings/policy', DEFAULT_POLICY)).status).toBe(403);
    expect((await policy({ noShowLimit: 0 })).body.error).toBe('Enter from 1 to 20 strikes');
  });
});

describe('recovery services', () => {
  it('are added at the main location, edited, and shown to members only while offered', async () => {
    const service = await newService();
    const [main] = await repos.locations.list(server.ctx);
    expect(service).toMatchObject({ locationId: main.id, active: true, units: 2 });
    const paused = await staff.put(`/api/offerings/recovery/${service.id}`, serviceBody({ name: service.name, units: 3, active: false }));
    expect(paused.body.data).toMatchObject({ units: 3, active: false, createdAt: service.createdAt });
    expect((await staff.put(`/api/offerings/recovery/${service.id}`, serviceBody({ name: service.name }))).body.data.active).toBe(false);
    const member = await activeMember(server, admin);
    expect((await member.client.get('/api/offerings/recovery')).body.data.map((one: RecoveryService) => one.id)).not.toContain(service.id);
    expect((await owner.get('/api/offerings/recovery')).body.data.map((one: RecoveryService) => one.id)).toContain(service.id);
    expect((await member.client.get(`/api/offerings/recovery/${service.id}/slots?date=${day()}`)).status).toBe(404);
    expect((await book(member, service)).status).toBe(404);

    expect((await owner.post('/api/offerings/recovery', serviceBody())).status).toBe(403);
    expect((await staff.put('/api/offerings/recovery/RCV-NOWHERE', serviceBody())).status).toBe(404);
    expect((await staff.post('/api/offerings/recovery', serviceBody({ opensAt: '10:00', closesAt: '10:15' }))).body.error).toBe('It must be open for at least one slot');
    expect((await staff.post('/api/offerings/recovery', serviceBody({ slotMinutes: 20 }))).body.error).toBe('Slots are 15, 30, 45, or 60 minutes');
  });
});

describe('recovery bookings', () => {
  it('take the first free unit of a slot until it is full, and show what is left', async () => {
    const service = await newService({ units: 2 });
    const [first, second, third] = [await activeMember(server, admin), await activeMember(server, admin), await activeMember(server, admin)];
    const booked = await book(first, service);
    expect(booked.status, booked.text).toBe(201);
    expect(booked.body.data).toMatchObject({ unit: 1, status: 'booked', serviceName: service.name, memberId: first.memberId });
    expect((await book(second, service)).body.data.unit).toBe(2);
    const full = await book(third, service);
    expect([full.status, full.body.error]).toEqual([409, 'That slot is full']);
    const slots = (await third.client.get(`/api/offerings/recovery/${service.id}/slots?date=${day()}`)).body.data;
    expect(slots.find((slot: { startTime: string }) => slot.startTime === '10:00')).toEqual({ startTime: '10:00', free: 0 });
    expect(slots.find((slot: { startTime: string }) => slot.startTime === '10:30')).toEqual({ startTime: '10:30', free: 2 });
    expect((await third.client.get(`/api/offerings/recovery/${service.id}/slots?date=soon`)).body.error).toBe('Choose a date');

    const roster = (await owner.get(`/api/offerings/recovery/bookings?date=${day()}`)).body.data.filter((one: RecoveryBooking) => one.serviceId === service.id);
    expect(roster.map((one: RecoveryBooking) => one.unit)).toEqual([1, 2]);
    expect((await owner.get('/api/offerings/recovery/bookings')).status).toBe(200);
  });

  it('refuse a slot off the grid, one that started, one too far ahead, a second booking at once, and staff', async () => {
    const service = await newService();
    const member = await activeMember(server, admin);
    expect((await book(member, service, day(), '10:10')).body.error).toBe(`${service.name} has no slot at 10:10`);
    expect((await book(member, service, day(-1))).body.error).toBe('That slot has already started');
    expect((await book(member, service, day(20))).body.error).toBe('Slots can be booked up to 14 days ahead');
    expect((await book(member, service)).status).toBe(201);
    const other = await newService();
    expect((await book(member, other)).body.error).toBe('You already have a booking at that time');
    expect((await staff.post(`/api/offerings/recovery/${service.id}/book`, { date: day(), startTime: '11:00' })).status).toBe(403);
    const pending = await enrollMember(server);
    expect((await book(pending, service, day(), '11:00')).body.error).toBe('Your membership must be active and paid to book');
  });

  it('keep each tier to its monthly cap', async () => {
    const capped = await newService({ monthlyCaps: { ...OPEN, Gold: 1 } });
    const none = await newService({ monthlyCaps: { ...OPEN, Gold: 0 } });
    const member = await activeMember(server, admin);
    expect((await book(member, none)).body.error).toBe(`${none.name} is not included in the Gold plan`);
    expect((await book(member, capped, day(), '08:00')).status).toBe(201);
    expect((await book(member, capped, day(), '09:00')).body.error).toBe(`Your plan includes 1 ${capped.name} bookings a month, and you have used them`);
  });

  it('are cancelled by their member or staff, inside the cutoff as a strike, but not once started', async () => {
    const service = await newService({ units: 3 });
    const member = await activeMember(server, admin);
    const other = await activeMember(server, admin);
    const early = (await book(member, service, day(), '12:00')).body.data;
    const cancelled = await member.client.post(`/api/offerings/recovery/bookings/${early.id}/cancel`);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled' });
    expect(cancelled.body.data.lateCancellation).toBeUndefined();
    expect((await member.client.post(`/api/offerings/recovery/bookings/${early.id}/cancel`)).body.error).toBe('The booking is already cancelled');

    await policy({ cancelCutoffHours: 72 });
    const late = (await book(member, service, day(1), '12:00')).body.data;
    expect((await other.client.post(`/api/offerings/recovery/bookings/${late.id}/cancel`)).status).toBe(404);
    expect((await staff.post(`/api/offerings/recovery/bookings/${late.id}/cancel`)).body.data).toMatchObject({ status: 'cancelled', lateCancellation: true });
    expect((await member.client.get('/api/offerings/me')).body.data.strikes).toBe(1);

    const started = await stored(member, service, day(-1));
    expect((await staff.post(`/api/offerings/recovery/bookings/${started.id}/cancel`)).body.error).toBe('The booking has already started. Staff mark it attended or missed');
    expect((await staff.post('/api/offerings/recovery/bookings/RCB-NOWHERE/cancel')).status).toBe(404);
  });

  it('are marked attended or missed once they have happened, and enough misses block booking for a while', async () => {
    await policy({ noShowLimit: 2, blockDays: 7 });
    const service = await newService();
    const member = await activeMember(server, admin);
    const future = (await book(member, service)).body.data;
    expect((await staff.patch(`/api/offerings/recovery/bookings/${future.id}`, { status: 'attended' })).body.error).toBe('The booking has not happened yet');
    const past = [await stored(member, service, day(-2)), await stored(member, service, day(-1), '11:00')];
    expect((await staff.patch(`/api/offerings/recovery/bookings/${past[0].id}`, { status: 'no-show' })).body.data.status).toBe('no-show');
    expect((await staff.patch(`/api/offerings/recovery/bookings/${past[1].id}`, { status: 'attended' })).body.data.status).toBe('attended');
    expect((await book(member, service, day(), '13:00')).status).toBe(201);
    expect((await staff.patch(`/api/offerings/recovery/bookings/${past[1].id}`, { status: 'no-show' })).status).toBe(200);
    const blocked = await book(member, service, day(), '14:00');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/^After missed or late-cancelled bookings, you can book again from \d{4}-\d{2}-\d{2}$/);
    const mine = (await member.client.get('/api/offerings/me')).body.data;
    expect(mine).toMatchObject({ strikes: 2, blockedUntil: expect.any(String) });

    await member.client.post(`/api/offerings/recovery/bookings/${future.id}/cancel`);
    expect((await staff.patch(`/api/offerings/recovery/bookings/${future.id}`, { status: 'attended' })).body.error).toBe('The booking was cancelled');
    expect((await owner.patch(`/api/offerings/recovery/bookings/${past[0].id}`, { status: 'attended' })).status).toBe(403);
    expect((await staff.patch(`/api/offerings/recovery/bookings/${past[0].id}`, { status: 'late' })).body.error).toBe('Mark it attended or no-show');
  });
});

/** A booking stored directly, for a day the API would not book. */
async function stored(member: EnrolledMember, service: RecoveryService, date: string, startTime = '10:00'): Promise<RecoveryBooking> {
  const booking: RecoveryBooking = {
    id: `RCB-T-${Math.random()}`, serviceId: service.id, locationId: service.locationId, memberId: member.memberId, date, startTime, unit: 1,
    status: 'booked', createdAt: new Date().toISOString()
  };
  await repos.recoveryBookings.insert(server.ctx, booking);
  return booking;
}

describe('personal training', () => {
  it('grants credits for a package paid at the desk, ending after a while or never', async () => {
    const member = await activeMember(server, admin);
    const after = await grant(member, 10, 90);
    expect(after.ptCredits).toBe(10);
    expect(after.ptCreditLots).toEqual([{ expiresOn: addDays(new Date().toISOString().slice(0, 10), 90), credits: 10 }]);
    expect((await grant(member, 2)).ptCreditLots.at(-1)).toEqual({ expiresOn: null, credits: 2 });
    expect((await staff.post('/api/offerings/pt/credits', { memberId: 'MEM-NOWHERE', credits: 1, expiresInDays: null, note: 'x' })).status).toBe(404);
    expect((await owner.post('/api/offerings/pt/credits', { memberId: member.memberId, credits: 1, expiresInDays: null, note: 'x' })).status).toBe(403);
    expect((await staff.post('/api/offerings/pt/credits', { memberId: member.memberId, credits: 0, expiresInDays: null, note: 'x' })).body.error).toBe('Enter from 1 to 200 credits');
  });

  it('books a session with a credit of the lot that ends soonest but still on its day', async () => {
    const member = await activeMember(server, admin);
    expect((await session(member)).body.error).toMatch(/has no personal-training credits to use on/);
    await grant(member, 1, 1);
    await grant(member, 1, 30);
    await grant(member, 1);
    const booked = await session(member);
    expect(booked.status, booked.text).toBe(201);
    expect(booked.body.data).toMatchObject({ status: 'booked', instructorName: 'Coach Offerings', creditExpiresOn: addDays(new Date().toISOString().slice(0, 10), 30) });
    const mine = (await member.client.get('/api/offerings/me')).body.data;
    expect(mine.ptCredits).toBe(2);
    expect(mine.ptSessions.map((one: { id: string }) => one.id)).toEqual([booked.body.data.id]);
    expect((await session(member, { startTime: '07:30' })).body.error).toBe('Coach Offerings has another session at that time');
    expect((await session(member, { startTime: '08:00' })).status).toBe(201);

    const listed = (await owner.get('/api/offerings/pt/sessions')).body.data.map((one: { id: string }) => one.id);
    expect(listed).toContain(booked.body.data.id);
    expect((await owner.get(`/api/offerings/pt/sessions?date=${day(1)}`)).body.data.filter((one: { memberId: string }) => one.memberId === member.memberId)).toEqual([]);
  });

  it('refuses a session for a missing or inactive member, an instructor who is not teaching, or a time that started', async () => {
    const member = await activeMember(server, admin);
    await grant(member, 5);
    expect((await session({ ...member, memberId: 'MEM-NOWHERE' })).status).toBe(404);
    const pending = await enrollMember(server);
    expect((await session(pending)).body.error).toBe('The membership must be active and paid to book a session');
    const resting = (await staff.post('/api/schedule/instructors', { name: 'Resting Coach', specialties: [] })).body.data;
    await staff.put(`/api/schedule/instructors/${resting.id}`, { name: 'Resting Coach', specialties: [], active: false });
    expect((await session(member, { instructorId: resting.id })).body.error).toBe('Choose an instructor who is teaching');
    expect((await session(member, { instructorId: 'INS-NOWHERE' })).status).toBe(400);
    expect((await session(member, { date: day(-1) })).body.error).toBe('Choose a time that has not started');
  });

  it('gives the credit back on a cancellation before the cutoff, keeps it used inside it, and records attendance', async () => {
    const member = await activeMember(server, admin);
    await grant(member, 3);
    const early = (await session(member, { startTime: '15:00' })).body.data;
    const cancelled = await staff.post(`/api/offerings/pt/sessions/${early.id}/cancel`);
    expect(cancelled.body.data.status).toBe('cancelled');
    expect((await staff.get(`/api/offerings/members/${member.memberId}`)).body.data.ptCredits).toBe(3);
    expect((await staff.post(`/api/offerings/pt/sessions/${early.id}/cancel`)).body.error).toBe('The session is already cancelled');
    expect((await staff.patch(`/api/offerings/pt/sessions/${early.id}`, { status: 'attended' })).body.error).toBe('The session was cancelled');

    await policy({ cancelCutoffHours: 72 });
    const late = (await session(member, { startTime: '16:00', date: day(1) })).body.data;
    expect((await staff.post(`/api/offerings/pt/sessions/${late.id}/cancel`)).body.data).toMatchObject({ status: 'cancelled', lateCancellation: true });
    expect((await staff.get(`/api/offerings/members/${member.memberId}`)).body.data.ptCredits).toBe(2);

    const future = (await session(member, { startTime: '17:00' })).body.data;
    expect((await staff.patch(`/api/offerings/pt/sessions/${future.id}`, { status: 'attended' })).body.error).toBe('The session has not happened yet');
    const past = { ...future, id: `PTS-T-${Math.random()}`, date: day(-1) };
    await repos.ptSessions.insert(server.ctx, past);
    expect((await staff.post(`/api/offerings/pt/sessions/${past.id}/cancel`)).body.error).toBe('The session has already started. Mark it attended or missed');
    expect((await staff.patch(`/api/offerings/pt/sessions/${past.id}`, { status: 'attended' })).body.data.status).toBe('attended');
    expect((await staff.post('/api/offerings/pt/sessions/PTS-NOWHERE/cancel')).status).toBe(404);
    expect((await staff.patch('/api/offerings/pt/sessions/PTS-NOWHERE', { status: 'attended' })).status).toBe(404);
  });
});

describe('a member\'s offerings', () => {
  it('are their own to read, staff look them up, and they go with the member', async () => {
    const member = await activeMember(server, admin);
    expect((await staff.get('/api/offerings/me')).status).toBe(403);
    expect((await staff.get('/api/offerings/members/MEM-NOWHERE')).status).toBe(404);
    const service = await newService();
    await book(member, service);
    await grant(member, 2);
    await session(member, { startTime: '18:00' });
    const mine = (await member.client.get('/api/offerings/me')).body.data;
    expect(mine).toMatchObject({ memberId: member.memberId, ptCredits: 1, strikes: 0, blockedUntil: null });
    expect(mine.recoveryBookings).toHaveLength(1);
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(200);
    expect(await repos.recoveryBookings.listForMember(server.ctx, member.memberId)).toEqual([]);
    expect(await repos.ptSessions.listForMember(server.ctx, member.memberId)).toEqual([]);
    expect(await repos.ptCreditEntries.listForMember(server.ctx, member.memberId)).toEqual([]);
  });
});
