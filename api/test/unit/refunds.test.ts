// Refunds of online payments through the studio's Razorpay account (Phase 7): an admin's refund, taking back the
// months a full refund paid for, Razorpay's refund events, and refunds made in the Razorpay dashboard. Razorpay is
// never called: the adapter's methods are replaced, and its own test replaces fetch.
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { razorpay, RAZORPAY_API, RazorpayUnavailableError } from '../../src/application/payments/razorpay.js';
import type { Member, MemberPayment } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, signInAdmin, studioDate, type EnrolledMember } from '../helpers/fixtures.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const KEYS = { keyId: 'rzp_test_AbCdEf123456', keySecret: 'key-secret-from-razorpay', webhookSecret: 'webhook-secret-from-studio' };
const WEBHOOK = '/api/public/t/studio/payments/razorpay/webhook';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: { id: string; client: ApiClient };
let payments = 0;

const stored = async (member: EnrolledMember): Promise<Member> => (await repos.members.findById(server.ctx, member.memberId))!;
const texts = (member: Member) => (member.membership.activity ?? []).map(({ text }) => text);
const paymentRecord = async (id: string): Promise<MemberPayment> => (await repos.memberPayments.findById(server.ctx, id))!;

async function connect(): Promise<void> {
  vi.spyOn(razorpay, 'verifyKeys').mockResolvedValue();
  const response = await admin.put('/api/payments/settings', KEYS);
  expect(response.status, response.text).toBe(200);
}

/** A paid online payment of `amount` rupees for `months`, as Razorpay confirmed it. */
async function paid(member: EnrolledMember, amount = 1999, months = 1, status: MemberPayment['status'] = 'paid'): Promise<MemberPayment> {
  payments += 1;
  const payment: MemberPayment = {
    id: `PAY-REFUNDTEST${String(payments).padStart(4, '0')}`, memberId: member.memberId, purpose: 'renewal', months, amount, currency: 'INR',
    provider: 'razorpay', status, providerOrderId: `order_r${payments}`, providerPaymentId: status === 'paid' ? `pay_r${payments}` : null,
    createdAt: new Date().toISOString(), paidAt: status === 'paid' ? new Date().toISOString() : null
  };
  await repos.memberPayments.insert(server.ctx, payment);
  return payment;
}

function mockRefunds(status = 'pending') {
  let refunds = 0;
  return vi.spyOn(razorpay, 'refundPayment').mockImplementation(async (_keys, paymentId, refund) => ({ id: `rfnd_${++refunds}`, payment_id: paymentId, amount: refund.amount, status }));
}

const refund = (payment: MemberPayment, body: Record<string, unknown>, client = admin) => client.post(`/api/payments/${payment.id}/refund`, body);

