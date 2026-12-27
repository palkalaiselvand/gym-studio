// Orientation times trainers offer: staff publish and withdraw them, a member books one and it is confirmed at once,
// one booking per time, and every time is the studio's local time (a free request too).
import { randomBytes } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clock, localMinute } from '../../src/application/clock.js';
import { DuplicateKeyError, type Repositories } from '../../src/application/persistence.js';
import type { OrientationSlot } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, setPlan, signInAdmin, studioDate, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;
let mainId: string;

const later = () => addDays(studioDate(), 3);
const offer = async (overrides: Record<string, unknown> = {}) => {
  const response = await staff.post('/api/orientations/slots', { date: later(), time: '07:30', durationMinutes: 45, trainerName: ` Asha ${randomBytes(2).toString('hex')} `, ...overrides });
  expect(response.status, response.text).toBe(201);
  return response.body.data as OrientationSlot;
};
const openIds = async (member: EnrolledMember) => (await member.client.get('/api/orientations/slots/open')).body.data.map((slot: OrientationSlot) => slot.id);

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
  staff = (await createStaff(server, admin)).client;
  mainId = (await repos.locations.list(server.ctx))[0].id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the studio\'s clock', () => {
  it('shows the day and minute at a place', () => {
    expect(localMinute(new Date('2026-12-27T18:45:00.000Z'), 'Asia/Kolkata')).toBe('2026-12-28 00:15');
    expect(localMinute(new Date('2026-12-27T18:45:00.000Z'), 'UTC')).toBe('2026-12-27 18:45');
  });

  it('decides whether a free request\'s time has passed, at the studio', async () => {
    const member = await activeMember(server, admin);
    // 23:00 UTC is 04:30 the next morning in Kolkata: 03:00 that morning has passed there, 05:00 has not.
    vi.spyOn(clock, 'now').mockReturnValue(new Date('2026-12-27T23:00:00.000Z'));
    const past = await member.client.post('/api/orientations', { preferredDate: '2026-12-28', preferredTime: '03:00' });
    expect([past.status, past.body.error]).toEqual([400, 'Choose a future preferred date and time']);
    expect((await member.client.post('/api/orientations', { preferredDate: '2026-12-28', preferredTime: '05:00' })).status).toBe(201);
  });
});

describe('orientation times (staff)', () => {
  it('are offered at the main location or another, in order, and refused when they are not valid', async () => {
    const first = await offer({ time: '09:00', notes: 'Bring water' });
    expect(first).toMatchObject({ date: later(), time: '09:00', durationMinutes: 45, locationId: mainId, notes: 'Bring water', booking: null });
    expect(first.trainerName).toMatch(/^Asha [0-9a-f]{4}$/);
    expect(first.locationName).toBe((await repos.locations.list(server.ctx))[0].name);
    const earlier = await offer({ time: '06:00', locationId: mainId });
    const sameTime = await offer({ time: '06:00' });
    const listed = (await staff.get('/api/orientations/slots')).body.data.map((slot: OrientationSlot) => slot.id);
    expect(listed.indexOf(earlier.id)).toBeLessThan(listed.indexOf(first.id));
    expect(listed.indexOf(sameTime.id)).toBeLessThan(listed.indexOf(first.id));
    const [a, b] = [earlier.id, sameTime.id].sort();
    expect(listed.indexOf(a)).toBeLessThan(listed.indexOf(b));

    const refusal = async (body: Record<string, unknown>, error: string) => {
      const response = await staff.post('/api/orientations/slots', { date: later(), time: '07:30', durationMinutes: 45, trainerName: 'Asha', ...body });
      expect([response.status, response.body.error]).toEqual([400, error]);
    };
    await refusal({ date: addDays(studioDate(), -1) }, 'Choose a future date and time for the orientation');
    await refusal({ time: '7:30' }, 'Choose a future date and time for the orientation');
    await refusal({ durationMinutes: 10 }, 'The length must be 15 to 180 minutes');
    await refusal({ durationMinutes: 30.5 }, 'The length must be 15 to 180 minutes');
    await refusal({ trainerName: ' ' }, 'Enter the trainer\'s name');
    await refusal({ locationId: 'LOC-NONE' }, 'Choose one of the studio\'s locations');
    const member = await activeMember(server, admin);
    expect((await member.client.post('/api/orientations/slots', { date: later(), time: '07:30', durationMinutes: 45, trainerName: 'Me' })).status).toBe(403);
  });

  it('leave out times that have started, and name a removed location', async () => {
    const id = `ORS-${randomBytes(4).toString('hex')}`;
    await repos.orientationSlots.insert(server.ctx, { id, date: later(), time: '08:00', durationMinutes: 30, trainerName: 'Ravi', locationId: 'LOC-GONE', notes: '', createdAt: '', createdBy: '' });
    await repos.orientationSlots.insert(server.ctx, { id: `${id}-past`, date: addDays(studioDate(), -2), time: '08:00', durationMinutes: 30, trainerName: 'Ravi', locationId: mainId, notes: '', createdAt: '', createdBy: '' });
    const listed: OrientationSlot[] = (await staff.get('/api/orientations/slots')).body.data;
    expect(listed.find((slot) => slot.id === id)).toMatchObject({ locationName: 'A removed location' });
    expect(listed.some((slot) => slot.id === `${id}-past`)).toBe(false);
    await repos.orientationSlots.delete(server.ctx, id);
    await repos.orientationSlots.delete(server.ctx, `${id}-past`);
  });
});

