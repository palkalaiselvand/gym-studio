// Automatic monthly renewal through the studio's Razorpay account (Phase 7): setting it up, confirming it from Razorpay
// Checkout, each monthly charge arriving by signed webhook, turning it off, and what ends it along with the membership.
// Razorpay is never called: the adapter's methods are replaced, and its own tests replace fetch.
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { zonedHour } from '../../src/application/clock.js';
import type { Repositories } from '../../src/application/persistence.js';
import { firstChargeDay } from '../../src/application/payments/autopay.js';
import { razorpay, RAZORPAY_API, RazorpayUnavailableError } from '../../src/application/payments/razorpay.js';
import { log } from '../../src/logger.js';
import type { Member } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, enrollMember, signInAdmin, studioDate, type EnrolledMember } from '../helpers/fixtures.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const KEY_ID = 'rzp_test_AbCdEf123456';
const KEY_SECRET = 'key-secret-from-razorpay';
const WEBHOOK_SECRET = 'webhook-secret-from-studio';
const KEYS = { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET };
const WEBHOOK = '/api/public/t/studio/payments/razorpay/webhook';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: { client: ApiClient };
let subscriptions = 0;

const sign = (text: string, secret = KEY_SECRET) => createHmac('sha256', secret).update(text).digest('hex');
const stored = async (member: EnrolledMember): Promise<Member> => (await repos.members.findById(server.ctx, member.memberId))!;
const texts = (member: Member) => (member.membership.activity ?? []).map(({ text }) => text);
const subscription = (id: string, status: string) => ({ id, plan_id: 'plan_1', status, paid_count: 0 });

function mockRazorpay() {
  vi.spyOn(razorpay, 'verifyKeys').mockResolvedValue();
  vi.spyOn(razorpay, 'createPlan').mockImplementation(async () => ({ id: `plan_${subscriptions + 1}` }));
  vi.spyOn(razorpay, 'createSubscription').mockImplementation(async () => subscription(`sub_${++subscriptions}`, 'created'));
  vi.spyOn(razorpay, 'cancelSubscription').mockImplementation(async (_keys, id) => subscription(id, 'cancelled'));
}

async function connect(): Promise<void> {
  mockRazorpay();
  const response = await admin.put('/api/payments/settings', KEYS);
  expect(response.status, response.text).toBe(200);
}

async function setUp(member: EnrolledMember) {
  const response = await member.client.post('/api/payments/autopay', {});
  expect(response.status, response.text).toBe(201);
  return response.body.data as { subscriptionId: string; amount: number; firstChargeOn: string | null };
}

const confirm = (member: EnrolledMember, subscriptionId: string, paymentId = 'pay_setup', signature = sign(`${paymentId}|${subscriptionId}`)) =>
  member.client.post('/api/payments/autopay/confirm', { razorpayPaymentId: paymentId, razorpaySubscriptionId: subscriptionId, razorpaySignature: signature });

/** A member with automatic renewal set up and confirmed: Razorpay reports the subscription authenticated. */
async function withAutopay(member: EnrolledMember): Promise<string> {
  const { subscriptionId } = await setUp(member);
  vi.spyOn(razorpay, 'fetchSubscription').mockResolvedValueOnce(subscription(subscriptionId, 'authenticated'));
  const response = await confirm(member, subscriptionId);
  expect(response.status, response.text).toBe(200);
  return subscriptionId;
}

async function patchMembership(member: EnrolledMember, change: Partial<Member['membership']>): Promise<void> {
  const current = await stored(member);
  await repos.members.save(server.ctx, { ...current, membership: { ...current.membership, ...change } });
}

