// Correctness fixes from the 2026-12-24 review: membership changes keep the staff's notes and log what they did in
// the membership's activity; changes to one member never overwrite each other; activation and renewal set the
// right dates; membership dates follow the studio's clock, not UTC; and the staff editor changes a status only by
// suspending or lifting a suspension.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clock, localDay, localTime, studioTimeZone } from '../../src/application/clock.js';
import type { Repositories } from '../../src/application/persistence.js';
import { recordCheckIn } from '../../src/attendance.js';
import type { Member } from '../../src/types.js';
import type { ApiClient } from '../helpers/client.js';
import { activeMember, enrollmentBody, enrollMember, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { ApiClient as Client } from '../helpers/client.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;

const KOLKATA = 'Asia/Kolkata';
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const utcToday = () => new Date().toISOString().slice(0, 10);
const path = (member: EnrolledMember) => `/api/members/${member.memberId}`;
const stored = async (member: EnrolledMember): Promise<Member> => (await repos.members.findById(server.ctx, member.memberId))!;
const texts = (member: Member) => (member.membership.activity ?? []).map(({ text }) => text);

/** Stores the member with `membership` changed, as no API can (a past start date, a stale state). */
async function setMembership(member: EnrolledMember, membership: Partial<Member['membership']>): Promise<void> {
  const current = await stored(member);
  await repos.members.save(server.ctx, { ...current, membership: { ...current.membership, ...membership } });
}

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the studio\'s clock', () => {
  it('dates and times a moment by a time zone, not by UTC', () => {
    const lateEvening = new Date('2027-03-01T20:00:00.000Z');
    expect(localDay(lateEvening, KOLKATA)).toBe('2027-03-02');
    expect(localTime(lateEvening, KOLKATA)).toBe('01:30 AM');
    expect(localDay(lateEvening, 'UTC')).toBe('2027-03-01');
  });

  it('uses the main location\'s time zone, or Kolkata\'s for a studio without locations', async () => {
    expect(await studioTimeZone(server.ctx, repos)).toBe(KOLKATA);
    const empty = { ...repos, locations: { ...repos.locations, list: async () => [] } } as unknown as Repositories;
    expect(await studioTimeZone(server.ctx, empty)).toBe(KOLKATA);
  });

  it('dates a visit and the streak by the studio\'s clock', () => {
    const member = { attendanceStreak: 4, totalCheckIns: 9, recentVisits: [{ id: 'v', date: '2027-03-01', time: '07:00 AM', activity: 'Yoga' }] } as unknown as Member;
    // 20:00 UTC on 1 March is 1:30 AM on 2 March in Kolkata: the day after the last visit.
    const visited = recordCheckIn(member, 'Desk', KOLKATA, new Date('2027-03-01T20:00:00.000Z'));
    expect(visited.recentVisits[0]).toMatchObject({ date: '2027-03-02', time: '01:30 AM', activity: 'Desk' });
    expect(visited.attendanceStreak).toBe(5);
    expect(recordCheckIn(member, 'Desk', 'UTC', new Date('2027-03-01T20:00:00.000Z')).attendanceStreak).toBe(4);
    expect(recordCheckIn({ ...member, recentVisits: undefined, attendanceStreak: undefined, totalCheckIns: undefined } as unknown as Member, 'Desk').attendanceStreak).toBe(1);
  });

  it('refuses a start date that has passed at the studio, though UTC has not reached the studio\'s date yet', async () => {
    // At 20:00 UTC it is already tomorrow in Kolkata, so today's UTC date has passed there.
    vi.spyOn(clock, 'now').mockReturnValue(new Date(`${utcToday()}T20:00:00.000Z`));
    const refused = await new Client(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ startDate: utcToday() }));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Select today or a future membership start date');
  });

  it('starts a pause on the studio\'s date and ends a term at the end of the studio\'s day', async () => {
    const member = await activeMember(server, admin);
    const kolkataTomorrow = addDays(utcToday(), 1);
    vi.spyOn(clock, 'now').mockReturnValue(new Date(`${utcToday()}T20:00:00.000Z`));
    const paused = await member.client.post(`${path(member)}/freeze`, { endDate: addDays(kolkataTomorrow, 20), reason: 'travel' });
    expect(paused.status, paused.text).toBe(200);
    expect(paused.body.data.membership.freeze.startDate).toBe(kolkataTomorrow);
    expect((await member.client.post(`${path(member)}/resume`)).status).toBe(200);

    // A term that ended on UTC's date has ended at the studio, where it is already the next day.
    await setMembership(member, { endDate: utcToday() });
    expect((await admin.get(path(member))).body.data.membership.status).toBe('expired');
  });
});

