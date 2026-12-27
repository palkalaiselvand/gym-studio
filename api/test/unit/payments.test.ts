// Online payments through each studio's own Razorpay account (Phase 7): connecting the account, a member's
// checkout, confirming a payment from Razorpay Checkout or a signed webhook, and the adapter itself. Razorpay is
// never called: the adapter's methods are replaced, and its own tests replace fetch.
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, readPaymentSecretsKey } from '../../src/config.js';
import type { Repositories } from '../../src/application/persistence.js';
import { razorpay, RAZORPAY_API, RazorpayAuthError, RazorpayUnavailableError } from '../../src/application/payments/razorpay.js';
import { open, seal } from '../../src/application/payments/secrets.js';
import { log } from '../../src/logger.js';
import type { Member, MemberPayment } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollMember, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const KEY_ID = 'rzp_test_AbCdEf123456';
const KEY_SECRET = 'key-secret-from-razorpay';
const WEBHOOK_SECRET = 'webhook-secret-from-studio';
const KEYS = { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET };
const SERVER_KEY = randomBytes(32).toString('base64');
const WEBHOOK = '/api/public/t/studio/payments/razorpay/webhook';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: { client: ApiClient };
let orders = 0;

const sign = (text: string, secret = KEY_SECRET) => createHmac('sha256', secret).update(text).digest('hex');
const stored = async (member: EnrolledMember): Promise<Member> => (await repos.members.findById(server.ctx, member.memberId))!;
const texts = (member: Member) => (member.membership.activity ?? []).map(({ text }) => text);

function mockRazorpay() {
  vi.spyOn(razorpay, 'verifyKeys').mockResolvedValue();
  vi.spyOn(razorpay, 'createOrder').mockImplementation(async (_keys, order) => ({
    id: `order_${++orders}`, amount: order.amount, currency: 'INR', receipt: order.receipt, status: 'created'
  }));
}

/** Razorpay reports the payment captured, for the order and amount given. */
function captured(orderId: string, amount: number, status = 'captured') {
  return vi.spyOn(razorpay, 'fetchPayment').mockImplementation(async (_keys, id) => ({ id, order_id: orderId, amount, currency: 'INR', status }));
}

async function connect(): Promise<void> {
  mockRazorpay();
  const response = await admin.put('/api/payments/settings', KEYS);
  expect(response.status, response.text).toBe(200);
}

async function checkout(member: EnrolledMember, body: Record<string, unknown> = { purpose: 'activation' }) {
  const response = await member.client.post('/api/payments/checkout', body);
  expect(response.status, response.text).toBe(201);
  return response.body.data as { paymentId: string; orderId: string; amount: number };
}

const confirm = (member: EnrolledMember, orderId: string, paymentId = 'pay_1', signature = sign(`${orderId}|${paymentId}`)) =>
  member.client.post('/api/payments/confirm', { razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature });

/** Sends a webhook as Razorpay would: the exact bytes, signed with the webhook secret. */
async function webhook(body: unknown, signature?: string | null): Promise<{ status: number; body: any }> {
  const text = JSON.stringify(body);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (signature !== null) headers['X-Razorpay-Signature'] = signature ?? sign(text, WEBHOOK_SECRET);
  const response = await fetch(`${server.baseUrl}${WEBHOOK}`, { method: 'POST', headers, body: text });
  return { status: response.status, body: await response.json() };
}

const paymentEvent = (event: string, orderId: string, amount: number, id = 'pay_hook') =>
  ({ event, payload: { payment: { entity: { id, order_id: orderId, amount, status: event === 'payment.failed' ? 'failed' : 'captured' } } } });

beforeAll(async () => {
  process.env.PAYMENT_SECRETS_KEY = SERVER_KEY;
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  staff = await createStaff(server, admin);
});