describe('booking an orientation time (members)', () => {
  it('confirms it at once, shows it to staff, and frees it again when cancelled', async () => {
    const slot = await offer({ time: '10:00' });
    const member = await activeMember(server, admin);
    expect(await openIds(member)).toContain(slot.id);
    const booked = await member.client.post(`/api/orientations/slots/${slot.id}/book`, { notes: 'Knee injury last year' });
    expect(booked.status, booked.text).toBe(201);
    expect(booked.body.data).toMatchObject({
      memberId: member.memberId, status: 'confirmed', preferredDate: slot.date, preferredTime: '10:00', slotId: slot.id, trainerName: slot.trainerName, notes: 'Knee injury last year', confirmedAt: expect.any(String)
    });
    expect(await openIds(member)).not.toContain(slot.id);
    expect(((await staff.get('/api/orientations/slots')).body.data as OrientationSlot[]).find((one) => one.id === slot.id)!.booking)
      .toEqual({ requestId: booked.body.data.id, memberId: member.memberId, memberName: booked.body.data.memberName });

    const second = await offer({ time: '11:00' });
    const again = await member.client.post(`/api/orientations/slots/${second.id}/book`, {});
    expect([again.status, again.body.error]).toEqual([409, 'You already have an orientation booked']);
    const other = await activeMember(server, admin);
    const taken = await other.client.post(`/api/orientations/slots/${slot.id}/book`, {});
    expect([taken.status, taken.body.error]).toEqual([409, 'Someone has just booked that time. Choose another.']);

    expect((await member.client.delete(`/api/orientations/${booked.body.data.id}`)).body.data.status).toBe('cancelled');
    expect(await openIds(member)).toContain(slot.id);
    expect((await member.client.delete(`/api/orientations/${booked.body.data.id}`)).status).toBe(404);
  });

  it('is refused for a time that is gone or has passed, or while a request waits', async () => {
    const member = await activeMember(server, admin);
    const gone = await member.client.post('/api/orientations/slots/ORS-NONE/book', {});
    expect([gone.status, gone.body.error]).toEqual([404, 'That orientation time is no longer available']);
    const pending = await member.client.post('/api/orientations', { preferredDate: later(), preferredTime: '12:00' });
    expect(pending.status).toBe(201);
    const slot = await offer({ time: '12:30' });
    const waiting = await member.client.post(`/api/orientations/slots/${slot.id}/book`, {});
    expect([waiting.status, waiting.body.error]).toEqual([409, 'Cancel your pending orientation request first']);
    expect((await member.client.post(`/api/orientations/slots/${slot.id}/book`, { notes: 'x'.repeat(301) })).status).toBe(400);

    // A booked time that has started cannot be cancelled any more.
    const fresh = await activeMember(server, admin);
    const early = await offer({ time: '13:00' });
    const booked = (await fresh.client.post(`/api/orientations/slots/${early.id}/book`, {})).body.data;
    await repos.orientationSlots.save(server.ctx, { ...(await repos.orientationSlots.findById(server.ctx, early.id))!, date: addDays(studioDate(), -1) });
    expect((await fresh.client.delete(`/api/orientations/${booked.id}`)).status).toBe(404);
  });

  it('says so when two members book the same time at once', async () => {
    const slot = await offer({ time: '14:00' });
    const member = await activeMember(server, admin);
    failWhen(repos.orientationRequests, 'insert', () => true, new DuplicateKeyError('slot taken'));
    const raced = await member.client.post(`/api/orientations/slots/${slot.id}/book`, {});
    expect([raced.status, raced.body.error]).toEqual([409, 'Someone has just booked that time. Choose another.']);
  });
});

describe('withdrawing a time', () => {
  it('declines its booking, and answers 404 for a time that is gone', async () => {
    const slot = await offer({ time: '15:00' });
    const member = await activeMember(server, admin);
    const booked = (await member.client.post(`/api/orientations/slots/${slot.id}/book`, {})).body.data;
    expect((await staff.delete(`/api/orientations/slots/${slot.id}`)).status).toBe(200);
    expect((await member.client.get('/api/orientations/me')).body.data.find((one: { id: string }) => one.id === booked.id).status).toBe('declined');
    const gone = await staff.delete(`/api/orientations/slots/${slot.id}`);
    expect([gone.status, gone.body.error]).toEqual([404, 'That orientation time was not found']);
    const unbooked = await offer({ time: '15:30' });
    expect((await staff.delete(`/api/orientations/slots/${unbooked.id}`)).status).toBe(200);
  });
});

describe('failures', () => {
  it('are reported for each orientation-time route', async () => {
    silenceConsole();
    const member = await activeMember(server, admin);
    const slot = await offer({ time: '16:00' });
    failWhen(repos.orientationSlots, 'list');
    expect((await staff.get('/api/orientations/slots')).status).toBe(500);
    expect((await member.client.get('/api/orientations/slots/open')).status).toBe(500);
    expect((await member.client.post(`/api/orientations/slots/${slot.id}/book`, {})).status).toBe(500);
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.orientationSlots, 'insert');
    expect((await staff.post('/api/orientations/slots', { date: later(), time: '16:30', durationMinutes: 30, trainerName: 'A' })).status).toBe(500);
    failWhen(repos.orientationSlots, 'findById');
    expect((await staff.delete(`/api/orientations/slots/${slot.id}`)).status).toBe(500);
  });
});
