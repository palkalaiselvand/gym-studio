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

/** Razorpay could not be reached, timed out, or answered with an error. The message is fit to log, not to show. */
export class RazorpayUnavailableError extends Error {}

async function call<T>(keys: RazorpayKeys, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${RAZORPAY_API}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    throw new RazorpayUnavailableError(`Razorpay could not be reached: ${(error as Error).name}`);
  }
  if (response.status === 401) throw new RazorpayAuthError('Razorpay refused the keys');
  if (!response.ok) throw new RazorpayUnavailableError(`Razorpay answered ${response.status} to ${method} ${path.split('?')[0]}`);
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

  /** Checkout's signature: HMAC-SHA256 of "order_id|payment_id" with the key secret. */
  checkoutSignatureValid: (keySecret: string, orderId: string, paymentId: string, signature: string): boolean =>
    sameHex(hmac(keySecret, `${orderId}|${paymentId}`), signature),

  /** A webhook's X-Razorpay-Signature: HMAC-SHA256 of the raw body with the webhook secret. */
  webhookSignatureValid: (webhookSecret: string, rawBody: Buffer, signature: string): boolean =>
    sameHex(hmac(webhookSecret, rawBody), signature)
};
