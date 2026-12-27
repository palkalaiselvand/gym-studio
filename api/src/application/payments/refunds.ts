// Refunds of online payments through the studio's Razorpay account (Phase 7). An admin gives back all or part of a
// payment; a full refund can also take back the months it paid for. Razorpay's refund events keep each refund's state,
// and a refund made in the Razorpay dashboard is recorded when its event arrives.
import { randomUUID } from 'node:crypto';
import { studioToday } from '../clock.js';
import { logged } from '../membership-payment.js';
import { unitOfWork } from '../persistence.js';
import type { TenantContext } from '../tenancy.js';
import { addMembershipMonths, reconcileMemberLifecycle } from '../../membership.js';
import type { Member, MemberPayment, MemberPaymentRefund } from '../../types.js';

const rupees = (amount: number): string => `₹${amount.toLocaleString('en-IN')}`;

/** What can still be refunded, in rupees: the payment less every refund that has not failed. */
export const refundable = (payment: MemberPayment): number =>
  payment.amount - (payment.refunds ?? []).filter((refund) => refund.status !== 'failed').reduce((total, refund) => total + refund.amount, 0);

export const newRefundId = (): string => `REF-${randomUUID().replaceAll('-', '').slice(0, 16)}`;

/** The member's activity line for a refund, and the membership after taking back `months`, if any. */
export function refundedMember(member: Member, payment: MemberPayment, refund: MemberPaymentRefund, today: string): Member {
  const what = `${rupees(refund.amount)} of Razorpay payment ${payment.providerPaymentId} was refunded`;
  if (!refund.monthsTakenBack) {
    return { ...member, membership: { ...member.membership, activity: logged(member, `${what}. The term is unchanged.`, refund.createdAt) } };
  }
  const endDate = addMembershipMonths(member.membership.endDate, -refund.monthsTakenBack);
  const months = `${refund.monthsTakenBack} month${refund.monthsTakenBack === 1 ? '' : 's'}`;
  return reconcileMemberLifecycle({
    ...member,
    membership: { ...member.membership, endDate, activity: logged(member, `${what}, taking back the ${months} it paid for. The term now ends ${endDate}.`, refund.createdAt) }
  }, today);
}

/**
 * Saves a refund Razorpay accepted, and shortens the membership when it takes months back, in one unit of work. The
 * payment is read again, so a refund saved meanwhile is kept.
 */
export async function recordRefund(ctx: TenantContext, paymentId: string, refund: MemberPaymentRefund): Promise<{ payment: MemberPayment; member: Member | null }> {
  return unitOfWork().run(ctx, async (repos) => {
    const current = (await repos.memberPayments.findById(ctx, paymentId))!;
    const payment: MemberPayment = { ...current, refunds: [...(current.refunds ?? []), refund] };
    await repos.memberPayments.save(ctx, payment);
    const found = await repos.members.findById(ctx, payment.memberId);
    if (!found) return { payment, member: null };
    const member = refundedMember(found, payment, refund, await studioToday(ctx, repos));
    await repos.members.save(ctx, member);
    return { payment, member };
  });
}

export interface RefundEvent {
  providerRefundId: string;
  providerPaymentId: string;
  /** Paise. */
  amount: number;
  status: MemberPaymentRefund['status'];
  receipt: string | null;
}

/**
 * Razorpay's word on a refund. A refund we asked for is found by Razorpay's id or by our id (its receipt) and takes the
 * new state; one that is processed or failed stays so. A refund of one of our payments made in the Razorpay dashboard
 * is recorded, without changing the membership. A refund that failed after taking months back is noted on the
 * membership, so staff can give them back.
 */
export async function applyRefundEvent(ctx: TenantContext, event: RefundEvent): Promise<void> {
  await unitOfWork().run(ctx, async (repos) => {
    const current = (await repos.memberPayments.list(ctx)).find((payment) => payment.providerPaymentId === event.providerPaymentId);
    if (!current) return;
    const refunds = current.refunds ?? [];
    const index = refunds.findIndex((refund) => refund.providerRefundId === event.providerRefundId || refund.id === event.receipt);
    if (index === -1) {
      const refund: MemberPaymentRefund = {
        id: newRefundId(), providerRefundId: event.providerRefundId, amount: event.amount / 100, status: event.status,
        reason: 'Refunded in the Razorpay dashboard', requestedBy: null, createdAt: new Date().toISOString()
      };
      await repos.memberPayments.save(ctx, { ...current, refunds: [...refunds, refund] });
      const member = await repos.members.findById(ctx, current.memberId);
      if (member) await repos.members.save(ctx, refundedMember(member, current, refund, await studioToday(ctx, repos)));
      return;
    }
    const known = refunds[index];
    if (known.status !== 'pending' || event.status === 'pending') return;
    const updated = refunds.map((refund, at) => at === index ? { ...refund, status: event.status, providerRefundId: event.providerRefundId } : refund);
    await repos.memberPayments.save(ctx, { ...current, refunds: updated });
    if (event.status !== 'failed') return;
    const member = await repos.members.findById(ctx, current.memberId);
    if (!member) return;
    const months = known.monthsTakenBack;
    const back = months ? ` The ${months === 1 ? 'month' : `${months} months`} taken back with it ${months === 1 ? 'was' : 'were'} not given back.` : '';
    await repos.members.save(ctx, {
      ...member,
      membership: { ...member.membership, activity: logged(member, `Razorpay could not complete the ${rupees(known.amount)} refund of payment ${current.providerPaymentId}.${back}`) }
    });
  });
}
