// Online payments through each studio's own Razorpay account (Phase 7). A payment changes a membership only once
// Razorpay has confirmed it: by a Checkout signature checked against the payment as Razorpay reports it, or by a
// signed webhook. Applying a payment is idempotent, so the browser's confirmation and the webhook can both arrive.
import { settleReferral } from '../loyalty.js';
import { studioToday } from '../clock.js';
import { activatedMembership, recordEnrollmentPayment, renewedMembership } from '../membership-payment.js';
import { unitOfWork, type Repositories, type StoredPaymentGateway } from '../persistence.js';
import type { TenantContext } from '../tenancy.js';
import { reconcileMemberLifecycle } from '../../membership.js';
import { log } from '../../logger.js';
import type { Member, MemberPayment, PaymentGatewayStatus } from '../../types.js';
import { open, secretsKey } from './secrets.js';
import type { RazorpayKeys } from './razorpay.js';

export interface GatewayKeys extends RazorpayKeys {
  webhookSecret: string;
}

export const modeOf = (keyId: string): 'test' | 'live' => keyId.startsWith('rzp_live_') ? 'live' : 'test';

/** Where the studio's Razorpay dashboard sends its webhooks, after the API's own address. */
export const webhookPath = (slug: string): string => `/api/public/t/${slug}/payments/razorpay/webhook`;

export function gatewayStatus(stored: StoredPaymentGateway | null, slug: string): PaymentGatewayStatus {
  return {
    provider: 'razorpay',
    connected: stored !== null,
    available: secretsKey() !== null,
    keyId: stored?.keyId ?? null,
    mode: stored ? modeOf(stored.keyId) : null,
    connectedAt: stored?.connectedAt ?? null,
    webhookPath: webhookPath(slug)
  };
}

/**
 * The studio's keys, or null when it has none or this server cannot open them: online payments are then off. A key
 * that no longer opens them (the server's key was changed) is logged, and the studio connects again.
 */
export async function gatewayKeys(ctx: TenantContext, repos: Repositories): Promise<GatewayKeys | null> {
  const [stored, key] = [await repos.settings.getPaymentGateway(ctx), secretsKey()];
  if (!stored || !key) return null;
  try {
    return { keyId: stored.keyId, keySecret: open(stored.keySecret, key), webhookSecret: open(stored.webhookSecret, key) };
  } catch {
    log.error('The studio\'s payment keys could not be opened with PAYMENT_SECRETS_KEY', new Error('Payment keys sealed with another key'));
    return null;
  }
}

/** The payment for a Razorpay order, if it is one of ours. */
export async function findByOrder(ctx: TenantContext, repos: Repositories, orderId: string): Promise<MemberPayment | null> {
  return (await repos.memberPayments.list(ctx)).find((payment) => payment.providerOrderId === orderId) ?? null;
}

export interface AppliedPayment {
  payment: MemberPayment;
  /** Null when the member was deleted after paying: the payment is still recorded. */
  member: Member | null;
}

/**
 * Marks the payment paid and gives the member what it paid for, in one unit of work. A payment already paid changes
 * nothing. An activation paid after the member was activated another way (staff recorded money collected at the desk)
 * renews the membership instead, so the member keeps the month they paid for.
 */
export async function applyPayment(ctx: TenantContext, paymentId: string, providerPaymentId: string): Promise<AppliedPayment> {
  return unitOfWork().run(ctx, async (repos) => {
    const current = (await repos.memberPayments.findById(ctx, paymentId))!;
    const found = await repos.members.findById(ctx, current.memberId);
    if (current.status === 'paid') return { payment: current, member: found };
    const paidAt = new Date().toISOString();
    const payment: MemberPayment = { ...current, status: 'paid', providerPaymentId, paidAt };
    await repos.memberPayments.save(ctx, payment);
    if (!found) {
      log.warn('An online payment arrived for a member who was deleted', { payment_id: payment.id });
      return { payment, member: null };
    }
    const today = await studioToday(ctx, repos);
    const member = reconcileMemberLifecycle(found, today);
    const proof = { how: 'online' as const, paymentId: providerPaymentId, amount: payment.amount };
    const record = { status: 'PAID_ONLINE', paymentId: payment.id, providerPaymentId, paidAt };
    let updated: Member;
    if (payment.purpose === 'activation' && member.membership.status === 'pending') {
      updated = activatedMembership(member, today, paidAt, proof);
      await settleReferral(ctx, repos, member.id);
      await recordEnrollmentPayment(ctx, repos, member.id, 'ACTIVE', record);
    } else {
      updated = renewedMembership(member, payment.months, today, paidAt, proof);
      await recordEnrollmentPayment(ctx, repos, member.id, 'RENEWED', { ...record, renewalMonths: payment.months });
    }
    await repos.members.save(ctx, updated);
    return { payment, member: updated };
  });
}

/** Marks an unpaid payment failed. A paid one stays paid: a failed retry never undoes a payment. */
export async function markFailed(ctx: TenantContext, paymentId: string): Promise<void> {
  await unitOfWork().run(ctx, async (repos) => {
    const current = (await repos.memberPayments.findById(ctx, paymentId))!;
    if (current.status === 'created') await repos.memberPayments.save(ctx, { ...current, status: 'failed' });
  });
}
