// Network (#75, Pillar 5): roaming between a tenant's locations under its rules, the usage ledger, and opt-in
// agreements between tenants. A visit between tenants exchanges only whether the member may enter and how many free
// visits are left; the member is known to the visited studio only by a reference that both studios can work out.
import { createHash } from 'node:crypto';
import { HttpError } from '../http/errors.js';
import type { Member, MembershipTier, NetworkAgreement, NetworkStatementLine, NetworkVisit, NetworkVisitView, RoamingTerms } from '../types.js';
import { localDay } from './offerings.js';
import type { LocationRecord, PartnerWaiverRecord, Repositories } from './persistence.js';
import { systemContext, type TenantContext } from './tenancy.js';

/** The member's home location: the one recorded, while it exists, or else the main location. */
export function homeOf(member: Pick<Member, 'homeLocationId'>, locations: readonly LocationRecord[]): LocationRecord {
  return locations.find((location) => location.id === member.homeLocationId) ?? locations[0];
}

/** The calendar month, YYYY-MM, that a moment falls in at a location. */
export const monthAt = (now: Date, timeZone: string): string => localDay(now, timeZone).slice(0, 7);

export type Decision =
  | { allowed: true; feeCents: number; freeVisitsLeft: number | null }
  | { allowed: false; reason: 'tier' | 'quota' };

/** What the terms allow a member of `tier` who has made `used` visits this month, for one more visit. */
export function decide(terms: RoamingTerms, tier: MembershipTier, used: number): Decision {
  if (terms.tiers.length > 0 && !terms.tiers.includes(tier)) return { allowed: false, reason: 'tier' };
  if (terms.monthlyFreeVisits === null) return { allowed: true, feeCents: 0, freeVisitsLeft: null };
  if (used < terms.monthlyFreeVisits) return { allowed: true, feeCents: 0, freeVisitsLeft: terms.monthlyFreeVisits - used - 1 };
  if (terms.overQuotaFeeCents === null) return { allowed: false, reason: 'quota' };
  return { allowed: true, feeCents: terms.overQuotaFeeCents, freeVisitsLeft: 0 };
}

/** The free visits still left this month, before a visit; null for no limit. */
export const freeLeft = (terms: RoamingTerms, used: number): number | null =>
  (terms.monthlyFreeVisits === null ? null : Math.max(0, terms.monthlyFreeVisits - used));

/** Why a visit was refused, for the desk. */
export function refusal(decision: Extract<Decision, { allowed: false }>, terms: RoamingTerms, place: string): HttpError {
  return decision.reason === 'tier'
    ? new HttpError(403, `Their plan does not include visits to ${place}`)
    : new HttpError(403, `They have used this month's ${terms.monthlyFreeVisits} free visits to ${place}`);
}

/** The reference both studios of an agreement know a member by. It reveals nothing of the member. */
export const memberRefFor = (pairId: string, memberId: string): string =>
  `NET-${createHash('sha256').update(`${pairId}:${memberId}`).digest('hex').slice(0, 12).toUpperCase()}`;

/** The tenant's agreement with a partner that has not ended, if any. */
export async function openAgreementWith(ctx: TenantContext, repos: Repositories, partnerTenantId: string): Promise<NetworkAgreement | null> {
  return (await repos.networkAgreements.list(ctx)).find((one) => one.partnerTenantId === partnerTenantId && one.status !== 'ended') ?? null;
}

/** The partner's copy of an agreement, read in the partner's own context. */
export async function partnerCopy(partnerCtx: TenantContext, repos: Repositories, pairId: string): Promise<NetworkAgreement | null> {
  return (await repos.networkAgreements.list(partnerCtx)).find((one) => one.pairId === pairId && one.status !== 'ended') ?? null;
}

/** One of the member's studio's active agreements, the partner's copy of it, and the member's reference there. */
export async function partnerOf(ctx: TenantContext, repos: Repositories, agreementId: string, memberId: string) {
  const agreement = (await repos.networkAgreements.list(ctx)).find((one) => one.id === agreementId && one.status === 'active');
  const partnerCtx = agreement && systemContext('network-waiver', agreement.partnerTenantId);
  const theirs = agreement && await partnerCopy(partnerCtx!, repos, agreement.pairId);
  if (!agreement || theirs?.status !== 'active') throw new HttpError(404, 'That partner studio was not found');
  return { agreement, partnerCtx: partnerCtx!, theirs, memberRef: memberRefFor(agreement.pairId, memberId) };
}

/** Whether the visitor with this reference has accepted the studio's waiver under its copy of an agreement. */
export async function acceptedWaiver(ctx: TenantContext, repos: Repositories, agreementId: string, memberRef: string): Promise<PartnerWaiverRecord | null> {
  return (await repos.partnerWaivers.list(ctx)).find((one) => one.agreementId === agreementId && one.memberRef === memberRef) ?? null;
}

/** The ledger entries with the names staff read. */
export async function visitViews(ctx: TenantContext, repos: Repositories, visits: readonly NetworkVisit[]): Promise<NetworkVisitView[]> {
  const locations = new Map((await repos.locations.list(ctx)).map((location) => [location.id, location.name]));
  const names = new Map<string, string>();
  for (const id of new Set(visits.map((visit) => visit.memberId).filter((id): id is string => id !== null))) {
    const member = await repos.members.findById(ctx, id);
    if (member) names.set(id, member.name);
  }
  const nameOf = (id: string | null, from: Map<string, string>) => (id === null ? null : from.get(id) ?? null);
  return visits.map((visit) => ({
    ...visit,
    memberName: nameOf(visit.memberId, names),
    homeLocationName: nameOf(visit.homeLocationId, locations),
    visitedLocationName: nameOf(visit.visitedLocationId, locations)
  }));
}

/** A month's visits and fees, from each home to each place visited, the busiest first. */
export function statementOf(visits: readonly NetworkVisitView[]): NetworkStatementLine[] {
  const lines = new Map<string, NetworkStatementLine>();
  for (const visit of visits) {
    const from = visit.kind === 'partner-in' ? visit.partnerName! : visit.homeLocationName ?? 'A removed location';
    const to = visit.kind === 'partner-out' ? visit.partnerName! : visit.visitedLocationName ?? 'A removed location';
    const key = `${from}\u0000${to}`;
    const line = lines.get(key) ?? { from, to, visits: 0, feeCents: 0 };
    lines.set(key, { ...line, visits: line.visits + 1, feeCents: line.feeCents + visit.feeCents });
  }
  return [...lines.values()].sort((left, right) => right.visits - left.visits || left.from.localeCompare(right.from) || left.to.localeCompare(right.to));
}

/** A deleted member's ledger entries go with them. */
export async function deleteMemberNetwork(ctx: TenantContext, repos: Repositories, memberId: string): Promise<void> {
  for (const visit of await repos.networkVisits.list(ctx)) {
    if (visit.memberId === memberId) await repos.networkVisits.delete(ctx, visit.id);
  }
}
