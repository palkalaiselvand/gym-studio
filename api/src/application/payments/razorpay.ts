// The Razorpay adapter (Phase 7): orders, payments, and signature checks against the studio's own account. Calls go
// out with the studio's key id and secret; card and bank details never reach this server (Razorpay Checkout takes
// them in the member's browser).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const RAZORPAY_API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 10_000;

export interface RazorpayKeys {
  keyId: string;
  keySecret: string;
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string | null;
  status: string;
}

export interface RazorpayPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  /** created, authorized, captured, refunded, or failed. */
  status: string;
}

/** Razorpay refused the keys (401). */
export class RazorpayAuthError extends Error {}

/**
 * Razorpay could not be reached, timed out, or answered with an error. The message is fit to log, not to show. `status`
 * is Razorpay's HTTP status when it answered; 400 means it refused the request itself.
 */
export class RazorpayUnavailableError extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
  }
}

export interface RazorpayPlan {
  id: string;
}

/** created, authenticated, active, pending, halted, cancelled, completed, or expired. */
export interface RazorpaySubscription {
  id: string;
  plan_id: string;
  status: string;
  paid_count: number;
}

export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  /** pending, processed, or failed. */
  status: string;
}

async function call<T>(keys: RazorpayKeys, method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${RAZORPAY_API}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    throw new RazorpayUnavailableError(`Razorpay could not be reached: ${(error as Error).name}`);
  }
  if (response.status === 401) throw new RazorpayAuthError('Razorpay refused the keys');
  if (!response.ok) {
    throw new RazorpayUnavailableError(`Razorpay answered ${response.status} to ${method} ${path.split('?')[0]}`, response.status);
  }
  return await response.json() as T;
}

const sameHex = (expected: string, given: string): boolean => {
  const [a, b] = [Buffer.from(expected, 'utf8'), Buffer.from(given, 'utf8')];
  return a.length === b.length && timingSafeEqual(a, b);
};

const hmac = (secret: string, text: string | Buffer): string => createHmac('sha256', secret).update(text).digest('hex');

/** The adapter. Tests replace its methods with vi.spyOn; nothing else calls Razorpay. */
export const razorpay = {
  /** Resolves when Razorpay accepts the keys; throws RazorpayAuthError when it does not. */
  async verifyKeys(keys: RazorpayKeys): Promise<void> {
    await call(keys, 'GET', '/orders?count=1');
  },

  /** An order for `amount` paise; `receipt` is our payment record's id, which Razorpay sends back with the order. */
  createOrder: (keys: RazorpayKeys, order: { amount: number; receipt: string; notes: Record<string, string> }): Promise<RazorpayOrder> =>
    call<RazorpayOrder>(keys, 'POST', '/orders', { ...order, currency: 'INR' }),

  fetchPayment: (keys: RazorpayKeys, paymentId: string): Promise<RazorpayPayment> =>
    call<RazorpayPayment>(keys, 'GET', `/payments/${encodeURIComponent(paymentId)}`),

  /** A monthly plan of `amount` paise, for one subscription. */
  createPlan: (keys: RazorpayKeys, plan: { name: string; amount: number; notes: Record<string, string> }): Promise<RazorpayPlan> =>
    call<RazorpayPlan>(keys, 'POST', '/plans', {
      period: 'monthly', interval: 1, item: { name: plan.name, amount: plan.amount, currency: 'INR' }, notes: plan.notes
    }),

  /**
   * A subscription to the plan. Razorpay sends the member the notices that RBI requires before each charge
   * (customer_notify). With `startAt` (Unix seconds) the first charge waits until then; without it, Checkout takes it.
   * `expireBy` is when an unfinished setup lapses.
   */
  createSubscription: (keys: RazorpayKeys, subscription: {
    planId: string; totalCount: number; startAt: number | null; expireBy: number; notes: Record<string, string>
  }): Promise<RazorpaySubscription> => call<RazorpaySubscription>(keys, 'POST', '/subscriptions', {
    plan_id: subscription.planId,
    total_count: subscription.totalCount,
    customer_notify: true,
    expire_by: subscription.expireBy,
    notes: subscription.notes,
    ...(subscription.startAt === null ? {} : { start_at: subscription.startAt })
  }),

  fetchSubscription: (keys: RazorpayKeys, subscriptionId: string): Promise<RazorpaySubscription> =>
    call<RazorpaySubscription>(keys, 'GET', `/subscriptions/${encodeURIComponent(subscriptionId)}`),

  /** Cancels at once: no charge after this. Razorpay answers 400 for one that has already ended. */
  cancelSubscription: (keys: RazorpayKeys, subscriptionId: string): Promise<RazorpaySubscription> =>
    call<RazorpaySubscription>(keys, 'POST', `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { cancel_at_cycle_end: false }),

  /**
   * A normal refund of `amount` paise. `receipt` is our refund record's id: Razorpay refuses a second refund with the
   * same receipt on a payment, and the same id as the idempotency key makes a retried request safe.
   */
  refundPayment: (keys: RazorpayKeys, paymentId: string, refund: { amount: number; receipt: string; notes: Record<string, string> }): Promise<RazorpayRefund> =>
    call<RazorpayRefund>(keys, 'POST', `/payments/${encodeURIComponent(paymentId)}/refund`, { ...refund, speed: 'normal' }, { 'X-Refund-Idempotency': refund.receipt }),

  /** Checkout's signature after a subscription's setup: HMAC-SHA256 of "payment_id|subscription_id" with the key secret. */
  subscriptionSignatureValid: (keySecret: string, paymentId: string, subscriptionId: string, signature: string): boolean =>
    sameHex(hmac(keySecret, `${paymentId}|${subscriptionId}`), signature),

  /** Checkout's signature: HMAC-SHA256 of "order_id|payment_id" with the key secret. */
  checkoutSignatureValid: (keySecret: string, orderId: string, paymentId: string, signature: string): boolean =>
    sameHex(hmac(keySecret, `${orderId}|${paymentId}`), signature),

  /** A webhook's X-Razorpay-Signature: HMAC-SHA256 of the raw body with the webhook secret. */
  webhookSignatureValid: (webhookSecret: string, rawBody: Buffer, signature: string): boolean =>
    sameHex(hmac(webhookSecret, rawBody), signature)
};
