// Online payments through each studio's own Razorpay account (Phase 7). Admins connect the account; members pay for
// their own membership. Money goes straight to the studio: Gym Studio never holds it, and card or bank details never
// reach this server.
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { studioTimeZone, studioToday, zonedHour } from '../application/clock.js';
import { memberForViewer } from '../application/member-view.js';
import { repositories, unitOfWork, type Repositories } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import { reconcileMemberLifecycle } from '../membership.js';
import { razorpay, RazorpayAuthError, RazorpayUnavailableError } from '../application/payments/razorpay.js';
import { seal, secretsKey } from '../application/payments/secrets.js';
import {
  applyAutopayStatus, applySubscriptionCharge, autopayCharging, autopayOpen, autopayStopped, AUTOPAY_CYCLES, cancelAtRazorpay,
  firstChargeDay, SETUP_WINDOW_SECONDS
} from '../application/payments/autopay.js';
import { applyPayment, findByOrder, gatewayKeys, gatewayStatus, markFailed, modeOf } from '../application/payments/service.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody, readQuery } from '../http/request.js';
import {
  autopayConfirmationSchema, autopayStopQuery, paymentCheckoutSchema, paymentConfirmationSchema, paymentConnectSchema, paymentListQuery,
  paymentRefundSchema
} from '../http/schemas.js';
import { applyRefundEvent, newRefundId, recordRefund, refundable } from '../application/payments/refunds.js';
import { log } from '../logger.js';
import type { AutopayCheckout, Member, MemberPayment, MemberPaymentRefund, MembershipAutopayStatus, PaymentCheckout, PaymentOptions } from '../types.js';

const router = Router();
router.use(requireAuth);

const NOT_AVAILABLE = 'Online payments are not set up on this server. Ask the Gym Studio team to set PAYMENT_SECRETS_KEY';
const NOT_CONNECTED = 'The studio does not take online payments yet';
const UNREACHABLE = 'Razorpay could not be reached. Try again in a moment';
const NOT_VERIFIED = 'The payment could not be verified with Razorpay';

async function slugOf(req: Request): Promise<string> {
  return (await repositories().tenants.findById(req.tenantId!))!.slug;
}

/** How many members have an automatic renewal that Razorpay could still charge. */
async function openAutopays(ctx: TenantContext, repos: Repositories): Promise<number> {
  return (await repos.members.list(ctx)).filter((member) => autopayOpen(member.membership.autopay)).length;
}

const members = (count: number): string => count === 1 ? '1 member has' : `${count} members have`;

// GET /api/payments/settings - Whether the studio's Razorpay account is connected; never its secrets.
router.get('/settings', requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const stored = await repositories().settings.getPaymentGateway(tenantContext(req));
    res.json({ success: true, data: gatewayStatus(stored, await slugOf(req)) });
  } catch (error) {
    respondToError(req, res, error, 'The payment settings could not be loaded');
  }
});

// PUT /api/payments/settings - Connects the studio's Razorpay account, after Razorpay accepts its keys.
router.put('/settings', requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const { keyId, keySecret, webhookSecret } = readBody(req, paymentConnectSchema);
    const key = secretsKey();
    if (!key) throw new HttpError(503, NOT_AVAILABLE);
    try {
      await razorpay.verifyKeys({ keyId, keySecret });
    } catch (error) {
      if (error instanceof RazorpayAuthError) throw new HttpError(400, 'Razorpay did not accept that key id and key secret');
      log.warn('Razorpay keys could not be checked', { reason: (error as Error).message });
      throw new HttpError(502, UNREACHABLE);
    }
    const ctx = tenantContext(req);
    const current = await repositories().settings.getPaymentGateway(ctx);
    const open = current && current.keyId !== keyId ? await openAutopays(ctx, repositories()) : 0;
    if (open > 0) {
      throw new HttpError(409, `${members(open)} automatic renewal on the connected Razorpay account. Turn it off for them before connecting another account`);
    }
    const stored = { provider: 'razorpay' as const, keyId, keySecret: seal(keySecret, key), webhookSecret: seal(webhookSecret, key), connectedAt: new Date().toISOString() };
    await repositories().settings.savePaymentGateway(ctx, stored);
    res.json({ success: true, data: gatewayStatus(stored, await slugOf(req)) });
  } catch (error) {
    respondToError(req, res, error, 'The Razorpay account could not be connected');
  }
});

