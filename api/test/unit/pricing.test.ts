// The India setup: each studio's own membership tiers, rupee prices with GST included, GSTIN, and waiver, and how
// enrollment and plan changes use them.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLANS, DEFAULT_WAIVER, gstBreakup, nextWaiverVersion } from '../../src/application/pricing.js';
import type { Repositories } from '../../src/application/persistence.js';
import type { MembershipPlan } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollmentBody, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;

const GSTIN = '29ABCDE1234F1Z5';
const JOIN = '/api/public/t/studio';
const plans = (change: (plan: MembershipPlan) => Partial<MembershipPlan> = () => ({})): MembershipPlan[] =>
  DEFAULT_PLANS.map((plan) => ({ ...plan, ...change(plan) }));
const savePricing = (body: object) => admin.put('/api/membership-plans', body);
/** The stored enrollment of a member, with the parts these tests read. */
async function enrollmentOf(memberId: string) {
  const found = (await repos.enrollments.list(server.ctx)).find((enrollment) => enrollment.memberId === memberId);
  return found as unknown as { waiver: { version: string }; contract: { snapshot: Record<string, unknown> & { terms: string } } };
}
const resetPricing = async () => expect((await savePricing({ plans: plans(), gstin: null })).status).toBe(200);

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  staff = (await createStaff(server, admin)).client;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pricing helpers', () => {
  it('splits the GST out of a GST-inclusive price, to paise, only with a GSTIN', () => {
    expect(gstBreakup(1499, GSTIN)).toEqual({ rate: 18, amount: 228.66, gstin: GSTIN });
    expect(gstBreakup(1180, GSTIN)).toEqual({ rate: 18, amount: 180, gstin: GSTIN });
    expect(gstBreakup(1499, null)).toBeNull();
  });

  it('numbers studio waivers after the default one', () => {
    expect(nextWaiverVersion(DEFAULT_WAIVER.version)).toBe('studio-v1');
    expect(nextWaiverVersion('studio-v1')).toBe('studio-v2');
    expect(nextWaiverVersion('studio-v41')).toBe('studio-v42');
  });
});

