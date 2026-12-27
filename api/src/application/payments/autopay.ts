// Automatic monthly renewal through the studio's Razorpay account (Phase 7): a Razorpay subscription that the member
// sets up once with UPI AutoPay or a card. Each charge Razorpay confirms renews the membership by a month. Razorpay
// sends the member the notice that RBI requires before each charge.
import { randomUUID } from 'node:crypto';
import { studioToday } from '../clock.js';
import { logged, recordEnrollmentPayment, renewedMembership } from '../membership-payment.js';
import { unitOfWork, type Repositories } from '../persistence.js';
import type { TenantContext } from '../tenancy.js';
import { addCalendarDays, reconcileMemberLifecycle } from '../../membership.js';
import { HttpError } from '../../http/errors.js';
import { log } from '../../logger.js';
import type { Member, MemberPayment, MembershipAutopay, MembershipAutopayStatus } from '../../types.js';
import { razorpay, RazorpayUnavailableError } from './razorpay.js';
import type { GatewayKeys } from './service.js';

/** How many monthly charges a subscription allows: five years, after which the member sets it up again. */
export const AUTOPAY_CYCLES = 60;
/** The first charge comes this many days before the term ends, so the notice and the debit land before it lapses. */
export const CHARGE_DAYS_BEFORE_END = 2;
/** How long an unfinished setup stays open at Razorpay. */
export const SETUP_WINDOW_SECONDS = 60 * 60;

const CHARGING: readonly MembershipAutopayStatus[] = ['authenticated', 'active', 'pending'];
const ENDED: readonly MembershipAutopayStatus[] = ['cancelled', 'completed'];

/** Taking the member's money each month, or about to: what `autoRenew` shows. */
export const autopayCharging = (autopay?: MembershipAutopay): boolean => !!autopay && CHARGING.includes(autopay.status);

/** Not ended at Razorpay: one that stopped after failed charges can still be restarted there by the member. */
export const autopayOpen = (autopay?: MembershipAutopay): boolean => !!autopay && !ENDED.includes(autopay.status);

/** The day of the first charge, or null to take it at setup because the term ends too soon (or has ended). */
export function firstChargeDay(endDate: string, today: string): string | null {
  const day = addCalendarDays(endDate, -CHARGE_DAYS_BEFORE_END);
  return day > today ? day : null;
}

/**
 * Cancels the subscription at Razorpay, so no charge follows. One Razorpay has already ended answers 400, which is
 * what was wanted. Without keys (the studio's keys no longer open on this server) nothing can be sent; that is logged.
 */
export async function cancelAtRazorpay(keys: GatewayKeys | null, subscriptionId: string): Promise<void> {
  if (!keys) {
    log.warn('An automatic renewal could not be cancelled at Razorpay: the studio\'s keys are not available', { subscription_id: subscriptionId });
    return;
  }
  try {
    await razorpay.cancelSubscription(keys, subscriptionId);
  } catch (error) {
    if (error instanceof RazorpayUnavailableError && error.status === 400) return;
    log.warn('An automatic renewal could not be cancelled at Razorpay', { reason: (error as Error).message });
    throw new HttpError(502, 'Razorpay could not be reached to turn off automatic renewal. Try again in a moment');
  }
}

/** The member with its automatic renewal ended, and why. */
export function autopayStopped(member: Member, why: string, at = new Date().toISOString()): Member {
  const autopay = member.membership.autopay;
  if (!autopay || !autopayOpen(autopay)) return member;
  return {
    ...member,
    membership: {
      ...member.membership,
      autoRenew: false,
      autopay: { ...autopay, status: 'cancelled', endedAt: at },
      activity: logged(member, why, at)
    }
  };
}

const STATUS_NOTE: Partial<Record<MembershipAutopayStatus, string>> = {
  authenticated: 'Automatic monthly renewal was set up through Razorpay.',
  pending: 'Razorpay could not take this month\'s automatic renewal payment and is trying again.',
  halted: 'Automatic renewal stopped after Razorpay could not take the payment. Renew online or set it up again.',
  cancelled: 'Automatic renewal was cancelled at Razorpay.',
  completed: 'Automatic renewal ended after its last charge. Set it up again to keep renewing.'
};

