// What a member record shows depends on who reads it. Staff write membership.notes ("Admin Notes") for each other,
// and duplicateReview names other members, so neither may reach the member.
import type { UserRole } from './tenancy.js';
import type { Member } from '../types.js';

/** The record as `viewerRole` may see it. Anyone who is not staff (a member, or nobody signed in) gets the member's view. */
export function memberForViewer(viewerRole: UserRole | undefined, member: Member): Member {
  if (viewerRole && viewerRole !== 'member') return member;
  const { duplicateReview: _duplicateReview, ...visible } = member;
  const { notes: _notes, ...membership } = member.membership;
  return { ...visible, membership };
}
