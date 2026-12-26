// Razorpay Checkout runs in the member's browser and takes the card, UPI, or bank details itself, so they never reach
// Gym Studio. Its script loads from Razorpay only when a member starts a payment.
import type { PaymentCheckout, PaymentConfirmation } from '../types';

export const CHECKOUT_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayResponse {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  prefill: { name: string; email: string; contact: string };
  handler: (response: RazorpayResponse) => void;
  modal: { ondismiss: () => void };
}

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', listener: (response: { error?: { description?: string } }) => void): void;
}

export type RazorpayConstructor = new (options: RazorpayOptions) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let loading: Promise<RazorpayConstructor> | null = null;

/** Loads Checkout's script once. A failed load can be tried again. */
export function loadCheckout(): Promise<RazorpayConstructor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise<RazorpayConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SCRIPT;
    script.async = true;
    script.onload = () => window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Razorpay Checkout did not load.'));
    script.onerror = () => {
      script.remove();
      reject(new Error('Razorpay Checkout could not be loaded. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  }).finally(() => { loading = null; });
  return loading;
}

/** What became of a Checkout: paid (with what to confirm), closed by the member, or failed with Razorpay's reason. */
export type CheckoutOutcome =
  | { kind: 'paid'; confirmation: PaymentConfirmation }
  | { kind: 'closed' }
  | { kind: 'failed'; reason: string };

/**
 * Opens Checkout for the order and settles when the member pays or closes it. A failed attempt keeps Checkout open, so
 * the member can try another way; closing it after one reports the last failure.
 */
export async function payWithCheckout(checkout: PaymentCheckout): Promise<CheckoutOutcome> {
  const Razorpay = await loadCheckout();
  return new Promise<CheckoutOutcome>((resolve) => {
    let failure: string | null = null;
    const instance = new Razorpay({
      key: checkout.keyId,
      amount: checkout.amount,
      currency: checkout.currency,
      order_id: checkout.orderId,
      name: checkout.studioName,
      description: checkout.description,
      prefill: checkout.prefill,
      handler: (response) => resolve({
        kind: 'paid',
        confirmation: {
          razorpayOrderId: response.razorpay_order_id,
          razorpayPaymentId: response.razorpay_payment_id,
          razorpaySignature: response.razorpay_signature
        }
      }),
      modal: { ondismiss: () => resolve(failure === null ? { kind: 'closed' } : { kind: 'failed', reason: failure }) }
    });
    instance.on('payment.failed', (response) => { failure = response.error?.description || 'The payment did not go through.'; });
    instance.open();
  });
}