/**
 * The member with Razorpay's latest state for its subscription. Only the subscription the member set up last counts,
 * and one that has ended stays ended, since Razorpay's events can arrive late or out of order.
 */
export function withAutopayStatus(member: Member, subscriptionId: string, status: MembershipAutopayStatus, at = new Date().toISOString()): Member {
  const autopay = member.membership.autopay;
  if (!autopay || autopay.subscriptionId !== subscriptionId || ENDED.includes(autopay.status) || autopay.status === status) return member;
  if (status === 'authenticated' && autopay.status !== 'created') return member;
  const note = STATUS_NOTE[status] ?? (autopay.status === 'created' ? STATUS_NOTE.authenticated : undefined);
  const next: MembershipAutopay = { ...autopay, status, ...(ENDED.includes(status) ? { endedAt: at } : {}) };
  return {
    ...member,
    membership: {
      ...member.membership,
      autoRenew: autopayCharging(next),
      autopay: next,
      ...(note ? { activity: logged(member, note, at) } : {})
    }
  };
}

/** Saves Razorpay's latest state for the member's subscription. */
export async function applyAutopayStatus(ctx: TenantContext, memberId: string, subscriptionId: string, status: MembershipAutopayStatus): Promise<Member | null> {
  return unitOfWork().run(ctx, async (repos) => {
    const found = await repos.members.findById(ctx, memberId);
    if (!found) return null;
    const updated = withAutopayStatus(found, subscriptionId, status);
    if (updated !== found) await repos.members.save(ctx, updated);
    return updated;
  });
}

export interface SubscriptionCharge {
  subscriptionId: string;
  memberId: string;
  providerPaymentId: string;
  providerOrderId: string | null;
  /** In paise, as Razorpay reports it. */
  amount: number;
}

async function findByProviderPayment(ctx: TenantContext, repos: Repositories, providerPaymentId: string): Promise<MemberPayment | null> {
  return (await repos.memberPayments.list(ctx)).find((payment) => payment.providerPaymentId === providerPaymentId) ?? null;
}

/**
 * Records one monthly charge that Razorpay captured and renews the membership by a month, in one unit of work. A
 * charge already recorded changes nothing, since the webhook and the member's browser can both report the first one.
 * The money was taken, so the month is given even for a subscription the member has since replaced; a suspension
 * stays in place, with the term extended under it.
 */
export async function applySubscriptionCharge(ctx: TenantContext, charge: SubscriptionCharge): Promise<MemberPayment> {
  return unitOfWork().run(ctx, async (repos) => {
    const existing = await findByProviderPayment(ctx, repos, charge.providerPaymentId);
    if (existing) return existing;
    const paidAt = new Date().toISOString();
    const amount = charge.amount / 100;
    const payment: MemberPayment = {
      id: `PAY-${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      memberId: charge.memberId, purpose: 'renewal', months: 1, amount, currency: 'INR', provider: 'razorpay', status: 'paid',
      providerOrderId: charge.providerOrderId ?? charge.providerPaymentId, providerPaymentId: charge.providerPaymentId,
      providerSubscriptionId: charge.subscriptionId, createdAt: paidAt, paidAt
    };
    await repos.memberPayments.insert(ctx, payment);
    const found = await repos.members.findById(ctx, charge.memberId);
    if (!found) {
      log.warn('An automatic renewal payment arrived for a member who was deleted', { payment_id: payment.id });
      return payment;
    }
    const today = await studioToday(ctx, repos);
    const member = reconcileMemberLifecycle(found, today);
    const proof = { how: 'online' as const, paymentId: charge.providerPaymentId, amount };
    let updated = renewedMembership(member, 1, today, paidAt, proof);
    if (member.membership.status === 'suspended') updated = { ...updated, membership: { ...updated.membership, status: 'suspended' } };
    updated = withAutopayStatus(updated, charge.subscriptionId, 'active', paidAt);
    await recordEnrollmentPayment(ctx, repos, member.id, 'RENEWED', {
      status: 'PAID_ONLINE', paymentId: payment.id, providerPaymentId: charge.providerPaymentId, paidAt, renewalMonths: 1, automatic: true
    });
    await repos.members.save(ctx, updated);
    return payment;
  });
}