describe('the staff\'s notes and the membership\'s activity', () => {
  it('keeps the notes through every membership change, and logs each change instead', async () => {
    const member = await activeMember(server, admin);
    expect((await admin.put(path(member), { membership: { notes: 'Prefers the 6 AM slot' } })).status).toBe(200);
    const steps: Array<[string, object]> = [
      ['freeze', { endDate: addDays(localDay(new Date(), KOLKATA), 20), reason: 'travel' }],
      ['resume', {}],
      ['upgrade', { tier: 'Platinum' }],
      ['cancel-plan-change', {}],
      ['downgrade', { tier: 'Silver' }],
      ['cancel-plan-change', {}],
      ['cancel', { reason: 'price', retentionOffer: 'downgrade', offerTier: 'Silver' }],
      ['cancel-plan-change', {}],
      ['cancel', { reason: 'other', retentionOffer: 'declined' }]
    ];
    for (const [action, body] of steps) {
      const response = await member.client.post(`${path(member)}/${action}`, body);
      expect(response.status, `${action}: ${response.text}`).toBe(200);
    }
    const after = await stored(member);
    expect(after.membership.notes).toBe('Prefers the 6 AM slot');
    expect(texts(after)).toEqual([
      'Enrollment captured. Payment setup is required before activation or studio access.',
      expect.stringMatching(/^Activated after payment was collected outside the app\. The term runs /),
      expect.stringMatching(/^Access pause scheduled from /),
      'Membership access pause ended. Payment processing is not configured.',
      expect.stringMatching(/^Upgrade to Platinum scheduled for /),
      'Scheduled plan change cancelled.',
      expect.stringMatching(/will switch to Silver on /),
      'Scheduled plan change cancelled.',
      expect.stringMatching(/^Retention downgrade to Silver scheduled for /),
      'Scheduled plan change cancelled.',
      expect.stringMatching(/^Cancellation requested for /)
    ]);
  });

  it('logs the retention pause, and keeps the last 50 entries', async () => {
    const member = await activeMember(server, admin);
    await setMembership(member, { activity: Array.from({ length: 50 }, (_, index) => ({ at: '2027-01-01T00:00:00.000Z', text: `Old ${index}` })) });
    expect((await member.client.post(`${path(member)}/cancel`, { reason: 'injury', retentionOffer: 'pause' })).status).toBe(200);
    const after = texts(await stored(member));
    expect(after).toHaveLength(50);
    expect(after[0]).toBe('Old 1');
    expect(after.at(-1)).toMatch(/^Membership pause accepted until /);
  });
});

describe('changes to one member at once', () => {
  it('keeps every change when staff edits and the member\'s own changes arrive together', async () => {
    const member = await activeMember(server, admin);
    const end = addDays(localDay(new Date(), KOLKATA), 20);
    const responses = await Promise.all([
      admin.put(path(member), { membership: { notes: 'First note' } }),
      member.client.post(`${path(member)}/freeze`, { endDate: end, reason: 'travel' }),
      member.client.put(path(member), { phone: '+91 98450 00000' }),
      admin.get('/api/members')
    ]);
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    const after = await stored(member);
    expect(after.membership.notes).toBe('First note');
    expect(after.membership.freeze?.endDate).toBe(end);
    expect(after.phone).toBe('+91 98450 00000');
  });

  it('runs the scheduled lifecycle job in each studio\'s unit of work, without losing a change made meanwhile', async () => {
    const member = await activeMember(server, admin);
    await setMembership(member, { endDate: addDays(localDay(new Date(), KOLKATA), -3) });
    server.runLifecycleTick();
    expect((await admin.put(path(member), { membership: { notes: 'Called them' } })).status).toBe(200);
    await vi.waitFor(async () => expect((await stored(member)).membership.status).toBe('expired'));
    expect((await stored(member)).membership.notes).toBe('Called them');
  });
});

