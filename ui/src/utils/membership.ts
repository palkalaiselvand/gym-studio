import type { Member, MembershipStatus } from '../types';
import { localToday } from './dates';

export function hasStudioAccess(member: Member): boolean {
  const today = localToday();
  return member.membership.status === 'active' &&
    member.membership.paymentStatus === 'paid' &&
    member.membership.startDate <= today &&
    member.membership.endDate >= today;
}

/**
 * The statuses staff may pick for a member: the current one, Suspended for an active or frozen membership, and
 * Active to lift a suspension. Every other change has its own action (pause, resume, cancel, activate, renew).
 */
export function editableStatuses(current: MembershipStatus): MembershipStatus[] {
  if (current === 'active' || current === 'frozen') return [current, 'suspended'];
  if (current === 'suspended') return ['suspended', 'active'];
  return [current];
}
