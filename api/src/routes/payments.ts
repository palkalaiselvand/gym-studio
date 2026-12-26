// Online payments through each studio's own Razorpay account (Phase 7). Admins connect the account; members pay for
// their own membership. Money goes straight to the studio: Gym Studio never holds it, and card or bank details never
// reach this server.
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { studioToday } from '../application/clock.js';
import { repositories } from '../application/persistence.js';
import { reconcileMemberLifecycle } from '../membership.js';
import { razorpay, RazorpayAuthError } from '../application/payments/razorpay.js';
import { seal, secretsKey } from '../application/payments/secrets.js';
import { applyPayment, findByOrder, gatewayKeys, gatewayStatus, markFailed, modeOf } from '../application/payments/service.js';
import { HttpError, respondToError } from '../http/errors.js';
import { readBody, readQuery } from '../http/request.js';
import { paymentCheckoutSchema, paymentConfirmationSchema, paymentConnectSchema, paymentListQuery } from '../http/schemas.js';
import { log } from '../logger.js';
import type { MemberPayment, PaymentCheckout, PaymentOptions } from '../types.js';

const router = Router();
router.use(requireAuth);

const NOT_AVAILABLE = 'Online payments are not set up on this server. Ask the Gym Studio team to set PAYMENT_SECRETS_KEY';
const NOT_CONNECTED = 'The studio does not take online payments yet';
const UNREACHABLE = 'Razorpay could not be reached. Try again in a moment';
const NOT_VERIFIED = 'The payment could not be verified with Razorpay';

async function slugOf(req: Request): Promise<string> {
  return (await repositories().tenants.findById(req.tenantId!))!.slug;
}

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
    await repositories().settings.deletePaymentGateway(tenantContext(req));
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
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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

interface WebhookEntity { id?: unknown; order_id?: unknown; amount?: unknown; status?: unknown }

/**
 * POST /api/public/t/{slug}/payments/razorpay/webhook - Razorpay's events for the studio's account, signed with the
 * webhook secret. order.paid and payment.captured apply the payment; payment.failed marks it failed. Every other event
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