async function webhook(event: string, entity: Record<string, unknown>): Promise<number> {
  const text = JSON.stringify({ event, payload: { refund: { entity } } });
  const response = await fetch(`${server.baseUrl}${WEBHOOK}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', KEYS.webhookSecret).update(text).digest('hex') }, body: text
  });
  return response.status;
}

beforeAll(async () => {
  process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString('base64');
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  staff = await createStaff(server, admin);
});

beforeEach(async () => {
  await repos.settings.deletePaymentGateway(server.ctx);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('refunding an online payment', () => {
  it('gives back part, then the rest, through Razorpay, keeping the term, and refuses more than was paid', async () => {
    await connect();
    const member = await activeMember(server, admin);
    const { endDate } = (await stored(member)).membership;
    const payment = await paid(member, 1999);
    const refundPayment = mockRefunds();

    const part = await refund(payment, { amount: 500, reason: '  Missed two weeks  ' });
    expect(part.status, part.text).toBe(201);
    expect(refundPayment).toHaveBeenCalledWith(expect.objectContaining({ keyId: KEYS.keyId }), payment.providerPaymentId, {
      amount: 50_000, receipt: expect.stringMatching(/^REF-[a-f0-9]{16}$/), notes: { paymentId: payment.id, memberId: member.memberId }
    });
    expect(part.body.data.payment.refunds).toEqual([{
      id: expect.stringMatching(/^REF-/), providerRefundId: 'rfnd_1', amount: 500, status: 'pending', reason: 'Missed two weeks',
      requestedBy: expect.any(String), createdAt: expect.any(String)
    }]);
    expect(part.body.data.member.membership.endDate).toBe(endDate);
    expect(texts(await stored(member)).at(-1)).toBe(`₹500 of Razorpay payment ${payment.providerPaymentId} was refunded. The term is unchanged.`);

    const tooMuch = await refund(payment, { amount: 1500, reason: 'Too much' });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error).toBe('You can refund up to ₹1,499 of this payment');
    const months = await refund(payment, { reason: 'The rest', takeBackMonths: true });
    expect(months.status).toBe(400);
    expect(months.body.error).toBe('Only a full refund can take back the months it paid for');

    const rest = await refund(payment, { reason: 'The rest' });
    expect(rest.status, rest.text).toBe(201);
    expect(rest.body.data.payment.refunds.map(({ amount }: { amount: number }) => amount)).toEqual([500, 1499]);
    const again = await refund(payment, { reason: 'Again' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('This payment has already been refunded in full');
  });

  it('takes back the months a full refund paid for, and the membership expires when that leaves it in the past', async () => {
    await connect();
    mockRefunds('processed');
    const member = await activeMember(server, admin);
    const { endDate } = (await stored(member)).membership;
    const payment = await paid(member, 5997, 3);
    const response = await refund(payment, { reason: 'Moved away', takeBackMonths: true });
    expect(response.status, response.text).toBe(201);
    expect(response.body.data.payment.refunds[0]).toMatchObject({ status: 'processed', monthsTakenBack: 3 });
    const shortened = (await stored(member)).membership;
    expect(shortened.endDate < endDate).toBe(true);
    expect(texts(await stored(member)).at(-1)).toBe(`₹5,997 of Razorpay payment ${payment.providerPaymentId} was refunded, taking back the 3 months it paid for. The term now ends ${shortened.endDate}.`);

    const lapsing = await activeMember(server, admin);
    const current = await stored(lapsing);
    await repos.members.save(server.ctx, { ...current, membership: { ...current.membership, endDate: addDays(studioDate(), 5) } });
    const lastMonth = await paid(lapsing, 1999, 1);
    expect((await refund(lastMonth, { reason: 'Never came', takeBackMonths: true })).status).toBe(201);
    expect((await stored(lapsing)).membership.status).toBe('expired');
  });

  it('records a refund of a payment whose member was deleted', async () => {
    await connect();
    mockRefunds();
    const member = await activeMember(server, admin);
    const payment = await paid(member);
    await repos.members.delete(server.ctx, member.memberId);
    const response = await refund(payment, { reason: 'Left the studio' });
    expect(response.status, response.text).toBe(201);
    expect(response.body.data.member).toBeNull();
    expect((await paymentRecord(payment.id)).refunds).toHaveLength(1);
  });

  it('is for admins, for paid payments of a connected studio, and says when Razorpay refuses or cannot be reached', async () => {
    const member = await activeMember(server, admin);
    const payment = await paid(member);
    expect((await refund(payment, { reason: 'No account' })).body.error).toBe('The studio does not take online payments yet');
    await connect();
    expect((await refund(payment, { reason: 'Staff' }, staff.client)).status).toBe(403);
    expect((await refund(payment, { reason: 'Member' }, member.client)).status).toBe(403);
    expect((await admin.post('/api/payments/PAY-MISSING/refund', { reason: 'Missing' })).status).toBe(404);
    expect((await admin.post('/api/payments/not%20an%20id/refund', { reason: 'Bad id' })).status).toBe(400);
    const unpaid = await paid(member, 1999, 1, 'created');
    const refused = await refund(unpaid, { reason: 'Unpaid' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('Only a paid payment can be refunded');
    expect((await refund(payment, { reason: 'x' })).body.error).toBe('Give a reason for the refund, in 3 to 200 characters');
    expect((await refund(payment, { reason: 'Half', amount: 10.5 })).body.error).toBe('Enter the refund in whole rupees');

    vi.spyOn(razorpay, 'refundPayment')
      .mockRejectedValueOnce(new RazorpayUnavailableError('Razorpay answered 400', 400))
      .mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    const balance = await refund(payment, { reason: 'No balance' });
    expect(balance.status).toBe(409);
    expect(balance.body.error).toBe('Razorpay refused the refund. Check the payment and your account balance in the Razorpay dashboard');
    const down = await refund(payment, { reason: 'Down' });
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('Razorpay could not be reached. Try again in a moment');
    expect((await paymentRecord(payment.id)).refunds).toBeUndefined();
  });

  it('shows members their refunds without the staff account that asked for them', async () => {
    await connect();
    mockRefunds();
    const member = await activeMember(server, admin);
    const payment = await paid(member);
    await refund(payment, { reason: 'Goodwill', amount: 100 });
    const own = (await member.client.get('/api/payments')).body.data;
    expect(own[0].refunds[0]).toMatchObject({ amount: 100, reason: 'Goodwill' });
    expect(own[0].refunds[0]).not.toHaveProperty('requestedBy');
    const forStaff = (await staff.client.get(`/api/payments?memberId=${member.memberId}`)).body.data;
    expect(forStaff[0].refunds[0].requestedBy).toEqual(expect.any(String));
  });
});

describe('Razorpay\'s refund events', () => {
  it('moves a pending refund to processed or failed, once, and notes a failed one that took months back', async () => {
    await connect();
    mockRefunds();
    const member = await activeMember(server, admin);
    const first = await paid(member, 1999, 1);
    const second = await paid(member, 1999, 1);
    await refund(first, { reason: 'Processed later' });
    await refund(second, { reason: 'Fails later', takeBackMonths: true });
    const [firstRefund] = (await paymentRecord(first.id)).refunds!;

    expect(await webhook('refund.created', { id: 'rfnd_1', payment_id: first.providerPaymentId, amount: 199_900, status: 'pending' })).toBe(200);
    expect(await webhook('refund.processed', { id: 'rfnd_other', payment_id: first.providerPaymentId, amount: 199_900, status: 'processed', receipt: firstRefund.id })).toBe(200);
    expect((await paymentRecord(first.id)).refunds).toEqual([expect.objectContaining({ status: 'processed', providerRefundId: 'rfnd_other' })]);
    expect(await webhook('refund.failed', { id: 'rfnd_other', payment_id: first.providerPaymentId, amount: 199_900, status: 'failed' })).toBe(200);
    expect((await paymentRecord(first.id)).refunds![0].status).toBe('processed');

    expect(await webhook('refund.failed', { id: 'rfnd_2', payment_id: second.providerPaymentId, amount: 199_900, status: 'failed' })).toBe(200);
    expect((await paymentRecord(second.id)).refunds![0].status).toBe('failed');
    expect(texts(await stored(member)).at(-1)).toBe(`Razorpay could not complete the ₹1,999 refund of payment ${second.providerPaymentId}. The month taken back with it was not given back.`);
    // What failed can be refunded again.
    expect((await refund(second, { reason: 'Try again' })).status).toBe(201);
  });

  it('notes a failed refund that kept the term, and records one made in the Razorpay dashboard', async () => {
    await connect();
    mockRefunds();
    const member = await activeMember(server, admin);
    const payment = await paid(member, 1999, 1);
    await refund(payment, { reason: 'Partial', amount: 999 });
    expect(await webhook('refund.failed', { id: 'rfnd_1', payment_id: payment.providerPaymentId, amount: 99_900, status: 'failed' })).toBe(200);
    expect(texts(await stored(member)).at(-1)).toBe(`Razorpay could not complete the ₹999 refund of payment ${payment.providerPaymentId}.`);
    const twoMonths = await paid(member, 3998, 2);
    await refund(twoMonths, { reason: 'Two months', takeBackMonths: true });
    expect(await webhook('refund.failed', { id: 'rfnd_2', payment_id: twoMonths.providerPaymentId, amount: 399_800, status: 'failed' })).toBe(200);
    expect(texts(await stored(member)).at(-1)).toBe(`Razorpay could not complete the ₹3,998 refund of payment ${twoMonths.providerPaymentId}. The 2 months taken back with it were not given back.`);

    expect(await webhook('refund.processed', { id: 'rfnd_dash', payment_id: payment.providerPaymentId, amount: 50_000, status: 'processed' })).toBe(200);
    const refunds = (await paymentRecord(payment.id)).refunds!;
    expect(refunds.at(-1)).toMatchObject({ providerRefundId: 'rfnd_dash', amount: 500, status: 'processed', reason: 'Refunded in the Razorpay dashboard', requestedBy: null });
    expect(texts(await stored(member)).at(-1)).toBe(`₹500 of Razorpay payment ${payment.providerPaymentId} was refunded. The term is unchanged.`);
  });

  it('records a dashboard refund of a payment never refunded here, and updates one refund among several', async () => {
    await connect();
    mockRefunds();
    const member = await activeMember(server, admin);
    const untouched = await paid(member, 1999, 1);
    expect(await webhook('refund.processed', { id: 'rfnd_dash', payment_id: untouched.providerPaymentId, amount: 199_900, status: 'processed' })).toBe(200);
    expect((await paymentRecord(untouched.id)).refunds).toEqual([expect.objectContaining({ amount: 1999, reason: 'Refunded in the Razorpay dashboard' })]);

    const split = await paid(member, 1999, 1);
    await refund(split, { reason: 'First part', amount: 500 });
    await refund(split, { reason: 'Second part', amount: 500 });
    expect(await webhook('refund.processed', { id: 'rfnd_2', payment_id: split.providerPaymentId, amount: 50_000, status: 'processed' })).toBe(200);
    expect((await paymentRecord(split.id)).refunds!.map(({ status }) => status)).toEqual(['pending', 'processed']);
  });

  it('ignores refunds of payments that are not ours, events with missing fields, and members who were deleted', async () => {
    await connect();
    mockRefunds();
    expect(await webhook('refund.processed', { id: 'rfnd_x', payment_id: 'pay_not_ours', amount: 100, status: 'processed' })).toBe(200);
    expect(await webhook('refund.processed', { id: 'rfnd_x', amount: 100 })).toBe(200);
    expect(await webhook('refund.speed_changed', { id: 'rfnd_x', payment_id: 'pay_not_ours', amount: 100 })).toBe(200);
    const member = await activeMember(server, admin);
    const payment = await paid(member);
    await refund(payment, { reason: 'Before deleting', amount: 100 });
    await repos.members.delete(server.ctx, member.memberId);
    expect(await webhook('refund.failed', { id: 'rfnd_1', payment_id: payment.providerPaymentId, amount: 10_000, status: 'failed' })).toBe(200);
    expect(await webhook('refund.processed', { id: 'rfnd_dash2', payment_id: payment.providerPaymentId, amount: 10_000, status: 'processed' })).toBe(200);
    expect((await paymentRecord(payment.id)).refunds!.map(({ status }) => status)).toEqual(['failed', 'processed']);
  });
});

describe('the Razorpay adapter for refunds', () => {
  it('asks for a normal refund, with the receipt as the idempotency key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ id: 'rfnd_1', payment_id: 'pay_1', amount: 100, status: 'pending' }), { status: 200 }));
    const keys = { keyId: KEYS.keyId, keySecret: KEYS.keySecret };
    expect(await razorpay.refundPayment(keys, 'pay/1', { amount: 100, receipt: 'REF-0123456789abcdef', notes: { paymentId: 'PAY-1' } })).toMatchObject({ id: 'rfnd_1' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${RAZORPAY_API}/payments/pay%2F1/refund`);
    expect(JSON.parse(String(init!.body))).toEqual({ amount: 100, receipt: 'REF-0123456789abcdef', notes: { paymentId: 'PAY-1' }, speed: 'normal' });
    expect(init!.headers).toMatchObject({ 'X-Refund-Idempotency': 'REF-0123456789abcdef', 'Content-Type': 'application/json' });
  });
});