describe('activation dates', () => {
  it('starts a pending enrollment today when its start date has passed, so the first month is whole', async () => {
    const member = await enrollMember(server);
    const today = localDay(new Date(), KOLKATA);
    await setMembership(member, { startDate: addDays(today, -10), endDate: addDays(today, 20) });
    const activated = await admin.post(`${path(member)}/activate`, { offlinePaymentConfirmed: true });
    expect(activated.status, activated.text).toBe(200);
    expect(activated.body.data.membership).toMatchObject({ status: 'active', paymentStatus: 'paid', startDate: today });
    const nextMonth = new Date(`${today}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    expect(activated.body.data.membership.endDate.slice(0, 7)).toBe(nextMonth.toISOString().slice(0, 7));
  });

  it('keeps a future start date and its term', async () => {
    const start = addDays(localDay(new Date(), KOLKATA), 5);
    const member = await enrollMember(server, { startDate: start });
    const before = (await stored(member)).membership;
    const activated = await admin.post(`${path(member)}/activate`, { offlinePaymentConfirmed: true });
    expect(activated.body.data.membership).toMatchObject({ startDate: start, endDate: before.endDate });
  });
});

describe('renewal', () => {
  it('takes the membership back from a requested cancellation, so the renewed term is not cancelled', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.post(`${path(member)}/cancel`, { reason: 'price', retentionOffer: 'declined' })).status).toBe(200);
    const renewed = await admin.post(`${path(member)}/renew`, { offlinePaymentConfirmed: true, months: 2 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewed.body.data.membership.cancellation).toBeUndefined();
    expect(renewed.body.data.membership.status).toBe('active');
    expect(texts(renewed.body.data).at(-1)).toMatch(/^Renewed for 2 months after payment was collected outside the app, to .*\. The cancellation was withdrawn\.$/);
  });

  it('brings back a completed cancellation, and keeps a pause that covers today', async () => {
    const lapsed = await activeMember(server, admin);
    const today = localDay(new Date(), KOLKATA);
    await setMembership(lapsed, { status: 'cancelled', endDate: addDays(today, -5), cancellation: { status: 'completed', effectiveDate: addDays(today, -5) } });
    const back = await admin.post(`${path(lapsed)}/renew`, { offlinePaymentConfirmed: true, months: 1 });
    expect(back.body.data.membership).toMatchObject({ status: 'active' });
    expect(back.body.data.membership.cancellation).toBeUndefined();

    const paused = await activeMember(server, admin);
    expect((await paused.client.post(`${path(paused)}/freeze`, { endDate: addDays(today, 20), reason: 'medical' })).status).toBe(200);
    const renewed = await admin.post(`${path(paused)}/renew`, { offlinePaymentConfirmed: true, months: 1 });
    expect(renewed.body.data.membership.status).toBe('frozen');
    expect(texts(renewed.body.data).at(-1)).toMatch(/^Renewed for 1 month after payment was collected outside the app, to [0-9-]+\.$/);
  });
});

describe('the staff editor and the membership status', () => {
  it('suspends a current or paused membership and lifts a suspension, logging each', async () => {
    const member = await activeMember(server, admin);
    const suspended = await admin.put(path(member), { membership: { status: 'suspended' } });
    expect(suspended.status, suspended.text).toBe(200);
    expect(texts(suspended.body.data).at(-1)).toBe('Membership suspended by staff.');
    const lifted = await admin.put(path(member), { membership: { status: 'active' } });
    expect(lifted.status, lifted.text).toBe(200);
    expect(texts(lifted.body.data).at(-1)).toBe('Suspension lifted by staff.');

    const today = localDay(new Date(), KOLKATA);
    expect((await member.client.post(`${path(member)}/freeze`, { endDate: addDays(today, 20), reason: 'travel' })).status).toBe(200);
    expect((await admin.put(path(member), { membership: { status: 'suspended' } })).status).toBe(200);
  });

  it.each(['frozen', 'cancelled', 'expired', 'pending'])('refuses to set %s, which has its own action', async (status) => {
    const member = await activeMember(server, admin);
    const response = await admin.put(path(member), { membership: { status } });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Change that status with its own action: pause, resume, cancel, activate, or renew');
  });

  it('answers 404 for a member that does not exist', async () => {
    expect((await admin.put('/api/members/MEM-NOPE', { membership: { notes: 'x' } })).status).toBe(404);
    expect((await admin.post('/api/members/MEM-NOPE/renew', { offlinePaymentConfirmed: true, months: 1 })).status).toBe(404);
  });
});