// DELETE /api/payments/settings - Stops online payments; payments already made stay recorded.
router.delete('/settings', requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const open = await openAutopays(ctx, repositories());
    if (open > 0) {
      throw new HttpError(409, `${members(open)} automatic renewal on. Turn it off for them first, or Razorpay keeps charging them with no one here to renew their memberships`);
    }
    await repositories().settings.deletePaymentGateway(ctx);
    res.json({ success: true, data: gatewayStatus(null, await slugOf(req)) });
  } catch (error) {
    respondToError(req, res, error, 'The Razorpay account could not be disconnected');
  }
});

// GET /api/payments/options - Whether members can pay online, for every signed-in role.
router.get('/options', async (req: Request, res: Response) => {
  try {
    const keys = await gatewayKeys(tenantContext(req), repositories());
    const options: PaymentOptions = { online: keys !== null, mode: keys ? modeOf(keys.keyId) : null };
    res.json({ success: true, data: options });
  } catch (error) {
    respondToError(req, res, error, 'The payment options could not be loaded');
  }
});

// GET /api/payments - A member's own payments; staff name the member with ?memberId=. Newest first.
router.get('/', async (req: Request, res: Response) => {
  try {
    const { memberId: asked } = readQuery(req, paymentListQuery);
    const user = req.authUser!;
    const memberId = user.role === 'member' ? user.memberId : asked;
    if (!memberId) throw new HttpError(400, 'Choose a member by id');
    const payments = (await repositories().memberPayments.list(tenantContext(req)))
      .filter((payment) => payment.memberId === memberId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      // Members see their refunds, not which staff account asked for them.
      .map((payment) => user.role === 'member' && payment.refunds
        ? { ...payment, refunds: payment.refunds.map(({ requestedBy: _requestedBy, ...refund }) => refund) }
        : payment);
    res.json({ success: true, data: payments });
  } catch (error) {
    respondToError(req, res, error, 'The payments could not be loaded');
  }
});

// POST /api/payments/checkout - Starts a member's payment: a Razorpay order for the plan's price.
router.post('/checkout', requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { purpose, months: asked } = readBody(req, paymentCheckoutSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(409, NOT_CONNECTED);
    const found = (await repos.members.findById(ctx, req.authUser!.memberId!))!;
    const today = await studioToday(ctx, repos);
    const member = reconcileMemberLifecycle(found, today);
    const isPending = member.membership.status === 'pending';
    if (purpose === 'activation' && !isPending) throw new HttpError(409, 'Your membership is already active; renew it instead');
    if (purpose === 'renewal' && isPending) throw new HttpError(409, 'Pay for your first month before renewing');
    if (purpose === 'activation' && member.duplicateReview?.status === 'review_required') {
      throw new HttpError(409, 'The studio needs to review your enrollment before you can pay. Please contact the front desk');
    }
    if (purpose === 'renewal' && member.membership.status === 'suspended') {
      throw new HttpError(409, 'Your membership is suspended. Please contact the front desk');
    }
    const months = purpose === 'activation' ? 1 : asked ?? 1;
    const amount = member.membership.pricePerMonth * months;
    if (!Number.isInteger(amount) || amount < 1) throw new HttpError(409, 'Your plan has no price to pay. Please contact the front desk');
    const paymentId = `PAY-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const description = purpose === 'activation'
      ? `${member.membership.tier} membership, first month`
      : `${member.membership.tier} membership, ${months} month${months === 1 ? '' : 's'}`;
    let order;
    try {
      order = await razorpay.createOrder(keys, { amount: amount * 100, receipt: paymentId, notes: { memberId: member.id, purpose } });
    } catch (error) {
      log.warn('A Razorpay order could not be created', { reason: (error as Error).message });
      throw new HttpError(502, UNREACHABLE);
    }
    const payment: MemberPayment = {
      id: paymentId, memberId: member.id, purpose, months, amount, currency: 'INR', provider: 'razorpay', status: 'created',
      providerOrderId: order.id, providerPaymentId: null, createdAt: new Date().toISOString(), paidAt: null
    };
    await repos.memberPayments.insert(ctx, payment);
    const tenant = (await repos.tenants.findById(ctx.tenantId))!;
    const checkout: PaymentCheckout = {
      paymentId, provider: 'razorpay', keyId: keys.keyId, orderId: order.id, amount: amount * 100, currency: 'INR',
      studioName: tenant.name, description, prefill: { name: member.name, email: member.email, contact: member.phone }
    };
    res.status(201).json({ success: true, data: checkout });
  } catch (error) {
    respondToError(req, res, error, 'The payment could not be started');
  }
});

// POST /api/payments/confirm - What Razorpay Checkout handed the browser. The signature is checked, and the payment
// is read back from Razorpay before the membership changes; the browser's word alone never marks anything paid.
router.post('/confirm', requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = readBody(req, paymentConfirmationSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const payment = await findByOrder(ctx, repos, razorpayOrderId);
    if (!payment || payment.memberId !== req.authUser!.memberId) throw new HttpError(404, 'Payment not found');
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(409, NOT_CONNECTED);
    if (payment.status !== 'paid') {
      if (!razorpay.checkoutSignatureValid(keys.keySecret, razorpayOrderId, razorpayPaymentId, razorpaySignature)) {
        throw new HttpError(400, NOT_VERIFIED);
      }
      let reported;
      try {
        reported = await razorpay.fetchPayment(keys, razorpayPaymentId);
      } catch (error) {
        log.warn('A Razorpay payment could not be read back', { reason: (error as Error).message });
        throw new HttpError(502, UNREACHABLE);
      }
      if (reported.order_id !== razorpayOrderId || reported.amount !== payment.amount * 100) throw new HttpError(400, NOT_VERIFIED);
      if (reported.status !== 'captured') {
        throw new HttpError(409, 'Razorpay has not confirmed this payment yet. Your membership updates as soon as it does');
      }
    }
    const applied = await applyPayment(ctx, payment.id, payment.providerPaymentId ?? razorpayPaymentId);
    res.json({ success: true, data: { payment: applied.payment, member: applied.member } });
  } catch (error) {
    respondToError(req, res, error, 'The payment could not be confirmed');
  }
});


const AUTOPAY_NOT_FOUND = 'Automatic renewal setup not found';

/** The member after `change`, in one unit of work. */
async function changeMember(ctx: TenantContext, memberId: string, change: (member: Member) => Member): Promise<Member> {
  return unitOfWork().run(ctx, async (repos) => {
    const found = (await repos.members.findById(ctx, memberId))!;
    const updated = change(found);
    if (updated !== found) await repos.members.save(ctx, updated);
    return updated;
  });
}

// POST /api/payments/autopay - Starts setting up automatic monthly renewal: a Razorpay plan at the member's monthly
// price and a subscription to it. The first charge comes a couple of days before the term ends, or at setup when the
// term ends sooner.
router.post('/autopay', requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(409, NOT_CONNECTED);
    const today = await studioToday(ctx, repos);
    const member = reconcileMemberLifecycle((await repos.members.findById(ctx, req.authUser!.memberId!))!, today);
    const { status, pricePerMonth, endDate, tier, cancellation, autopay } = member.membership;
    if (status === 'pending') throw new HttpError(409, 'Pay for your first month before turning on automatic renewal');
    if (status === 'suspended') throw new HttpError(409, 'Your membership is suspended. Please contact the front desk');
    if (cancellation?.status === 'requested') {
      throw new HttpError(409, 'Your membership is set to end with its term. Renew it online once to keep it, then turn on automatic renewal');
    }
    if (autopayCharging(autopay)) throw new HttpError(409, 'Automatic renewal is already on');
    if (!Number.isInteger(pricePerMonth) || pricePerMonth < 1) throw new HttpError(409, 'Your plan has no price to pay. Please contact the front desk');
    // One that stopped after failed charges could be restarted at Razorpay; this new one replaces it.
    if (autopay?.status === 'halted') await cancelAtRazorpay(keys, autopay.subscriptionId);
    const firstChargeOn = firstChargeDay(endDate, today);
    const startAt = firstChargeOn ? Math.floor(zonedHour(firstChargeOn, 9, await studioTimeZone(ctx, repos)).getTime() / 1000) : null;
    const tenant = (await repos.tenants.findById(ctx.tenantId))!;
    const description = `${tier} membership, renews monthly`;
    let subscription;
    try {
      const plan = await razorpay.createPlan(keys, { name: `${tenant.name}: ${description}`, amount: pricePerMonth * 100, notes: { memberId: member.id } });
      subscription = await razorpay.createSubscription(keys, {
        planId: plan.id, totalCount: AUTOPAY_CYCLES, startAt,
        expireBy: Math.floor(Date.now() / 1000) + SETUP_WINDOW_SECONDS, notes: { memberId: member.id, purpose: 'autopay' }
      });
    } catch (error) {
      log.warn('A Razorpay subscription could not be created', { reason: (error as Error).message });
      throw new HttpError(502, UNREACHABLE);
    }
    await changeMember(ctx, member.id, (current) => ({
      ...current,
      membership: {
        ...current.membership,
        autopay: {
          provider: 'razorpay', subscriptionId: subscription.id, status: 'created', amount: pricePerMonth,
          requestedAt: new Date().toISOString(), firstChargeOn
        }
      }
    }));
    const checkout: AutopayCheckout = {
      provider: 'razorpay', keyId: keys.keyId, subscriptionId: subscription.id, amount: pricePerMonth * 100, currency: 'INR',
      studioName: tenant.name, description, firstChargeOn, prefill: { name: member.name, email: member.email, contact: member.phone }
    };
    res.status(201).json({ success: true, data: checkout });
  } catch (error) {
    respondToError(req, res, error, 'Automatic renewal could not be set up');
  }
});

// POST /api/payments/autopay/confirm - What Checkout handed the browser after the setup. The signature is checked
// against the subscription this server created, and Razorpay is asked for its state before anything changes. A first
// charge taken at setup renews the membership once Razorpay reports it captured.
router.post('/autopay/confirm', requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const { razorpayPaymentId, razorpaySubscriptionId, razorpaySignature } = readBody(req, autopayConfirmationSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const memberId = req.authUser!.memberId!;
    const autopay = (await repos.members.findById(ctx, memberId))!.membership.autopay;
    if (!autopay || autopay.subscriptionId !== razorpaySubscriptionId) throw new HttpError(404, AUTOPAY_NOT_FOUND);
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(409, NOT_CONNECTED);
    if (!razorpay.subscriptionSignatureValid(keys.keySecret, razorpayPaymentId, autopay.subscriptionId, razorpaySignature)) {
      throw new HttpError(400, NOT_VERIFIED);
    }
    let subscription;
    let payment = null;
    try {
      subscription = await razorpay.fetchSubscription(keys, autopay.subscriptionId);
      if (autopay.firstChargeOn === null) payment = await razorpay.fetchPayment(keys, razorpayPaymentId);
    } catch (error) {
      log.warn('A Razorpay subscription could not be read back', { reason: (error as Error).message });
      throw new HttpError(502, UNREACHABLE);
    }
    if (subscription.status !== 'authenticated' && subscription.status !== 'active') {
      throw new HttpError(409, 'Razorpay has not confirmed the setup yet. Automatic renewal turns on as soon as it does');
    }
    if (payment?.status === 'captured' && payment.amount === autopay.amount * 100) {
      await applySubscriptionCharge(ctx, {
        subscriptionId: autopay.subscriptionId, memberId, providerPaymentId: payment.id, providerOrderId: payment.order_id, amount: payment.amount
      });
    }
    const member = (await applyAutopayStatus(ctx, memberId, autopay.subscriptionId, subscription.status as MembershipAutopayStatus))!;
    res.json({ success: true, data: memberForViewer('member', member) });
  } catch (error) {
    respondToError(req, res, error, 'Automatic renewal could not be confirmed');
  }
});

// DELETE /api/payments/autopay - Turns off automatic renewal at Razorpay, so no charge follows. Members turn off their
// own; staff name the member with ?memberId=. The term already paid for runs to its end.
router.delete('/autopay', requireRoles('member', 'admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const { memberId: asked } = readQuery(req, autopayStopQuery);
    const user = req.authUser!;
    const memberId = user.role === 'member' ? user.memberId : asked;
    if (!memberId) throw new HttpError(400, 'Choose a member by id');
    const ctx = tenantContext(req);
    const repos = repositories();
    const found = await repos.members.findById(ctx, memberId);
    if (!found) throw new HttpError(404, `Member ${memberId} not found`);
    const autopay = found.membership.autopay;
    if (!autopay || !autopayOpen(autopay)) throw new HttpError(409, 'Automatic renewal is not on');
    await cancelAtRazorpay(await gatewayKeys(ctx, repos), autopay.subscriptionId);
    const who = user.role === 'member' ? 'the member' : 'staff';
    const member = await changeMember(ctx, memberId, (current) => autopayStopped(current, `Automatic renewal turned off by ${who}. The term runs to ${current.membership.endDate}.`));
    res.json({ success: true, data: memberForViewer(user.role, member) });
  } catch (error) {
    respondToError(req, res, error, 'Automatic renewal could not be turned off');
  }
});

// POST /api/payments/:id/refund - Gives back all or part of an online payment through Razorpay (admins). A full
// refund can also take back the months the payment paid for. The money reaches the member in Razorpay's own time.
router.post('/:id/refund', requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const { amount: asked, reason, takeBackMonths } = readBody(req, paymentRefundSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const payment = await repos.memberPayments.findById(ctx, id);
    if (!payment) throw new HttpError(404, 'Payment not found');
    if (payment.status !== 'paid' || !payment.providerPaymentId) throw new HttpError(409, 'Only a paid payment can be refunded');
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(409, NOT_CONNECTED);
    const left = refundable(payment);
    if (left < 1) throw new HttpError(409, 'This payment has already been refunded in full');
    const amount = asked ?? left;
    if (amount > left) throw new HttpError(400, `You can refund up to ₹${left.toLocaleString('en-IN')} of this payment`);
    if (takeBackMonths && amount !== payment.amount) throw new HttpError(400, 'Only a full refund can take back the months it paid for');
    const refundId = newRefundId();
    let refunded;
    try {
      refunded = await razorpay.refundPayment(keys, payment.providerPaymentId, {
        amount: amount * 100, receipt: refundId, notes: { paymentId: payment.id, memberId: payment.memberId }
      });
    } catch (error) {
      log.warn('A Razorpay refund was not made', { reason: (error as Error).message });
      if (error instanceof RazorpayUnavailableError && error.status === 400) {
        throw new HttpError(409, 'Razorpay refused the refund. Check the payment and your account balance in the Razorpay dashboard');
      }
      throw new HttpError(502, UNREACHABLE);
    }
    const refund: MemberPaymentRefund = {
      id: refundId, providerRefundId: refunded.id, amount, status: refunded.status === 'processed' ? 'processed' : 'pending', reason,
      requestedBy: req.authUser!.id, createdAt: new Date().toISOString(), ...(takeBackMonths ? { monthsTakenBack: payment.months } : {})
    };
    const saved = await recordRefund(ctx, payment.id, refund);
    res.status(201).json({ success: true, data: saved });
  } catch (error) {
    respondToError(req, res, error, 'The refund could not be made');
  }
});

interface WebhookEntity { id?: unknown; order_id?: unknown; amount?: unknown; status?: unknown }

interface RefundEntity { id?: unknown; payment_id?: unknown; amount?: unknown; status?: unknown; receipt?: unknown }

const REFUND_STATES: Record<string, MemberPaymentRefund['status']> = { 'refund.created': 'pending', 'refund.processed': 'processed', 'refund.failed': 'failed' };

interface SubscriptionEntity { id?: unknown; notes?: { memberId?: unknown } }

/** Razorpay's subscription events, and the state each leaves the subscription in. */
const SUBSCRIPTION_EVENTS: Record<string, MembershipAutopayStatus> = {
  'subscription.authenticated': 'authenticated',
  'subscription.activated': 'active',
  'subscription.charged': 'active',
  'subscription.pending': 'pending',
  'subscription.halted': 'halted',
  'subscription.cancelled': 'cancelled',
  'subscription.completed': 'completed'
};

/** A subscription event for a member's automatic renewal. The member is the one this server named when creating it. */
async function subscriptionEvent(ctx: TenantContext, event: string, body: { payload?: { subscription?: { entity?: SubscriptionEntity }; payment?: { entity?: WebhookEntity } } }): Promise<void> {
  const status = SUBSCRIPTION_EVENTS[event];
  const subscription: SubscriptionEntity = body.payload?.subscription?.entity ?? {};
  const memberId = subscription.notes?.memberId;
  if (!status || typeof subscription.id !== 'string' || typeof memberId !== 'string') return;
  if (event === 'subscription.charged') {
    const payment: WebhookEntity = body.payload?.payment?.entity ?? {};
    if (typeof payment.id === 'string' && payment.status === 'captured' && typeof payment.amount === 'number' && payment.amount > 0) {
      await applySubscriptionCharge(ctx, {
        subscriptionId: subscription.id, memberId, providerPaymentId: payment.id,
        providerOrderId: typeof payment.order_id === 'string' ? payment.order_id : null, amount: payment.amount
      });
    }
  }
  await applyAutopayStatus(ctx, memberId, subscription.id, status);
}

/**
 * POST /api/public/t/{slug}/payments/razorpay/webhook - Razorpay's events for the studio's account, signed with the
 * webhook secret. order.paid and payment.captured apply the payment; payment.failed marks it failed. The subscription
 * events follow a member's automatic renewal, and subscription.charged renews the membership by a month. The refund
 * events keep each refund's state. Every other event
 * and every order that is not ours answers 200, so Razorpay does not send it again.
 */
export async function razorpayWebhook(req: Request, res: Response): Promise<void> {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const keys = await gatewayKeys(ctx, repos);
    if (!keys) throw new HttpError(404, NOT_CONNECTED);
    const signature = req.get('X-Razorpay-Signature');
    if (!signature || !req.rawBody || !razorpay.webhookSignatureValid(keys.webhookSecret, req.rawBody, signature)) {
      throw new HttpError(400, 'The webhook signature is not valid');
    }
    const event = String(req.body?.event ?? '');
    if (event.startsWith('subscription.')) {
      await subscriptionEvent(ctx, event, req.body);
      res.json({ success: true });
      return;
    }
    const refund: RefundEntity = req.body?.payload?.refund?.entity ?? {};
    if (REFUND_STATES[event] && typeof refund.id === 'string' && typeof refund.payment_id === 'string' && typeof refund.amount === 'number') {
      await applyRefundEvent(ctx, {
        providerRefundId: refund.id, providerPaymentId: refund.payment_id, amount: refund.amount, status: REFUND_STATES[event],
        receipt: typeof refund.receipt === 'string' ? refund.receipt : null
      });
      res.json({ success: true });
      return;
    }
    const entity: WebhookEntity = req.body?.payload?.payment?.entity ?? {};
    const orderId = typeof entity.order_id === 'string' ? entity.order_id : null;
    const payment = orderId ? await findByOrder(ctx, repos, orderId) : null;
    if (payment && typeof entity.id === 'string') {
      if (event === 'order.paid' || event === 'payment.captured') {
        if (entity.amount === payment.amount * 100) {
          await applyPayment(ctx, payment.id, entity.id);
        } else {
          log.warn('A Razorpay payment did not match its order\'s amount', { payment_id: payment.id });
        }
      } else if (event === 'payment.failed') {
        await markFailed(ctx, payment.id);
      }
    }
    res.json({ success: true });
  } catch (error) {
    respondToError(req, res, error, 'The webhook could not be processed');
  }
}

export default router;