beforeEach(async () => {
  process.env.PAYMENT_SECRETS_KEY = SERVER_KEY;
  await repos.settings.deletePaymentGateway(server.ctx);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('connecting the studio\'s Razorpay account', () => {
  it('connects after Razorpay accepts the keys, and stores the secrets sealed, never sending them back', async () => {
    const before = await admin.get('/api/payments/settings');
    expect(before.body.data).toEqual({
      provider: 'razorpay', connected: false, available: true, keyId: null, mode: null, connectedAt: null,
      webhookPath: '/api/public/t/studio/payments/razorpay/webhook'
    });
    mockRazorpay();
    const saved = await admin.put('/api/payments/settings', { ...KEYS, keyId: `  ${KEY_ID} ` });
    expect(saved.status, saved.text).toBe(200);
    expect(razorpay.verifyKeys).toHaveBeenCalledWith({ keyId: KEY_ID, keySecret: KEY_SECRET });
    expect(saved.body.data).toMatchObject({ connected: true, keyId: KEY_ID, mode: 'test', connectedAt: expect.any(String) });
    expect(saved.text).not.toContain(KEY_SECRET);
    expect(saved.text).not.toContain(WEBHOOK_SECRET);
    const record = (await repos.settings.getPaymentGateway(server.ctx))!;
    expect(JSON.stringify(record)).not.toContain(KEY_SECRET);
    expect(open(record.keySecret, Buffer.from(SERVER_KEY, 'base64'))).toBe(KEY_SECRET);
    expect(open(record.webhookSecret, Buffer.from(SERVER_KEY, 'base64'))).toBe(WEBHOOK_SECRET);
    expect((await admin.get('/api/payments/settings')).body.data.connected).toBe(true);

    const live = await admin.put('/api/payments/settings', { ...KEYS, keyId: 'rzp_live_AbCdEf123456' });
    expect(live.body.data.mode).toBe('live');
  });

  it('refuses keys that do not look like Razorpay\'s or that Razorpay rejects, and says when Razorpay is down', async () => {
    expect((await admin.put('/api/payments/settings', { ...KEYS, keyId: 'pk_test_123456' })).body.error).toBe('Enter a Razorpay key id, which starts with rzp_test_ or rzp_live_');
    expect((await admin.put('/api/payments/settings', { ...KEYS, keySecret: 'short' })).status).toBe(400);
    expect((await admin.put('/api/payments/settings', { keyId: KEY_ID })).status).toBe(400);
    vi.spyOn(razorpay, 'verifyKeys').mockRejectedValueOnce(new RazorpayAuthError('no')).mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    const rejected = await admin.put('/api/payments/settings', KEYS);
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Razorpay did not accept that key id and key secret');
    const down = await admin.put('/api/payments/settings', KEYS);
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('Razorpay could not be reached. Try again in a moment');
    expect(await repos.settings.getPaymentGateway(server.ctx)).toBeNull();
  });

  it('disconnects, after which members cannot pay online', async () => {
    await connect();
    const member = await enrollMember(server);
    expect((await member.client.get('/api/payments/options')).body.data).toEqual({ online: true, mode: 'test' });
    const removed = await admin.delete('/api/payments/settings');
    expect(removed.body.data.connected).toBe(false);
    expect((await member.client.get('/api/payments/options')).body.data).toEqual({ online: false, mode: null });
    const refused = await member.client.post('/api/payments/checkout', { purpose: 'activation' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('The studio does not take online payments yet');
  });

  it('is for admins only', async () => {
    const member = await enrollMember(server);
    expect((await staff.client.get('/api/payments/settings')).status).toBe(403);
    expect((await staff.client.put('/api/payments/settings', KEYS)).status).toBe(403);
    expect((await member.client.delete('/api/payments/settings')).status).toBe(403);
    expect((await new ApiClient(server.baseUrl).get('/api/payments/options')).status).toBe(401);
  });

  it('answers 500 with a fixed message when the settings cannot be read or removed', async () => {
    silenceConsole();
    failWhen(repos.settings, 'getPaymentGateway');
    failWhen(repos.settings, 'deletePaymentGateway');
    expect((await admin.get('/api/payments/settings')).body).toEqual({ success: false, error: 'The payment settings could not be loaded' });
    expect((await admin.get('/api/payments/options')).body).toEqual({ success: false, error: 'The payment options could not be loaded' });
    expect((await admin.delete('/api/payments/settings')).body).toEqual({ success: false, error: 'The Razorpay account could not be disconnected' });
  });

  it('turns payments off on a server without PAYMENT_SECRETS_KEY, or one whose key cannot open the stored secrets', async () => {
    await connect();
    delete process.env.PAYMENT_SECRETS_KEY;
    expect((await admin.get('/api/payments/settings')).body.data).toMatchObject({ connected: true, available: false });
    expect((await admin.get('/api/payments/options')).body.data.online).toBe(false);
    const refused = await admin.put('/api/payments/settings', KEYS);
    expect(refused.status).toBe(503);
    expect(refused.body.error).toMatch(/^Online payments are not set up on this server/);

    process.env.PAYMENT_SECRETS_KEY = randomBytes(32).toString('base64');
    const logged = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    expect((await admin.get('/api/payments/options')).body.data.online).toBe(false);
    expect(logged).toHaveBeenCalledWith('The studio\'s payment keys could not be opened with PAYMENT_SECRETS_KEY', expect.any(Error));
  });
});

describe('a member\'s checkout', () => {
  beforeEach(connect);

  it('creates a Razorpay order for the first month\'s price, and records the payment as created', async () => {
    const member = await enrollMember(server, { planId: 'Gold' });
    const price = (await stored(member)).membership.pricePerMonth;
    const started = await member.client.post('/api/payments/checkout', { purpose: 'activation', months: 12 });
    expect(started.status, started.text).toBe(201);
    const checkoutData = started.body.data;
    expect(checkoutData).toMatchObject({
      provider: 'razorpay', keyId: KEY_ID, amount: price * 100, currency: 'INR', studioName: expect.any(String),
      description: 'Gold membership, first month', prefill: { name: expect.any(String), email: member.email, contact: expect.any(String) }
    });
    expect(razorpay.createOrder).toHaveBeenCalledWith(
      { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET },
      { amount: price * 100, receipt: checkoutData.paymentId, notes: { memberId: member.memberId, purpose: 'activation' } }
    );
    expect(await repos.memberPayments.findById(server.ctx, checkoutData.paymentId)).toEqual({
      id: checkoutData.paymentId, memberId: member.memberId, purpose: 'activation', months: 1, amount: price, currency: 'INR', provider: 'razorpay',
      status: 'created', providerOrderId: checkoutData.orderId, providerPaymentId: null, createdAt: expect.any(String), paidAt: null
    });
  });

  it('prices a renewal by its months, one month when none is chosen', async () => {
    const member = await activeMember(server, admin);
    const price = (await stored(member)).membership.pricePerMonth;
    const three = await checkout(member, { purpose: 'renewal', months: 3 });
    expect(three.amount).toBe(price * 300);
    expect((await member.client.post('/api/payments/checkout', { purpose: 'renewal' })).body.data).toMatchObject({
      amount: price * 100, description: expect.stringMatching(/, 1 month$/)
    });
    expect((await member.client.post('/api/payments/checkout', { purpose: 'renewal', months: 2 })).body.error).toBe('Choose 1, 3, 6, or 12 months');
  });

  it('refuses a payment that does not fit the membership', async () => {
    const pending = await enrollMember(server);
    const active = await activeMember(server, admin);
    const refused = async (member: EnrolledMember, body: Record<string, unknown>, message: string) => {
      const response = await member.client.post('/api/payments/checkout', body);
      expect(response.status).toBe(409);
      expect(response.body.error).toBe(message);
    };
    await refused(pending, { purpose: 'renewal' }, 'Pay for your first month before renewing');
    await refused(active, { purpose: 'activation' }, 'Your membership is already active; renew it instead');
    const current = await stored(pending);
    await repos.members.save(server.ctx, { ...current, duplicateReview: { status: 'review_required', candidateMemberIds: [] } });
    await refused(pending, { purpose: 'activation' }, 'The studio needs to review your enrollment before you can pay. Please contact the front desk');
    const suspended = await stored(active);
    await repos.members.save(server.ctx, { ...suspended, membership: { ...suspended.membership, status: 'suspended' } });
    await refused(active, { purpose: 'renewal' }, 'Your membership is suspended. Please contact the front desk');
    const free = await enrollMember(server);
    const freeMember = await stored(free);
    await repos.members.save(server.ctx, { ...freeMember, membership: { ...freeMember.membership, pricePerMonth: 0 } });
    await refused(free, { purpose: 'activation' }, 'Your plan has no price to pay. Please contact the front desk');
    expect((await pending.client.post('/api/payments/checkout', { purpose: 'gift' })).status).toBe(400);
  });

  it('is for members paying for themselves, and says when Razorpay is down', async () => {
    expect((await staff.client.post('/api/payments/checkout', { purpose: 'activation' })).status).toBe(403);
    const member = await enrollMember(server);
    vi.spyOn(razorpay, 'createOrder').mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    const down = await member.client.post('/api/payments/checkout', { purpose: 'activation' });
    expect(down.status).toBe(502);
    expect((await member.client.get('/api/payments')).body.data).toEqual([]);
  });
});

describe('confirming a payment from Razorpay Checkout', () => {
  beforeEach(connect);

  it('activates the membership once Razorpay reports the payment captured, and records it everywhere', async () => {
    const member = await enrollMember(server);
    const order = await checkout(member);
    captured(order.orderId, order.amount);
    const confirmed = await confirm(member, order.orderId, 'pay_first');
    expect(confirmed.status, confirmed.text).toBe(200);
    expect(razorpay.fetchPayment).toHaveBeenCalledWith(expect.objectContaining({ keyId: KEY_ID }), 'pay_first');
    const { payment, member: updated } = confirmed.body.data as { payment: MemberPayment; member: Member };
    expect(payment).toMatchObject({ status: 'paid', providerPaymentId: 'pay_first', paidAt: expect.any(String) });
    expect(updated.membership).toMatchObject({
      status: 'active', paymentStatus: 'paid',
      lastOnlinePayment: { paymentId: 'pay_first', paidAt: payment.paidAt, months: 1, amount: order.amount / 100 }
    });
    expect(texts(updated).at(-1)).toMatch(new RegExp(`^Activated after ₹${(order.amount / 100).toLocaleString('en-IN')} was paid online \\(Razorpay payment pay_first\\)\\. The term runs`));
    expect((await repos.enrollments.findByMember(server.ctx, member.memberId))!).toMatchObject({
      status: 'ACTIVE', payment: { status: 'PAID_ONLINE', paymentId: payment.id, providerPaymentId: 'pay_first', paidAt: payment.paidAt }
    });
    expect((await member.client.get('/api/members/' + member.memberId)).body.data.membership.status).toBe('active');

    // Confirming again (a second tab, a retry) changes nothing.
    const again = await confirm(member, order.orderId, 'pay_first');
    expect(again.status).toBe(200);
    expect(again.body.data.member.membership.endDate).toBe(updated.membership.endDate);
    expect(texts(await stored(member))).toHaveLength(texts(updated).length);
  });

  it('renews by the months paid for, and keeps the money of an activation paid after staff activated the member', async () => {
    const member = await activeMember(server, admin);
    const before = (await stored(member)).membership.endDate;
    const order = await checkout(member, { purpose: 'renewal', months: 3 });
    captured(order.orderId, order.amount);
    const renewed = await confirm(member, order.orderId, 'pay_renew');
    expect(renewed.body.data.member.membership.endDate > before).toBe(true);
    expect(texts(renewed.body.data.member).at(-1)).toMatch(/^Renewed for 3 months after ₹[\d,]+ was paid online \(Razorpay payment pay_renew\), to /);
    expect((await repos.enrollments.findByMember(server.ctx, member.memberId))!.payment).toMatchObject({ status: 'PAID_ONLINE', renewalMonths: 3 });

    const late = await enrollMember(server);
    const lateOrder = await checkout(late);
    expect((await admin.post(`/api/members/${late.memberId}/activate`, { offlinePaymentConfirmed: true })).status).toBe(200);
    const activatedEnd = (await stored(late)).membership.endDate;
    captured(lateOrder.orderId, lateOrder.amount);
    const kept = await confirm(late, lateOrder.orderId, 'pay_late');
    expect(kept.body.data.member.membership.endDate > activatedEnd).toBe(true);
    expect(texts(kept.body.data.member).at(-1)).toMatch(/^Renewed for 1 month after/);
  });

  it('refuses a confirmation it cannot verify with Razorpay', async () => {
    const member = await enrollMember(server);
    const other = await enrollMember(server);
    const order = await checkout(member);
    const refused = async (response: Promise<{ status: number; body: any }>, status: number, message: string) => {
      const answer = await response;
      expect(answer.status).toBe(status);
      expect(answer.body.error).toBe(message);
    };
    await refused(confirm(other, order.orderId), 404, 'Payment not found');
    await refused(confirm(member, 'order_unknown'), 404, 'Payment not found');
    await refused(confirm(member, order.orderId, 'pay_1', sign('forged')), 400, 'The payment could not be verified with Razorpay');
    vi.spyOn(razorpay, 'fetchPayment').mockRejectedValueOnce(new RazorpayUnavailableError('down'));
    await refused(confirm(member, order.orderId), 502, 'Razorpay could not be reached. Try again in a moment');
    captured('order_other', order.amount);
    await refused(confirm(member, order.orderId), 400, 'The payment could not be verified with Razorpay');
    captured(order.orderId, order.amount - 100);
    await refused(confirm(member, order.orderId), 400, 'The payment could not be verified with Razorpay');
    captured(order.orderId, order.amount, 'authorized');
    await refused(confirm(member, order.orderId), 409, 'Razorpay has not confirmed this payment yet. Your membership updates as soon as it does');
    expect((await stored(member)).membership.status).toBe('pending');
    expect((await member.client.post('/api/payments/confirm', { razorpayOrderId: order.orderId })).status).toBe(400);

    await repos.settings.deletePaymentGateway(server.ctx);
    await refused(confirm(member, order.orderId), 409, 'The studio does not take online payments yet');
  });

  it('lists a member\'s own payments, newest first, and any member\'s for staff', async () => {
    const member = await enrollMember(server);
    const first = await checkout(member);
    const second = await checkout(member);
    const ids = (response: { body: { data: MemberPayment[] } }) => response.body.data.map((payment) => payment.id);
    expect(ids(await member.client.get('/api/payments?memberId=someone-else'))).toEqual([second.paymentId, first.paymentId]);
    expect(ids(await staff.client.get(`/api/payments?memberId=${member.memberId}`))).toEqual([second.paymentId, first.paymentId]);
    const unnamed = await staff.client.get('/api/payments');
    expect(unnamed.status).toBe(400);
    expect(unnamed.body.error).toBe('Choose a member by id');
  });
});

describe('Razorpay\'s webhook', () => {
  beforeEach(connect);

  it('applies a paid order once, even when Checkout confirms it too', async () => {
    const member = await activeMember(server, admin);
    const before = (await stored(member)).membership.endDate;
    const order = await checkout(member, { purpose: 'renewal', months: 1 });
    const accepted = await webhook(paymentEvent('order.paid', order.orderId, order.amount));
    expect(accepted).toEqual({ status: 200, body: { success: true } });
    const afterHook = await stored(member);
    expect(afterHook.membership.endDate > before).toBe(true);
    expect((await repos.memberPayments.findById(server.ctx, order.paymentId))!).toMatchObject({ status: 'paid', providerPaymentId: 'pay_hook' });
    expect((await webhook(paymentEvent('payment.captured', order.orderId, order.amount))).status).toBe(200);
    const again = await confirm(member, order.orderId, 'pay_hook');
    expect(again.body.data.member.membership.endDate).toBe(afterHook.membership.endDate);
    expect((await stored(member)).membership.endDate).toBe(afterHook.membership.endDate);
  });

  it('marks a failed payment, and still applies a later success on the same order', async () => {
    const member = await enrollMember(server);
    const order = await checkout(member);
    await webhook(paymentEvent('payment.failed', order.orderId, order.amount, 'pay_declined'));
    expect((await repos.memberPayments.findById(server.ctx, order.paymentId))!.status).toBe('failed');
    await webhook(paymentEvent('payment.captured', order.orderId, order.amount, 'pay_retry'));
    expect((await stored(member)).membership.status).toBe('active');
    await webhook(paymentEvent('payment.failed', order.orderId, order.amount, 'pay_late_failure'));
    expect((await repos.memberPayments.findById(server.ctx, order.paymentId))!).toMatchObject({ status: 'paid', providerPaymentId: 'pay_retry' });
  });

  it('ignores events it does not act on, orders that are not ours, and amounts that do not match', async () => {
    const member = await enrollMember(server);
    const order = await checkout(member);
    const warned = vi.spyOn(log, 'warn');
    expect((await webhook({ event: 'refund.created', payload: {} })).status).toBe(200);
    expect((await webhook(paymentEvent('order.paid', 'order_not_ours', 100))).status).toBe(200);
    expect((await webhook({ event: 'order.paid', payload: { payment: { entity: { order_id: order.orderId } } } })).status).toBe(200);
    expect((await webhook(paymentEvent('order.paid', order.orderId, order.amount + 100))).status).toBe(200);
    expect((await webhook({ event: 'payment.authorized', payload: { payment: { entity: { id: 'pay_x', order_id: order.orderId } } } })).status).toBe(200);
    expect((await webhook({})).status).toBe(200);
    expect(warned).toHaveBeenCalledWith('A Razorpay payment did not match its order\'s amount', { payment_id: order.paymentId });
    expect((await stored(member)).membership.status).toBe('pending');
  });

  it('refuses a webhook without a valid signature, and one for a studio without an account', async () => {
    const member = await enrollMember(server);
    const order = await checkout(member);
    const forged = await webhook(paymentEvent('order.paid', order.orderId, order.amount), sign('other', WEBHOOK_SECRET));
    expect(forged.status).toBe(400);
    expect(forged.body.error).toBe('The webhook signature is not valid');
    expect((await webhook(paymentEvent('order.paid', order.orderId, order.amount), null)).status).toBe(400);
    expect((await stored(member)).membership.status).toBe('pending');
    await repos.settings.deletePaymentGateway(server.ctx);
    expect((await webhook(paymentEvent('order.paid', order.orderId, order.amount))).status).toBe(404);
  });

  it('records a payment for a member deleted after paying', async () => {
    silenceConsole();
    const member = await enrollMember(server);
    const order = await checkout(member);
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(200);
    expect((await webhook(paymentEvent('order.paid', order.orderId, order.amount))).status).toBe(200);
    expect((await repos.memberPayments.findById(server.ctx, order.paymentId))!.status).toBe('paid');
    expect(log.warn).toHaveBeenCalledWith('An online payment arrived for a member who was deleted', { payment_id: order.paymentId });
  });
});

describe('the Razorpay adapter', () => {
  const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const keys = { keyId: KEY_ID, keySecret: KEY_SECRET };

  it('calls Razorpay with the studio\'s keys', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer(200, { items: [] }))
      .mockResolvedValueOnce(answer(200, { id: 'order_1', amount: 99_900, currency: 'INR', receipt: 'PAY-1', status: 'created' }))
      .mockResolvedValueOnce(answer(200, { id: 'pay 1', order_id: 'order_1', amount: 99_900, currency: 'INR', status: 'captured' }));
    await razorpay.verifyKeys(keys);
    const order = await razorpay.createOrder(keys, { amount: 99_900, receipt: 'PAY-1', notes: { memberId: 'MEM-1' } });
    const payment = await razorpay.fetchPayment(keys, 'pay 1');
    expect(order.id).toBe('order_1');
    expect(payment.status).toBe('captured');
    const auth = `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}`;
    expect(fetched.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [`${RAZORPAY_API}/orders?count=1`, 'GET'], [`${RAZORPAY_API}/orders`, 'POST'], [`${RAZORPAY_API}/payments/pay%201`, 'GET']
    ]);
    expect(fetched.mock.calls[0][1]!.headers).toEqual({ Authorization: auth });
    expect(fetched.mock.calls[1][1]!.headers).toEqual({ Authorization: auth, 'Content-Type': 'application/json' });
    expect(JSON.parse(fetched.mock.calls[1][1]!.body as string)).toEqual({ amount: 99_900, receipt: 'PAY-1', notes: { memberId: 'MEM-1' }, currency: 'INR' });
  });

  it('tells refused keys apart from an unreachable or failing Razorpay', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(answer(401))
      .mockResolvedValueOnce(answer(500))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(razorpay.verifyKeys(keys)).rejects.toThrow(RazorpayAuthError);
    await expect(razorpay.fetchPayment(keys, 'pay_1')).rejects.toThrow(new RazorpayUnavailableError('Razorpay answered 500 to GET /payments/pay_1', 500));
    await expect(razorpay.verifyKeys(keys)).rejects.toThrow(new RazorpayUnavailableError('Razorpay could not be reached: TypeError'));
  });

  it('checks Checkout\'s and the webhook\'s signatures', () => {
    expect(razorpay.checkoutSignatureValid(KEY_SECRET, 'order_1', 'pay_1', sign('order_1|pay_1'))).toBe(true);
    expect(razorpay.checkoutSignatureValid(KEY_SECRET, 'order_1', 'pay_2', sign('order_1|pay_1'))).toBe(false);
    expect(razorpay.checkoutSignatureValid(KEY_SECRET, 'order_1', 'pay_1', 'abc')).toBe(false);
    const body = Buffer.from('{"event":"order.paid"}');
    expect(razorpay.webhookSignatureValid(WEBHOOK_SECRET, body, sign(body.toString(), WEBHOOK_SECRET))).toBe(true);
    expect(razorpay.webhookSignatureValid('other-secret', body, sign(body.toString(), WEBHOOK_SECRET))).toBe(false);
  });
});