describe('membership plans', () => {
  it('starts every studio on the default rupee prices, with no GSTIN, for every signed-in role', async () => {
    const member = await activeMember(server, admin);
    for (const client of [admin, staff, member.client]) {
      const response = await client.get('/api/membership-plans');
      expect(response.status, response.text).toBe(200);
      expect(response.body.data).toEqual({ plans: DEFAULT_PLANS, gstin: null, gstRate: 18 });
    }
    expect((await new ApiClient(server.baseUrl).get('/api/membership-plans')).status).toBe(401);
    const join = await new ApiClient(server.baseUrl).get(`${JOIN}/enrollments/plans`);
    expect(join.body.data.map(({ id, monthlyPrice, gst }: { id: string; monthlyPrice: number; gst: unknown }) => [id, monthlyPrice, gst])).toEqual([
      ['Basic', 999, null], ['Silver', 1499, null], ['Gold', 1999, null], ['Platinum', 2999, null], ['VIP', 4999, null]
    ]);
  });

  it('lets only an admin change them, puts them in tier order, and keeps the GSTIN in capitals', async () => {
    const changed = plans((plan) => ({ monthlyPrice: plan.monthlyPrice + 500, name: `${plan.name} Plus` })).reverse();
    expect((await staff.put('/api/membership-plans', { plans: changed, gstin: null })).status).toBe(403);
    const saved = await savePricing({ plans: changed, gstin: ` ${GSTIN.toLowerCase()} ` });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data.gstin).toBe(GSTIN);
    expect(saved.body.data.plans.map(({ id }: MembershipPlan) => id)).toEqual(['Basic', 'Silver', 'Gold', 'Platinum', 'VIP']);
    expect(saved.body.data.plans[0]).toMatchObject({ name: 'Basic Plus', monthlyPrice: 1499 });
    expect((await staff.get('/api/membership-plans')).body.data).toEqual(saved.body.data);

    const join = (await new ApiClient(server.baseUrl).get(`${JOIN}/enrollments/plans`)).body.data;
    expect(join[1]).toMatchObject({ id: 'Silver', name: 'Silver Plus', monthlyPrice: 1999, gst: { rate: 18, amount: 304.93, gstin: GSTIN } });
    expect((await savePricing({ plans: plans(), gstin: '' })).body.data.gstin).toBeNull();
    expect((await savePricing({ plans: plans() })).body.data.gstin).toBeNull();
  });

  it('lists only the offered plans on the join page and refuses to enroll into another', async () => {
    expect((await savePricing({ plans: plans((plan) => ({ offered: plan.id !== 'Gold' })), gstin: null })).status).toBe(200);
    const visitor = new ApiClient(server.baseUrl);
    expect((await visitor.get(`${JOIN}/enrollments/plans`)).body.data.map(({ id }: MembershipPlan) => id)).toEqual(['Basic', 'Silver', 'Platinum', 'VIP']);
    const refused = await visitor.post(`${JOIN}/enrollments`, enrollmentBody({ planId: 'Gold' }));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('The studio does not offer that plan; choose another');
    await resetPricing();
  });

  it.each([
    ['four plans', { plans: plans().slice(0, 4) }, 'Send each of the five plans once'],
    ['a tier twice', { plans: plans((plan) => ({ id: plan.id === 'VIP' ? 'Gold' : plan.id })) }, 'Send each of the five plans once'],
    ['no plans', { plans: 'all' }, 'Send the five plans'],
    ['an unknown tier', { plans: plans((plan) => ({ id: plan.id === 'VIP' ? 'Diamond' : plan.id } as Partial<MembershipPlan>)) }, 'Each plan must be one of the five tiers'],
    ['none offered', { plans: plans(() => ({ offered: false })) }, 'Offer at least one plan'],
    ['paise in a price', { plans: plans(() => ({ monthlyPrice: 999.5 })) }, 'Enter each monthly price in whole rupees, from 0 to 1,00,000'],
    ['a negative price', { plans: plans(() => ({ monthlyPrice: -1 })) }, 'Enter each monthly price in whole rupees, from 0 to 1,00,000'],
    ['a price over a lakh', { plans: plans(() => ({ monthlyPrice: 100_001 })) }, 'Enter each monthly price in whole rupees, from 0 to 1,00,000'],
    ['a text price', { plans: plans(() => ({ monthlyPrice: '999' } as unknown as Partial<MembershipPlan>)) }, 'Enter each monthly price in whole rupees, from 0 to 1,00,000'],
    ['a short name', { plans: plans(() => ({ name: 'B' })) }, 'Give each plan a name of 2 to 40 characters'],
    ['a long description', { plans: plans(() => ({ description: 'x'.repeat(201) })) }, 'Keep each plan’s description to 200 characters'],
    ['eleven perks', { plans: plans(() => ({ perks: Array.from({ length: 11 }, (_, index) => `Perk ${index}`) })) }, 'List up to 10 perks for each plan'],
    ['an empty perk', { plans: plans(() => ({ perks: [' '] })) }, 'Keep each perk to 100 characters'],
    ['no offered flag', { plans: plans(() => ({ offered: 'yes' } as unknown as Partial<MembershipPlan>)) }, 'Say whether each plan is offered'],
    ['a malformed GSTIN', { plans: plans(), gstin: '29ABCDE1234F1Y5' }, 'Enter the 15-character GSTIN, like 29ABCDE1234F1Z5, or leave it empty'],
    ['a numeric GSTIN', { plans: plans(), gstin: 29 }, 'Enter the 15-character GSTIN, like 29ABCDE1234F1Z5, or leave it empty']
  ])('refuses %s', async (_label, body, error) => {
    const response = await savePricing(body);
    expect(response.status).toBe(400);
    expect(response.body.error).toBe(error);
  });

  it('answers 500 when the plans cannot be loaded or saved', async () => {
    silenceConsole();
    failWhen(repos.settings, 'getMembershipPricing');
    expect((await admin.get('/api/membership-plans')).body).toEqual({ success: false, error: 'The membership plans could not be loaded' });
    expect((await new ApiClient(server.baseUrl).get(`${JOIN}/enrollments/plans`)).status).toBe(500);
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.settings, 'saveMembershipPricing');
    expect((await savePricing({ plans: plans(), gstin: null })).body).toEqual({ success: false, error: 'The membership plans could not be saved' });
  });
});

describe('enrollment', () => {
  it('writes the GST into the contract when the studio has a GSTIN, and only then', async () => {
    const visitor = new ApiClient(server.baseUrl);
    const plain = await visitor.post(`${JOIN}/enrollments`, enrollmentBody({ planId: 'Silver' }));
    expect(plain.status, plain.text).toBe(201);
    const plainEnrollment = await enrollmentOf(plain.body.data.memberId);
    expect(plainEnrollment.contract.snapshot).toMatchObject({ monthlyPrice: 1499, gst: null });
    expect(plainEnrollment.contract.snapshot.terms).toMatch(/at ₹1,499\.00 per month, beginning/);

    expect((await savePricing({ plans: plans(), gstin: GSTIN })).status).toBe(200);
    const taxed = await new ApiClient(server.baseUrl).post(`${JOIN}/enrollments`, enrollmentBody({ planId: 'Silver' }));
    expect(taxed.status, taxed.text).toBe(201);
    expect(taxed.body.data.member.membership.pricePerMonth).toBe(1499);
    const enrollment = await enrollmentOf(taxed.body.data.memberId);
    expect(enrollment.contract.snapshot).toMatchObject({ monthlyPrice: 1499, gst: { rate: 18, amount: 228.66, gstin: GSTIN } });
    expect(enrollment.contract.snapshot.terms).toContain(`₹1,499.00 per month, including ₹228.66 GST at 18% (GSTIN ${GSTIN})`);
    await resetPricing();
  });
});

