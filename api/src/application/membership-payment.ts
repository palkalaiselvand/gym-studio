// What a payment does to a membership, whether staff record money collected outside the app or the studio's Razorpay
// account confirms an online payment. The callers run these inside the member's unit of work.
import { addMembershipMonths, reconcileMemberLifecycle } from '../membership.js';
import type { Member, MembershipActivity } from '../types.js';
import type { Repositories } from './persistence.js';
import type { TenantContext } from './tenancy.js';

/** How many entries a membership's activity keeps; older ones drop off. */
export const ACTIVITY_KEPT = 50;

/**
 * The membership's activity with `text` added. What the app does to a membership goes here, never into the notes,
 * which are the staff's own words.
 */
export function logged(member: Member, text: string, at = new Date().toISOString()): MembershipActivity[] {
  return [...(member.membership.activity ?? []), { at, text }].slice(-ACTIVITY_KEPT);
}

/** Who saw the money: staff, for a payment outside the app, or Razorpay, for one made online. */
export type PaymentProof =
  | { how: 'offline'; actorId: string }
  | { how: 'online'; paymentId: string; amount: number };

const rupees = (amount: number): string => `₹${amount.toLocaleString('en-IN')}`;

const paidHow = (proof: PaymentProof): string => proof.how === 'offline'
  ? 'after payment was collected outside the app'
  : `after ${rupees(proof.amount)} was paid online (Razorpay payment ${proof.paymentId})`;

/** A renewal's offline confirmation also records how many months it paid for. */
function paymentFields(proof: PaymentProof, at: string, months: number, isRenewal: boolean): Partial<Member['membership']> {
  return proof.how === 'offline'
    ? { lastOfflinePaymentConfirmation: { confirmedAt: at, confirmedBy: proof.actorId, ...(isRenewal ? { renewalMonths: months } : {}) } }
    : { lastOnlinePayment: { paymentId: proof.paymentId, paidAt: at, months, amount: proof.amount } };
}

/**
 * The membership after its first payment. A pending enrollment whose start date has passed starts today, so the member
 * gets the whole first month they paid for. Any other membership keeps its term while it lasts, and gets a month from
 * today once it has ended.
 */
export function activatedMembership(current: Member, today: string, at: string, proof: PaymentProof): Member {
  const isPending = current.membership.status === 'pending';
  const startDate = isPending && current.membership.startDate < today ? today : current.membership.startDate;
  const endDate = isPending && startDate !== current.membership.startDate
    ? addMembershipMonths(startDate, 1)
    : current.membership.endDate >= today ? current.membership.endDate : addMembershipMonths(today, 1);
  return {
    ...current,
    membership: {
      ...current.membership,
      status: 'active',
      paymentStatus: 'paid',
      startDate,
      endDate,
      autoRenew: false,
      ...paymentFields(proof, at, 1, false),
      activity: logged(current, `Activated ${paidHow(proof)}. The term runs ${startDate} to ${endDate}.`, at)
    }
  };
}

/**
 * The membership after paying for `months` more. Renewing takes the membership back from a cancellation, requested or
 * completed, which would otherwise end the renewed term at the old end date. Reconciling afterwards keeps a pause that
 * covers today.
 */
export function renewedMembership(current: Member, months: number, today: string, at: string, proof: PaymentProof): Member {
  const baseDate = current.membership.endDate > today ? current.membership.endDate : today;
  const endDate = addMembershipMonths(baseDate, months);
  const withdrawn = current.membership.cancellation ? ' The cancellation was withdrawn.' : '';
  return reconcileMemberLifecycle({
    ...current,
    membership: {
      ...current.membership,
      status: 'active',
      paymentStatus: 'paid',
      endDate,
      autoRenew: false,
      cancellation: undefined,
      ...paymentFields(proof, at, months, true),
      activity: logged(current, `Renewed for ${months} month${months === 1 ? '' : 's'} ${paidHow(proof)}, to ${endDate}.${withdrawn}`, at)
    }
  }, today);
}

/** Records the payment on the member's enrollment, if it has one. */
export async function recordEnrollmentPayment(
  ctx: TenantContext,
  repos: Repositories,
  memberId: string,
  status: 'ACTIVE' | 'RENEWED',
  payment: Record<string, unknown>
): Promise<void> {
  const enrollment = await repos.enrollments.findByMember(ctx, memberId);
  if (!enrollment) return;
  await repos.enrollments.save(ctx, { ...enrollment, status, payment });
}