describe('sealed secrets and PAYMENT_SECRETS_KEY', () => {
  it('seals a secret so only the same key opens it, each time differently', () => {
    const key = randomBytes(32);
    const first = seal('secret', key);
    expect(open(first, key)).toBe('secret');
    expect(seal('secret', key).data).not.toBe(first.data);
    expect(() => open(first, randomBytes(32))).toThrow();
    expect(() => open({ ...first, data: Buffer.from('other').toString('base64') }, key)).toThrow();
  });

  it('accepts only 32 bytes in base64, and nothing for no key', () => {
    expect(readPaymentSecretsKey({})).toBeNull();
    expect(readPaymentSecretsKey({ PAYMENT_SECRETS_KEY: '  ' })).toBeNull();
    expect(readPaymentSecretsKey({ PAYMENT_SECRETS_KEY: SERVER_KEY })!.length).toBe(32);
    for (const wrong of [randomBytes(16).toString('base64'), 'not base64!']) {
      expect(() => readPaymentSecretsKey({ PAYMENT_SECRETS_KEY: wrong })).toThrow(/^PAYMENT_SECRETS_KEY must be 32 random bytes in base64/);
    }
    expect(() => loadConfig({ DATABASE_URL: 'postgres://localhost/db', PAYMENT_SECRETS_KEY: 'short' })).toThrow(/PAYMENT_SECRETS_KEY must be 32 random bytes/);
  });
});
