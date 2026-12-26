// Loyalty and perks (#74): points earned at check-in, perk coupons bought with them and checked once at the desk,
// referral codes that reward both members, and the perk catalog that replaced the studio record's static perks.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHECK_IN_POINTS, REFERRAL_POINTS, REFERRALS_PER_30_DAYS, referralCodeFor, streakOf, weekOf } from '../../src/application/loyalty.js';
import type { Repositories } from '../../src/application/persistence.js';
import type { LoyaltyEntry, Perk } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activateMember, activeMember, createStaff, enrollMember, enrollmentBody, setPlan, signInAdmin, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;

const perkBody = (overrides: object = {}) => ({
  merchantName: 'Ridge & Root Coffee', category: 'Coffee', offer: 'Free oat milk', benefit: 'With any drink', pointsCost: 20, validDays: 30,
  limitPerMember: 2, ...overrides
});

async function newPerk(overrides: Partial<Perk> = {}): Promise<Perk> {
  const perk: Perk = { id: `PRK-T-${Math.random()}`, ...perkBody(), active: true, createdAt: new Date().toISOString(), ...overrides } as Perk;
  await repos.perks.insert(server.ctx, perk);
  return perk;
}

async function give(member: EnrolledMember, points: number): Promise<void> {
  expect((await admin.post(`/api/loyalty/members/${member.memberId}/adjust`, { points, note: 'Test points' })).status).toBe(200);
}

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
  ({ client: staff } = await createStaff(server, admin));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('points and streaks', () => {
  it('shows a member their points, streak, and one referral code, and refuses staff', async () => {
    const member = await activeMember(server, admin);
    const first = (await member.client.get('/api/loyalty/me')).body.data;
    expect(first).toMatchObject({ memberId: member.memberId, points: 0, streakWeeks: 0, streakAtRisk: false, referralsConverted: 0, entries: [], coupons: [] });
    expect(first.referralCode).toMatch(/^REF-[A-Z2-9]{6}$/);
    expect((await member.client.get('/api/loyalty/me')).body.data.referralCode).toBe(first.referralCode);
    const refused = await staff.get('/api/loyalty/me');
    expect([refused.status, refused.body.error]).toEqual([403, 'Only members have loyalty points']);
  });

  it('awards points for a check-in once a day, at the desk or with a pass', async () => {
    const member = await activeMember(server, admin);
    expect((await staff.post(`/api/members/${member.memberId}/check-in`, {})).status).toBe(200);
    expect((await staff.post(`/api/members/${member.memberId}/check-in`, {})).status).toBe(200);
    const token = (await member.client.get('/api/access/pass')).body.data.token;
    expect((await staff.post('/api/access/verify', { token })).status).toBe(200);
    const loyalty = (await staff.get(`/api/loyalty/members/${member.memberId}`)).body.data;
    expect(loyalty).toMatchObject({ points: CHECK_IN_POINTS, streakWeeks: 1, streakAtRisk: false });
    expect(loyalty.entries).toMatchObject([{ activity: 'check-in', points: CHECK_IN_POINTS }]);
  });

  it('counts weeks in a row up to this week or the last, and says when the streak is at risk', () => {
    const checkIn = (at: string): LoyaltyEntry => ({ id: at, memberId: 'M', activity: 'check-in', points: 10, at, note: '' });
    const now = new Date('2026-12-30T12:00:00.000Z'); // A Wednesday.
    expect(weekOf('2026-12-27T23:00:00.000Z')).toBe('2026-12-21');
    expect(weekOf('2026-12-28T00:00:00.000Z')).toBe('2026-12-28');
    const weeks = [checkIn('2026-12-29T09:00:00.000Z'), checkIn('2026-12-22T09:00:00.000Z'), checkIn('2026-12-14T09:00:00.000Z')];
    expect(streakOf(weeks, now)).toEqual({ streakWeeks: 3, streakAtRisk: false });
    expect(streakOf(weeks.slice(1), now)).toEqual({ streakWeeks: 2, streakAtRisk: true });
    expect(streakOf([checkIn('2026-12-01T09:00:00.000Z'), { ...checkIn('2026-12-29T09:00:00.000Z'), activity: 'adjustment' }], now))
      .toEqual({ streakWeeks: 0, streakAtRisk: false });
  });

  it('lets an admin add or take off points, never below zero', async () => {
    const member = await activeMember(server, admin);
    await give(member, 30);
    const taken = await admin.post(`/api/loyalty/members/${member.memberId}/adjust`, { points: -40, note: 'Too many' });
    expect([taken.status, taken.body.error]).toEqual([409, 'The member has 30 points, so at most 30 can be taken off']);
    const done = await admin.post(`/api/loyalty/members/${member.memberId}/adjust`, { points: -30, note: 'Correction' });
    expect(done.body.data.points).toBe(0);
    expect(done.body.data.entries[0]).toMatchObject({ activity: 'adjustment', points: -30, note: expect.stringMatching(/^Correction \(/) });
    expect((await admin.post('/api/loyalty/members/MEM-NOWHERE/adjust', { points: 5, note: 'x' })).status).toBe(404);
    expect((await admin.post(`/api/loyalty/members/${member.memberId}/adjust`, { points: 0, note: 'x' })).body.error).toBe('Enter points other than 0');
    expect((await staff.post(`/api/loyalty/members/${member.memberId}/adjust`, { points: 5, note: 'x' })).status).toBe(403);
    expect((await staff.get('/api/loyalty/members/MEM-NOWHERE')).status).toBe(404);
  });
});

describe('the perk catalog', () => {
  it('needs the network feature to change, shows members only the active perks, cheapest first', async () => {
    const refused = await staff.post('/api/loyalty/perks', perkBody());
    expect(refused.status).toBe(403);
    await setPlan(server, { planCode: 'GROWTH', maxSeats: 100, maxActiveMembers: 1000 });
    const created = await staff.post('/api/loyalty/perks', perkBody({ merchantName: 'Zest Juice', pointsCost: 1, active: false }));
    expect(created.status, created.text).toBe(201);
    expect(created.body.data).toMatchObject({ merchantName: 'Zest Juice', active: true, limitPerMember: 2 });
    const cheap = (await staff.post('/api/loyalty/perks', perkBody({ merchantName: 'Apple Juice', pointsCost: 1 }))).body.data;
    const hidden = (await staff.post('/api/loyalty/perks', perkBody({ merchantName: 'Hidden', pointsCost: 1 }))).body.data;
    const edited = await staff.put(`/api/loyalty/perks/${hidden.id}`, perkBody({ merchantName: 'Hidden', pointsCost: 1, active: false, limitPerMember: null }));
    expect(edited.body.data).toMatchObject({ active: false, limitPerMember: null, createdAt: hidden.createdAt });
    expect((await staff.put(`/api/loyalty/perks/${cheap.id}`, perkBody({ merchantName: 'Apple Juice', pointsCost: 1 }))).body.data.active).toBe(true);
    expect((await staff.put('/api/loyalty/perks/PRK-NOWHERE', perkBody())).status).toBe(404);

    const member = await activeMember(server, admin);
    const offered = (await member.client.get('/api/loyalty/perks')).body.data.map((perk: Perk) => perk.merchantName);
    expect(offered).not.toContain('Hidden');
    expect(offered.indexOf('Apple Juice')).toBeLessThan(offered.indexOf('Zest Juice'));
    expect((await staff.get('/api/loyalty/perks')).body.data.map((perk: Perk) => perk.merchantName)).toContain('Hidden');
    expect((await member.client.post('/api/loyalty/perks', perkBody())).status).toBe(403);
    expect((await staff.post('/api/loyalty/perks', perkBody({ pointsCost: -1 }))).body.error).toBe('Enter a points cost from 0 to 100,000');
    await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
  });

  it('starts with the perks of the seed, which the studio record no longer holds', async () => {
    const perks = await repos.perks.list(server.ctx);
    expect(perks.map((perk) => perk.id)).toContain('PERK-101');
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/studio')).body.data).not.toHaveProperty('merchantPerks');
  });
});

describe('perk coupons', () => {
  it('are bought with points, within each perk\'s limit, and shown with the member\'s points', async () => {
    const member = await activeMember(server, admin);
    const perk = await newPerk({ pointsCost: 20, limitPerMember: 1, validDays: 10 });
    const poor = await member.client.post(`/api/loyalty/perks/${perk.id}/redeem`);
    expect([poor.status, poor.body.error]).toEqual([409, 'This perk takes 20 points, and you have 0']);
    await give(member, 50);
    const coupon = await member.client.post(`/api/loyalty/perks/${perk.id}/redeem`);
    expect(coupon.status, coupon.text).toBe(201);
    expect(coupon.body.data).toMatchObject({ perkId: perk.id, pointsCost: 20, usedAt: null, merchantName: perk.merchantName });
    expect(new Date(coupon.body.data.expiresAt).getTime() - new Date(coupon.body.data.issuedAt).getTime()).toBe(10 * 86_400_000);
    expect((await member.client.post(`/api/loyalty/perks/${perk.id}/redeem`)).body.error).toBe('You have taken this perk as many times as it allows');

    const loyalty = (await member.client.get('/api/loyalty/me')).body.data;
    expect(loyalty.points).toBe(30);
    expect(loyalty.entries[0]).toMatchObject({ activity: 'redemption', points: -20 });
    expect(loyalty.coupons.map((one: { id: string }) => one.id)).toEqual([coupon.body.data.id]);

    const unlimited = await newPerk({ pointsCost: 1, limitPerMember: null });
    expect((await member.client.post(`/api/loyalty/perks/${unlimited.id}/redeem`)).status).toBe(201);
    expect((await member.client.post(`/api/loyalty/perks/${unlimited.id}/redeem`)).status).toBe(201);
    expect((await member.client.get('/api/loyalty/me')).body.data.coupons).toHaveLength(3);

    const retired = await newPerk({ active: false });
    expect((await member.client.post(`/api/loyalty/perks/${retired.id}/redeem`)).body.error).toBe('This perk is no longer offered');
    expect((await member.client.post('/api/loyalty/perks/PRK-NOWHERE/redeem')).status).toBe(404);
    expect((await staff.post(`/api/loyalty/perks/${perk.id}/redeem`)).status).toBe(403);
  });

  it('are checked once at the desk, in any case and spacing, until they expire', async () => {
    const member = await activeMember(server, admin);
    await give(member, 10);
    const coupon = (await member.client.post(`/api/loyalty/perks/${(await newPerk({ pointsCost: 0 })).id}/redeem`)).body.data;
    const spaced = `${coupon.code.slice(0, 5).toLowerCase()} ${coupon.code.slice(5)}`;
    const checked = await staff.post('/api/loyalty/coupons/check', { code: spaced });
    expect(checked.status, checked.text).toBe(200);
    expect(checked.body.data).toMatchObject({ coupon: { id: coupon.id }, memberName: expect.any(String) });
    expect(checked.body.data.coupon.usedAt).not.toBeNull();
    const again = await staff.post('/api/loyalty/coupons/check', { code: coupon.code });
    expect([again.status, again.body.error]).toEqual([409, `This coupon was used on ${checked.body.data.coupon.usedAt.slice(0, 10)}`]);

    const old = (await member.client.post(`/api/loyalty/perks/${(await newPerk({ pointsCost: 0 })).id}/redeem`)).body.data;
    await repos.perkCoupons.save(server.ctx, { ...old, expiresAt: '2020-01-01T00:00:00.000Z' });
    expect((await staff.post('/api/loyalty/coupons/check', { code: old.code })).body.error).toBe('This coupon expired on 2020-01-01');
    expect((await staff.post('/api/loyalty/coupons/check', { code: 'NOSUCHCODE' })).status).toBe(404);
    expect((await member.client.post('/api/loyalty/coupons/check', { code: old.code })).status).toBe(403);
  });
});

describe('referrals', () => {
  const join = (code: string, overrides: object = {}) => enrollMember(server, { referralCode: code, ...overrides });

  it('reward both members when the new member is activated, and say whether a code can be used', async () => {
    const referrer = await activeMember(server, admin);
    const code = (await referrer.client.get('/api/loyalty/me')).body.data.referralCode;
    const visitor = new ApiClient(server.baseUrl);
    expect((await visitor.get(`/api/public/t/studio/referrals/${code.toLowerCase()}`)).body.data).toEqual({ valid: true });
    expect((await visitor.get('/api/public/t/studio/referrals/REF-NOPE')).body.data).toEqual({ valid: false });

    const friend = await join(` ${code.toLowerCase()} `);
    expect((await referrer.client.get('/api/loyalty/me')).body.data).toMatchObject({ referralsPending: 1, referralsConverted: 0, points: 0 });
    await activateMember(admin, friend.memberId);
    expect((await referrer.client.get('/api/loyalty/me')).body.data).toMatchObject({ referralsPending: 0, referralsConverted: 1, points: REFERRAL_POINTS });
    expect((await friend.client.get('/api/loyalty/me')).body.data.points).toBe(REFERRAL_POINTS);
    // A pending member's own code cannot be used yet.
    const pending = await enrollMember(server);
    const pendingCode = (await pending.client.get('/api/loyalty/me')).body.data.referralCode;
    expect((await visitor.get(`/api/public/t/studio/referrals/${pendingCode}`)).body.data).toEqual({ valid: false });
  });

  it('expire when the new member is activated after the window', async () => {
    const referrer = await activeMember(server, admin);
    const code = (await referrer.client.get('/api/loyalty/me')).body.data.referralCode;
    const friend = await join(code);
    const [referral] = (await repos.referrals.list(server.ctx)).filter((one) => one.referredId === friend.memberId);
    await repos.referrals.save(server.ctx, { ...referral, createdAt: '2020-01-01T00:00:00.000Z' });
    await activateMember(admin, friend.memberId);
    expect((await repos.referrals.findById(server.ctx, referral.id))!.status).toBe('expired');
    expect((await referrer.client.get('/api/loyalty/me')).body.data.points).toBe(0);
  });

  it('refuse an unknown code, a pending member\'s code, the member\'s own details, and too many referrals', async () => {
    expect((await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', { referralCode: 'REF-NOPE' })).status).toBe(400);
    const unknown = await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ referralCode: 'REF-NOPE' }));
    expect([unknown.status, unknown.body.error]).toEqual([400, 'That referral code is not valid']);

    const referrer = await activeMember(server, admin);
    const code = (await referrer.client.get('/api/loyalty/me')).body.data.referralCode;
    const stored = (await repos.members.findById(server.ctx, referrer.memberId))!;
    const self = await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ referralCode: code, phone: stored.phone, email: uniqueEmail('self') }));
    expect([self.status, self.body.error]).toEqual([400, 'A member cannot refer themselves']);

    for (let index = 0; index < REFERRALS_PER_30_DAYS; index += 1) {
      const filler = await enrollMember(server);
      await repos.referrals.insert(server.ctx, { id: `RFL-FILL-${index}-${Math.random()}`, referrerId: referrer.memberId, referredId: filler.memberId, status: 'pending', createdAt: new Date().toISOString() });
    }
    const farmed = await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ referralCode: code }));
    expect([farmed.status, farmed.body.error]).toEqual([400, 'That referral code cannot be used right now']);
  });

  it('go, with the member\'s points, coupons, and code, when a member is deleted', async () => {
    const referrer = await activeMember(server, admin);
    const code = (await referrer.client.get('/api/loyalty/me')).body.data.referralCode;
    const friend = await join(code);
    const bystander = await join(code);
    await give(referrer, 5);
    await referrer.client.post(`/api/loyalty/perks/${(await newPerk({ pointsCost: 1 })).id}/redeem`);
    expect((await admin.delete(`/api/members/${referrer.memberId}`)).status).toBe(200);
    expect(await repos.loyaltyEntries.listForMember(server.ctx, referrer.memberId)).toEqual([]);
    expect(await repos.perkCoupons.listForMember(server.ctx, referrer.memberId)).toEqual([]);
    expect(await repos.referralCodes.findById(server.ctx, code)).toBeNull();
    expect((await repos.referrals.list(server.ctx)).filter((one) => [friend.memberId, bystander.memberId].includes(one.referredId))).toEqual([]);
    // Deleting the referred member removes their referral too.
    const other = await activeMember(server, admin);
    const otherCode = (await other.client.get('/api/loyalty/me')).body.data.referralCode;
    const joined = await join(otherCode);
    expect((await admin.delete(`/api/members/${joined.memberId}`)).status).toBe(200);
    expect((await repos.referrals.list(server.ctx)).filter((one) => one.referrerId === other.memberId)).toEqual([]);
  });
});

describe('failures', () => {
  it('answers 500 when the catalog or a referral code cannot be read', async () => {
    silenceConsole();
    failWhen(repos.perks, 'list');
    expect((await staff.get('/api/loyalty/perks')).body).toEqual({ success: false, error: 'The perks could not be loaded' });
    failWhen(repos.referralCodes, 'findById');
    expect((await new ApiClient(server.baseUrl).get('/api/public/t/studio/referrals/REF-ANY')).body)
      .toEqual({ success: false, error: 'The referral code could not be checked' });
  });

  it('tries another referral code when the first one is taken', async () => {
    const member = await enrollMember(server);
    const original = repos.referralCodes.findById.bind(repos.referralCodes);
    let calls = 0;
    vi.spyOn(repos.referralCodes, 'findById').mockImplementation(async (ctx, id) => {
      calls += 1;
      return calls === 1 ? { id, memberId: 'someone else', createdAt: 'c' } : original(ctx, id);
    });
    const code = await referralCodeFor(server.ctx, repos, member.memberId);
    expect(calls).toBe(2);
    expect((await repos.referralCodes.listForMember(server.ctx, member.memberId))[0].id).toBe(code);
  });
});