describe('waiver', () => {
  it('starts on the default text, and only an admin reads or changes it', async () => {
    const response = await admin.get('/api/waiver');
    expect(response.body.data).toEqual({ ...DEFAULT_WAIVER, legalReviewRequired: true });
    expect((await staff.get('/api/waiver')).status).toBe(403);
    expect((await staff.put('/api/waiver', { text: 'x'.repeat(60) })).status).toBe(403);
    expect((await admin.put('/api/waiver', { text: 'Too short' })).body.error).toBe('Write the waiver in 50 to 10,000 characters');
    expect((await admin.put('/api/waiver', {})).status).toBe(400);
  });

  it('gives each new text a new version, keeps the version for the same text, and records it on enrollment', async () => {
    const first = 'I accept the risks of exercise at this studio and will follow every safety instruction. '.repeat(2).trim();
    const saved = await admin.put('/api/waiver', { text: first });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data).toMatchObject({ version: 'studio-v1', text: first, legalReviewRequired: false });
    expect(saved.body.data.updatedAt).toEqual(expect.any(String));
    expect((await admin.put('/api/waiver', { text: first })).body.data.version).toBe('studio-v1');
    const second = await admin.put('/api/waiver', { text: `${first} Updated.` });
    expect(second.body.data.version).toBe('studio-v2');
    expect((await new ApiClient(server.baseUrl).get(`${JOIN}/enrollments/waiver`)).body.data).toEqual({
      version: 'studio-v2', text: `${first} Updated.`, legalReviewRequired: false
    });

    const visitor = new ApiClient(server.baseUrl);
    const stale = await visitor.post(`${JOIN}/enrollments`, enrollmentBody({ waiverVersion: 'studio-v1' }));
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('The studio has updated its waiver. Read the new waiver and accept it again.');
    const current = await visitor.post(`${JOIN}/enrollments`, enrollmentBody({ waiverVersion: 'studio-v2' }));
    expect(current.status, current.text).toBe(201);
    const enrollment = await enrollmentOf(current.body.data.memberId);
    expect(enrollment.waiver.version).toBe('studio-v2');
    expect(enrollment.contract.snapshot.waiverVersion).toBe('studio-v2');
  });

  it('answers 500 when the waiver cannot be loaded or saved', async () => {
    silenceConsole();
    failWhen(repos.settings, 'getWaiver');
    expect((await admin.get('/api/waiver')).body).toEqual({ success: false, error: 'The waiver could not be loaded' });
    expect((await new ApiClient(server.baseUrl).get(`${JOIN}/enrollments/waiver`)).body.error).toBe('The waiver could not be loaded');
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.settings, 'saveWaiver');
    expect((await admin.put('/api/waiver', { text: 'A brand new waiver text that is certainly long enough to be saved here.' })).body)
      .toEqual({ success: false, error: 'The waiver could not be saved' });
  });
});

describe('plan changes', () => {
  let member: EnrolledMember;
  const path = () => `/api/members/${member.memberId}`;

  beforeAll(async () => {
    member = await activeMember(server, admin, { planId: 'Silver' });
  });

  it('refuses a change to a plan the studio no longer offers', async () => {
    expect((await savePricing({ plans: plans((plan) => ({ offered: !['Basic', 'Gold'].includes(plan.id) })), gstin: null })).status).toBe(200);
    expect((await member.client.post(`${path()}/upgrade`, { tier: 'Gold' })).body.error).toBe('The studio does not offer that plan; choose another');
    expect((await member.client.post(`${path()}/downgrade`, { tier: 'Basic' })).body.error).toBe('The studio does not offer that plan; choose another');
    const retention = await member.client.post(`${path()}/cancel`, { reason: 'price', retentionOffer: 'downgrade', offerTier: 'Basic' });
    expect(retention.status).toBe(409);
    expect(retention.body.error).toBe('Choose an available lower tier for the retention offer');
    await resetPricing();
  });

  it('schedules an upgrade at the studio\'s price for the new tier', async () => {
    expect((await savePricing({ plans: plans((plan) => ({ monthlyPrice: plan.id === 'Platinum' ? 3299 : plan.monthlyPrice })), gstin: null })).status).toBe(200);
    const response = await member.client.post(`${path()}/upgrade`, { tier: 'Platinum' });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data.membership.pendingPlanChange).toMatchObject({ tier: 'Platinum', pricePerMonth: 3299 });
    expect((await member.client.post(`${path()}/cancel-plan-change`)).status).toBe(200);
  });

  it('schedules a downgrade and a retention downgrade at the studio\'s price', async () => {
    const downgrade = await member.client.post(`${path()}/downgrade`, { tier: 'Basic' });
    expect(downgrade.status, downgrade.text).toBe(200);
    expect(downgrade.body.data.membership.pendingPlanChange).toMatchObject({ tier: 'Basic', pricePerMonth: 999 });
    expect((await member.client.post(`${path()}/cancel-plan-change`)).status).toBe(200);
    const retention = await member.client.post(`${path()}/cancel`, { reason: 'price', retentionOffer: 'downgrade', offerTier: 'Basic' });
    expect(retention.status, retention.text).toBe(200);
    expect(retention.body.data.membership.pendingPlanChange).toMatchObject({ tier: 'Basic', pricePerMonth: 999 });
    await resetPricing();
  });
});