async function webhook(body: unknown): Promise<number> {
  const text = JSON.stringify(body);
  const response = await fetch(`${server.baseUrl}${WEBHOOK}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': sign(text, WEBHOOK_SECRET) }, body: text
  });
  return response.status;
}

const subscriptionEvent = (event: string, subscriptionId: string, memberId: string | undefined, payment?: Record<string, unknown>) => ({
  event,
  payload: {
    subscription: { entity: { id: subscriptionId, ...(memberId === undefined ? {} : { notes: { memberId } }) } },
    ...(payment ? { payment: { entity: payment } } : {})
  }
});

const charge = (subscriptionId: string, memberId: string, amount: number, id = 'pay_charge_1', extra: Record<string, unknown> = {}) =>
  subscriptionEvent('subscription.charged', subscriptionId, memberId, { id, order_id: `order_${id}`, amount, status: 'captured', ...extra });

beforeAll(async () => {
  process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString('base64');
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  staff = await createStaff(server, admin);
});

beforeEach(async () => {
  for (const member of await repos.members.list(server.ctx)) {
    if (member.membership.autopay) await repos.members.save(server.ctx, { ...member, membership: { ...member.membership, autopay: undefined, autoRenew: false } });
  }
  await repos.settings.deletePaymentGateway(server.ctx);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('setting up automatic renewal', () => {
  it('subscribes at the monthly price, with the first charge two days before the term ends, and turns on once Razorpay confirms', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const { endDate, pricePerMonth, tier } = (await stored(member)).membership;
    const firstChargeOn = addDays(endDate, -2);

    const checkout = await setUp(member);
    expect(checkout).toMatchObject({
      provider: 'razorpay', keyId: KEY_ID, subscriptionId: expect.stringMatching(/^sub_/), amount: pricePerMonth * 100, currency: 'INR',
      studioName: expect.any(String), description: `${tier} membership, renews monthly`, firstChargeOn,
      prefill: { email: member.email }
    });
    expect(razorpay.createPlan).toHaveBeenCalledWith(expect.objectContaining({ keyId: KEY_ID }), expect.objectContaining({ amount: pricePerMonth * 100, notes: { memberId: member.memberId } }));
    expect(razorpay.createSubscription).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      planId: expect.stringMatching(/^plan_/), totalCount: 60, startAt: zonedHour(firstChargeOn, 9, 'Asia/Kolkata').getTime() / 1000,
      expireBy: expect.any(Number), notes: { memberId: member.memberId, purpose: 'autopay' }
    }));
    let record = await stored(member);
    expect(record.membership.autopay).toMatchObject({ subscriptionId: checkout.subscriptionId, status: 'created', amount: pricePerMonth, firstChargeOn });
    expect(record.membership.autoRenew).toBe(false);

    const fetchPayment = vi.spyOn(razorpay, 'fetchPayment');
    vi.spyOn(razorpay, 'fetchSubscription').mockResolvedValueOnce(subscription(checkout.subscriptionId, 'authenticated'));
    const confirmed = await confirm(member, checkout.subscriptionId);
    expect(confirmed.status, confirmed.text).toBe(200);
    expect(confirmed.body.data.membership).toMatchObject({ autoRenew: true, autopay: { status: 'authenticated' }, endDate });
    expect(confirmed.body.data.membership.notes).toBeUndefined();
    expect(fetchPayment).not.toHaveBeenCalled();
    record = await stored(member);
    expect(texts(record)).toContain('Automatic monthly renewal was set up through Razorpay.');

    const again = await member.client.post('/api/payments/autopay', {});
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('Automatic renewal is already on');
  });

  it('takes the first charge at setup when the term ends within two days, and renews once Razorpay reports it captured', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const today = studioDate();
    await patchMembership(member, { endDate: addDays(today, 1) });
    const { subscriptionId, amount } = await setUp(member);
    expect(razorpay.createSubscription).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ startAt: null }));
    vi.spyOn(razorpay, 'fetchSubscription').mockResolvedValue(subscription(subscriptionId, 'active'));
    vi.spyOn(razorpay, 'fetchPayment').mockResolvedValue({ id: 'pay_setup', order_id: 'order_setup', amount, currency: 'INR', status: 'captured' });

    const confirmed = await confirm(member, subscriptionId);
    expect(confirmed.status, confirmed.text).toBe(200);
    const renewedTo = confirmed.body.data.membership.endDate;
    expect(renewedTo > addDays(today, 1)).toBe(true);
    expect(confirmed.body.data.membership).toMatchObject({ autoRenew: true, autopay: { status: 'active' }, lastOnlinePayment: { paymentId: 'pay_setup', months: 1, amount: amount / 100 } });
    const payments = (await member.client.get('/api/payments')).body.data;
    expect(payments).toEqual([expect.objectContaining({
      purpose: 'renewal', months: 1, amount: amount / 100, status: 'paid', providerOrderId: 'order_setup', providerPaymentId: 'pay_setup', providerSubscriptionId: subscriptionId
    })]);

    // The same charge, reported again by the browser and by Razorpay's events, renews nothing more.
    expect((await confirm(member, subscriptionId)).status).toBe(200);
    expect(await webhook(charge(subscriptionId, member.memberId, amount, 'pay_setup'))).toBe(200);
    expect(await webhook({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_setup', order_id: 'order_setup', amount, status: 'captured' } } } })).toBe(200);
    expect((await stored(member)).membership.endDate).toBe(renewedTo);
    expect((await member.client.get('/api/payments')).body.data).toHaveLength(1);
  });

  it('renews nothing at setup when the payment Checkout took is only Razorpay\'s small check, not the monthly price', async () => {
    await connect();
    const member = await activeMember(server, admin);
    await patchMembership(member, { endDate: studioDate() });
    const { subscriptionId } = await setUp(member);
    vi.spyOn(razorpay, 'fetchSubscription').mockResolvedValue(subscription(subscriptionId, 'authenticated'));
    vi.spyOn(razorpay, 'fetchPayment').mockResolvedValue({ id: 'pay_setup', order_id: null, amount: 100, currency: 'INR', status: 'captured' });
    const confirmed = await confirm(member, subscriptionId);
    expect(confirmed.body.data.membership.endDate).toBe(studioDate());
    expect((await member.client.get('/api/payments')).body.data).toEqual([]);
  });

  it('starts over after a setup the member never finished, and replaces one Razorpay stopped after failed charges', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const first = await setUp(member);
    const second = await setUp(member);
    expect(second.subscriptionId).not.toBe(first.subscriptionId);
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();

    vi.spyOn(razorpay, 'fetchSubscription').mockResolvedValueOnce(subscription(second.subscriptionId, 'authenticated'));
    await confirm(member, second.subscriptionId);
    expect(await webhook(subscriptionEvent('subscription.halted', second.subscriptionId, member.memberId))).toBe(200);
    const third = await setUp(member);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith(expect.anything(), second.subscriptionId);
    expect((await stored(member)).membership.autopay).toMatchObject({ subscriptionId: third.subscriptionId, status: 'created' });
  });

  it('is refused until the studio connects Razorpay, before the first month is paid, and while suspended, cancelling, or priced at nothing', async () => {
    const member = await activeMember(server, admin);
    const refused = async (who: EnrolledMember, error: string, status = 409) => {
      const response = await who.client.post('/api/payments/autopay', {});
      expect(response.status, response.text).toBe(status);
      expect(response.body.error).toBe(error);
    };
    await refused(member, 'The studio does not take online payments yet');
    await connect();
    await refused(await enrollMember(server), 'Pay for your first month before turning on automatic renewal');
    await patchMembership(member, { status: 'suspended' });
    await refused(member, 'Your membership is suspended. Please contact the front desk');
    await patchMembership(member, { status: 'active', cancellation: { status: 'requested', effectiveDate: studioDate() } });
    await refused(member, 'Your membership is set to end with its term. Renew it online once to keep it, then turn on automatic renewal');
    await patchMembership(member, { cancellation: undefined, pricePerMonth: 0 });
    await refused(member, 'Your plan has no price to pay. Please contact the front desk');
    expect((await staff.client.post('/api/payments/autopay', {})).status).toBe(403);
    expect(razorpay.createSubscription).not.toHaveBeenCalled();
  });

  it('says when Razorpay cannot be reached, and changes nothing', async () => {
    await connect();
    const member = await activeMember(server, admin);
    vi.spyOn(razorpay, 'createSubscription').mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    const response = await member.client.post('/api/payments/autopay', {});
    expect(response.status).toBe(502);
    expect(response.body.error).toBe('Razorpay could not be reached. Try again in a moment');
    expect((await stored(member)).membership.autopay).toBeUndefined();
  });
});

describe('confirming the setup', () => {
  it('turns on only for the subscription this server created, with a valid signature, once Razorpay reports it set up', async () => {
    const member = await activeMember(server, admin);
    expect((await confirm(member, 'sub_none')).status).toBe(404);
    await connect();
    const { subscriptionId } = await setUp(member);
    const other = await confirm(member, 'sub_someone_else');
    expect(other.status).toBe(404);
    expect(other.body.error).toBe('Automatic renewal setup not found');
    const forged = await confirm(member, subscriptionId, 'pay_setup', sign('pay_setup|sub_other'));
    expect(forged.status).toBe(400);
    expect(forged.body.error).toBe('The payment could not be verified with Razorpay');

    vi.spyOn(razorpay, 'fetchSubscription').mockRejectedValueOnce(new RazorpayUnavailableError('down')).mockResolvedValueOnce(subscription(subscriptionId, 'created'));
    expect((await confirm(member, subscriptionId)).status).toBe(502);
    const early = await confirm(member, subscriptionId);
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('Razorpay has not confirmed the setup yet. Automatic renewal turns on as soon as it does');
    expect((await stored(member)).membership.autoRenew).toBe(false);

    const savedGateway = await repos.settings.getPaymentGateway(server.ctx);
    await repos.settings.deletePaymentGateway(server.ctx);
    expect((await confirm(member, subscriptionId)).status).toBe(409);
    await repos.settings.savePaymentGateway(server.ctx, savedGateway!);
    expect((await staff.client.post('/api/payments/autopay/confirm', {})).status).toBe(403);
    expect((await member.client.post('/api/payments/autopay/confirm', { razorpayPaymentId: 'pay-1', razorpaySubscriptionId: subscriptionId, razorpaySignature: 'ab' })).status).toBe(400);
  });
});

describe('Razorpay\'s subscription events', () => {
  it('renews by a month on each captured charge, once per payment, and follows the subscription through retries and its end', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    const { endDate, pricePerMonth } = (await stored(member)).membership;
    const amount = pricePerMonth * 100;

    expect(await webhook(charge(subscriptionId, member.memberId, amount))).toBe(200);
    expect(await webhook(charge(subscriptionId, member.memberId, amount))).toBe(200);
    let record = await stored(member);
    expect(record.membership.endDate > endDate).toBe(true);
    const renewedTo = record.membership.endDate;
    expect(record.membership).toMatchObject({ autoRenew: true, autopay: { status: 'active' } });
    expect(texts(record).at(-1)).toMatch(/^Renewed for 1 month after ₹[\d,]+ was paid online \(Razorpay payment pay_charge_1\), to /);
    const enrollment = await repos.enrollments.findByMember(server.ctx, member.memberId);
    expect(enrollment?.payment).toMatchObject({ status: 'PAID_ONLINE', providerPaymentId: 'pay_charge_1', renewalMonths: 1, automatic: true });

    expect(await webhook(subscriptionEvent('subscription.pending', subscriptionId, member.memberId))).toBe(200);
    record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: true, autopay: { status: 'pending' } });
    expect(texts(record).at(-1)).toBe('Razorpay could not take this month\'s automatic renewal payment and is trying again.');
    expect(await webhook(subscriptionEvent('subscription.halted', subscriptionId, member.memberId))).toBe(200);
    record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: false, autopay: { status: 'halted' } });
    expect(await webhook(subscriptionEvent('subscription.activated', subscriptionId, member.memberId))).toBe(200);
    expect((await stored(member)).membership).toMatchObject({ autoRenew: true, autopay: { status: 'active' } });
    expect(await webhook(subscriptionEvent('subscription.authenticated', subscriptionId, member.memberId))).toBe(200);
    expect((await stored(member)).membership.autopay?.status).toBe('active');
    expect(await webhook(subscriptionEvent('subscription.completed', subscriptionId, member.memberId))).toBe(200);
    record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: false, autopay: { status: 'completed', endedAt: expect.any(String) } });
    expect(texts(record).at(-1)).toBe('Automatic renewal ended after its last charge. Set it up again to keep renewing.');

    // A late event never brings an ended subscription back, though a charge Razorpay did take still gives the month.
    expect(await webhook(subscriptionEvent('subscription.activated', subscriptionId, member.memberId))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.authenticated', subscriptionId, member.memberId))).toBe(200);
    expect(await webhook(charge(subscriptionId, member.memberId, amount, 'pay_charge_late'))).toBe(200);
    record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: false, autopay: { status: 'completed' } });
    expect(record.membership.endDate > renewedTo).toBe(true);
  });

  it('marks an ended subscription cancelled, and ignores what is not a member\'s captured charge', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    const { endDate, pricePerMonth } = (await stored(member)).membership;
    const amount = pricePerMonth * 100;

    expect(await webhook(charge(subscriptionId, member.memberId, amount, 'pay_failed', { status: 'failed' }))).toBe(200);
    expect(await webhook(charge(subscriptionId, member.memberId, 0, 'pay_zero'))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.charged', subscriptionId, member.memberId))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.charged', subscriptionId, member.memberId, { id: 7, amount, status: 'captured' }))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.charged', subscriptionId, undefined, { id: 'pay_x', amount, status: 'captured' }))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.paused', subscriptionId, member.memberId))).toBe(200);
    expect(await webhook({ event: 'subscription.updated' })).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.cancelled', 'sub_another', member.memberId))).toBe(200);
    expect(await webhook(subscriptionEvent('subscription.pending', subscriptionId, 'MEM-GONE'))).toBe(200);
    let record = await stored(member);
    // Razorpay says the subscription is charging, but none of these is a charge that gives a month.
    expect(record.membership).toMatchObject({ endDate, autoRenew: true, autopay: { status: 'active' } });
    expect((await member.client.get('/api/payments')).body.data).toEqual([]);

    expect(await webhook(subscriptionEvent('subscription.cancelled', subscriptionId, member.memberId))).toBe(200);
    record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: false, autopay: { status: 'cancelled' } });
    expect(texts(record).at(-1)).toBe('Automatic renewal was cancelled at Razorpay.');
  });

  it('keeps a suspension while a charge extends the term, and records a charge for a member who was deleted', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    const { endDate, pricePerMonth } = (await stored(member)).membership;
    await patchMembership(member, { status: 'suspended' });
    expect(await webhook(charge(subscriptionId, member.memberId, pricePerMonth * 100, 'pay_suspended'))).toBe(200);
    const record = await stored(member);
    expect(record.membership.status).toBe('suspended');
    expect(record.membership.endDate > endDate).toBe(true);

    const warn = vi.spyOn(log, 'warn');
    expect(await webhook(charge('sub_gone', 'MEM-DELETED', 49900, 'pay_deleted'))).toBe(200);
    expect(warn).toHaveBeenCalledWith('An automatic renewal payment arrived for a member who was deleted', expect.objectContaining({ payment_id: expect.any(String) }));
    expect((await admin.get('/api/payments?memberId=MEM-DELETED')).body.data).toEqual([expect.objectContaining({ amount: 499, providerOrderId: 'order_pay_deleted' })]);
    expect(await webhook(subscriptionEvent('subscription.charged', 'sub_gone', 'MEM-DELETED', { id: 'pay_no_order', amount: 49900, status: 'captured' }))).toBe(200);
    expect((await admin.get('/api/payments?memberId=MEM-DELETED')).body.data).toContainEqual(expect.objectContaining({ providerOrderId: 'pay_no_order' }));
  });
});

describe('turning automatic renewal off', () => {
  it('cancels at Razorpay, keeps the term already paid for, and can be done by the member or by staff', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    const { endDate } = (await stored(member)).membership;
    const off = await member.client.delete('/api/payments/autopay');
    expect(off.status, off.text).toBe(200);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith(expect.objectContaining({ keyId: KEY_ID }), subscriptionId);
    expect(off.body.data.membership).toMatchObject({ endDate, autoRenew: false, autopay: { status: 'cancelled', endedAt: expect.any(String) } });
    expect(texts(await stored(member)).at(-1)).toBe(`Automatic renewal turned off by the member. The term runs to ${endDate}.`);
    const again = await member.client.delete('/api/payments/autopay');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('Automatic renewal is not on');

    await withAutopay(member);
    expect((await staff.client.delete('/api/payments/autopay')).status).toBe(400);
    expect((await staff.client.delete('/api/payments/autopay?memberId=MEM-NONE')).status).toBe(404);
    const byStaff = await staff.client.delete(`/api/payments/autopay?memberId=${member.memberId}`);
    expect(byStaff.status, byStaff.text).toBe(200);
    expect(texts(await stored(member)).at(-1)).toMatch(/^Automatic renewal turned off by staff\./);
  });

  it('counts one Razorpay has already ended as off, keeps it on when Razorpay cannot be reached, and turns it off here when the keys cannot be opened', async () => {
    await connect();
    const member = await activeMember(server, admin);
    await withAutopay(member);
    vi.spyOn(razorpay, 'cancelSubscription')
      .mockRejectedValueOnce(new RazorpayUnavailableError('down'))
      .mockRejectedValueOnce(new RazorpayUnavailableError('Razorpay answered 400', 400));
    const down = await member.client.delete('/api/payments/autopay');
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('Razorpay could not be reached to turn off automatic renewal. Try again in a moment');
    expect((await stored(member)).membership.autoRenew).toBe(true);
    expect((await member.client.delete('/api/payments/autopay')).status).toBe(200);

    await withAutopay(member);
    const key = process.env.PAYMENT_SECRETS_KEY;
    delete process.env.PAYMENT_SECRETS_KEY;
    const warn = vi.spyOn(log, 'warn');
    try {
      expect((await member.client.delete('/api/payments/autopay')).status).toBe(200);
    } finally {
      process.env.PAYMENT_SECRETS_KEY = key;
    }
    expect(warn).toHaveBeenCalledWith('An automatic renewal could not be cancelled at Razorpay: the studio\'s keys are not available', expect.anything());
    expect((await stored(member)).membership.autopay?.status).toBe('cancelled');
  });

  it('goes with a cancellation the member asks for, but not with a pause or a cancellation that is refused', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    const paused = await member.client.post(`/api/members/${member.memberId}/cancel`, { reason: 'injury', retentionOffer: 'pause' });
    expect(paused.status, paused.text).toBe(200);
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();
    expect((await stored(member)).membership.autoRenew).toBe(true);
    await patchMembership(member, { status: 'active', freeze: undefined });

    const cancelled = await member.client.post(`/api/members/${member.memberId}/cancel`, { reason: 'price', retentionOffer: 'declined' });
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith(expect.anything(), subscriptionId);
    const record = await stored(member);
    expect(record.membership).toMatchObject({ autoRenew: false, autopay: { status: 'cancelled' }, cancellation: { status: 'requested' } });
    expect(texts(record).at(-1)).toBe('Automatic renewal was turned off with the cancellation.');

    const lapsed = await activeMember(server, admin);
    await withAutopay(lapsed);
    await patchMembership(lapsed, { status: 'suspended' });
    vi.mocked(razorpay.cancelSubscription).mockClear();
    expect((await lapsed.client.post(`/api/members/${lapsed.memberId}/cancel`, { reason: 'price', retentionOffer: 'declined' })).status).toBe(409);
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();
  });

  it('goes with the member when an admin deletes them, and stops the delete while Razorpay cannot be reached', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const subscriptionId = await withAutopay(member);
    vi.spyOn(razorpay, 'cancelSubscription').mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(502);
    expect(await repos.members.findById(server.ctx, member.memberId)).not.toBeNull();
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(200);
    expect(razorpay.cancelSubscription).toHaveBeenLastCalledWith(expect.anything(), subscriptionId);
    expect((await admin.delete('/api/members/MEM-NONE')).status).toBe(404);
  });

  it('stays on through a renewal recorded at the desk and a staff edit', async () => {
    await connect();
    const member = await activeMember(server, admin);
    await withAutopay(member);
    expect((await admin.post(`/api/members/${member.memberId}/renew`, { months: 1, offlinePaymentConfirmed: true })).status).toBe(200);
    expect((await admin.put(`/api/members/${member.memberId}`, { phone: '+919876500000', membership: { status: 'active' } })).status).toBe(200);
    expect((await stored(member)).membership.autoRenew).toBe(true);
  });
});

describe('the studio\'s Razorpay account while members renew automatically', () => {
  it('cannot be disconnected or swapped for another account until their automatic renewals are off', async () => {
    await connect();
    const member = await activeMember(server, admin);
    await withAutopay(member);
    const disconnect = await admin.delete('/api/payments/settings');
    expect(disconnect.status).toBe(409);
    expect(disconnect.body.error).toBe('1 member has automatic renewal on. Turn it off for them first, or Razorpay keeps charging them with no one here to renew their memberships');
    const other = await admin.put('/api/payments/settings', { ...KEYS, keyId: 'rzp_live_ZyXwVu987654' });
    expect(other.status).toBe(409);
    expect(other.body.error).toBe('1 member has automatic renewal on the connected Razorpay account. Turn it off for them before connecting another account');
    expect((await admin.put('/api/payments/settings', KEYS)).status).toBe(200);

    const second = await activeMember(server, admin);
    await withAutopay(second);
    expect((await admin.delete('/api/payments/settings')).body.error).toMatch(/^2 members have automatic renewal on\./);
    await member.client.delete('/api/payments/autopay');
    await second.client.delete('/api/payments/autopay');
    expect((await admin.delete('/api/payments/settings')).status).toBe(200);
  });
});

describe('the first charge day', () => {
  it('is two days before the term ends, or null to charge at setup when that day is not after today', () => {
    expect(firstChargeDay('2027-02-10', '2027-01-20')).toBe('2027-02-08');
    expect(firstChargeDay('2027-01-22', '2027-01-20')).toBeNull();
    expect(firstChargeDay('2027-01-23', '2027-01-20')).toBe('2027-01-21');
    expect(firstChargeDay('2027-01-01', '2027-01-20')).toBeNull();
  });

  it('is taken at 9 in the morning at the studio', () => {
    expect(zonedHour('2027-01-21', 9, 'Asia/Kolkata').toISOString()).toBe('2027-01-21T03:30:00.000Z');
    expect(zonedHour('2027-07-01', 9, 'America/New_York').toISOString()).toBe('2027-07-01T13:00:00.000Z');
    expect(zonedHour('2027-01-21', 9, 'UTC').toISOString()).toBe('2027-01-21T09:00:00.000Z');
  });
});

describe('the Razorpay adapter for subscriptions', () => {
  const keys = { keyId: KEY_ID, keySecret: KEY_SECRET };
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('creates monthly plans and subscriptions, reads and cancels them, and checks Checkout\'s subscription signature', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer({ id: 'plan_1' }))
      .mockResolvedValueOnce(answer(subscription('sub_1', 'created')))
      .mockResolvedValueOnce(answer(subscription('sub_2', 'created')))
      .mockResolvedValueOnce(answer(subscription('sub_1', 'active')))
      .mockResolvedValueOnce(answer(subscription('sub_1', 'cancelled')))
      .mockResolvedValueOnce(answer({ error: { code: 'BAD_REQUEST_ERROR' } }, 400));
    expect(await razorpay.createPlan(keys, { name: 'Gold, monthly', amount: 199900, notes: { memberId: 'MEM-1' } })).toEqual({ id: 'plan_1' });
    expect(await razorpay.createSubscription(keys, { planId: 'plan_1', totalCount: 60, startAt: 1800000000, expireBy: 1790000000, notes: { memberId: 'MEM-1' } })).toMatchObject({ id: 'sub_1' });
    await razorpay.createSubscription(keys, { planId: 'plan_1', totalCount: 60, startAt: null, expireBy: 1790000000, notes: {} });
    expect((await razorpay.fetchSubscription(keys, 'sub_1')).status).toBe('active');
    expect((await razorpay.cancelSubscription(keys, 'sub_1')).status).toBe('cancelled');
    await expect(razorpay.cancelSubscription(keys, 'sub/1')).rejects.toMatchObject({ status: 400 });

    const bodies = fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
    expect(bodies).toEqual([
      [`${RAZORPAY_API}/plans`, 'POST', { period: 'monthly', interval: 1, item: { name: 'Gold, monthly', amount: 199900, currency: 'INR' }, notes: { memberId: 'MEM-1' } }],
      [`${RAZORPAY_API}/subscriptions`, 'POST', { plan_id: 'plan_1', total_count: 60, customer_notify: true, expire_by: 1790000000, notes: { memberId: 'MEM-1' }, start_at: 1800000000 }],
      [`${RAZORPAY_API}/subscriptions`, 'POST', { plan_id: 'plan_1', total_count: 60, customer_notify: true, expire_by: 1790000000, notes: {} }],
      [`${RAZORPAY_API}/subscriptions/sub_1`, 'GET', undefined],
      [`${RAZORPAY_API}/subscriptions/sub_1/cancel`, 'POST', { cancel_at_cycle_end: false }],
      [`${RAZORPAY_API}/subscriptions/sub%2F1/cancel`, 'POST', { cancel_at_cycle_end: false }]
    ]);

    expect(razorpay.subscriptionSignatureValid(KEY_SECRET, 'pay_1', 'sub_1', sign('pay_1|sub_1'))).toBe(true);
    expect(razorpay.subscriptionSignatureValid(KEY_SECRET, 'pay_1', 'sub_1', sign('sub_1|pay_1'))).toBe(false);
  });
});

