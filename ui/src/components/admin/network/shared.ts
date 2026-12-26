// What the parts of the network panel share (#75).
import type { Member, MembershipTier, NetworkAgreement, RoamingRule, RoamingTerms } from '../../../types';

export interface NetworkData {
  rules: RoamingRule[];
  agreements: NetworkAgreement[];
  /** The locations the account works at. */
  locations: Array<{ id: string; name: string }>;
}

/** Makes one change, tells the user how it went, and reloads. True when it worked. */
export type Run = (done: string, change: () => Promise<unknown>) => Promise<boolean>;

export interface SectionProps {
  data: NetworkData;
  members: Member[];
  /** Admins change rules and agreements. */
  isAdmin: boolean;
  /** Admins and staff check passes and set home locations. */
  canEdit: boolean;
  isSaving: boolean;
  run: Run;
}

export const TIERS: readonly MembershipTier[] = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'];
export const OPEN_TERMS: RoamingTerms = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };
export const termsOf = ({ monthlyFreeVisits, overQuotaFeeCents, tiers }: RoamingTerms): RoamingTerms => ({ monthlyFreeVisits, overQuotaFeeCents, tiers });

/** A fee in the studio's main currency unit, from its smallest unit. */
export const feeText = (cents: number): string => (cents / 100).toFixed(2);

export function termsText(terms: RoamingTerms): string {
  const who = terms.tiers.length === 0 ? 'Every tier' : terms.tiers.join(', ');
  if (terms.monthlyFreeVisits === null) return `${who}: visits without limit`;
  const after = terms.overQuotaFeeCents === null ? 'no visits after' : `then ${feeText(terms.overQuotaFeeCents)} a visit`;
  return `${who}: ${terms.monthlyFreeVisits} free a month, ${after}`;
}
