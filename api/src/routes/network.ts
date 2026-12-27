// Network: /api/network (#75, Pillar 5). Roaming rules between a tenant's locations, members' home locations, the
// usage ledger and its monthly statement, and opt-in agreements with other studios on the platform. Visits are
// checked and recorded at the desk (routes/access.ts). Settlement and payouts are Phase 7.
import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { locationView, type LocationView } from '../application/location-scope.js';
import {
  acceptedWaiver, decide, freeLeft, homeOf, memberRefFor, monthAt, openAgreementWith, partnerCopy, partnerOf, statementOf, visitViews
} from '../application/network.js';
import { waiverOf } from '../application/pricing.js';
import { DuplicateKeyError, repositories, type Repositories } from '../application/persistence.js';
import { systemContext, type TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { homeSchema, ledgerQuery, partnerWaiverSchema, proposalSchema, ruleSchema, termsBody } from '../http/network-schemas.js';
import { pathId, readBody, readQuery } from '../http/request.js';
import { requirePlanFeature } from '../plan-feature.js';
import type { MemberNetwork, MemberNetworkPlace, NetworkAgreement, PartnerWaiver, RoamingRule, RoamingTerms } from '../types.js';

const router = Router();
const isStaff = requireRoles('admin', 'staff', 'franchise-owner');
const isAdmin = requireRoles('admin');
const networked = requirePlanFeature('network-roaming');
/** Without a rule, members visit every location of their studio freely. */
const OPEN: RoamingTerms = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };
const termsOf = ({ monthlyFreeVisits, overQuotaFeeCents, tiers }: RoamingTerms): RoamingTerms => ({ monthlyFreeVisits, overQuotaFeeCents, tiers });

type Work<T> = (ctx: TenantContext, repos: Repositories, view: LocationView, req: Request) => Promise<T>;

/**
 * A handler that answers with its work's result. Network writes are not one unit of work: an agreement changes two
 * tenants' copies, each in its own tenant's scope, and each write stands alone.
 */
function handle<T>(failure: string, work: Work<T>, { created = false, duplicate }: { created?: boolean; duplicate?: string } = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = tenantContext(req);
      const repos = repositories();
      const data = await work(ctx, repos, await locationView(ctx, repos, req.authUser!), req);
      res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      respondToError(req, res, error, failure, duplicate);
    }
  };
}

async function locationIn(ctx: TenantContext, repos: Repositories, view: LocationView, id: string) {
  const location = (await repos.locations.list(ctx)).find((one) => one.id === id && view.allows(one.id));
  if (!location) throw new HttpError(400, 'Choose one of the studio\'s locations');
  return location;
}

// ---------------------------------------------------------------------------------------------------
// The member's view

/** The partner's waiver and when the member accepted it; they accept it before a first visit. */
async function partnerWaiver(ctx: TenantContext, repos: Repositories, agreementId: string, memberId: string): Promise<PartnerWaiver> {
  const { partnerCtx, theirs, memberRef, agreement } = await partnerOf(ctx, repos, agreementId, memberId);
  const waiver = await waiverOf(partnerCtx, repos);
  const accepted = await acceptedWaiver(partnerCtx, repos, theirs.id, memberRef);
  return { partnerName: agreement.partnerName, version: waiver.version, text: waiver.text, acceptedAt: accepted?.signedAt ?? null };
}

router.get('/partners/:id/waiver', requireAuth, requireRoles('member'), handle('The partner\'s waiver could not be loaded', async (ctx, repos, _view, req) =>
  partnerWaiver(ctx, repos, pathId(req), req.authUser!.memberId!)));

router.post('/partners/:id/waiver', requireAuth, requireRoles('member'), handle('The waiver could not be accepted', async (ctx, repos, _view, req) => {
  const { signerName, version } = readBody(req, partnerWaiverSchema);
  const memberId = req.authUser!.memberId!;
  const member = (await repos.members.findById(ctx, memberId))!;
  if (signerName.toLocaleLowerCase() !== member.name.toLocaleLowerCase()) throw new HttpError(400, `Type your full name as it is on your membership: ${member.name}`);
  const { partnerCtx, theirs, memberRef } = await partnerOf(ctx, repos, pathId(req), memberId);
  const current = await waiverOf(partnerCtx, repos);
  if (current.version !== version) throw new HttpError(409, 'The waiver has changed since you opened it. Read it again, then accept it.');
  if (!await acceptedWaiver(partnerCtx, repos, theirs.id, memberRef)) {
    try {
      await repos.partnerWaivers.insert(partnerCtx, {
        id: `PWV-${randomUUID()}`, agreementId: theirs.id, memberRef, signerName, waiverVersion: version, signedAt: new Date().toISOString()
      });
    } catch (error) {
      // Accepted twice at once: the first stands.
      if (!(error instanceof DuplicateKeyError)) throw error;
    }
  }
  return partnerWaiver(ctx, repos, pathId(req), memberId);
}));

router.get('/me', requireAuth, requireRoles('member'), handle('Your network could not be loaded', async (ctx, repos, _view, req): Promise<MemberNetwork> => {
  const member = (await repos.members.findById(ctx, req.authUser!.memberId!))!;
  const locations = await repos.locations.list(ctx);
  const home = homeOf(member, locations);
  const rules = (await repos.roamingRules.list(ctx)).filter((rule) => rule.active && rule.fromLocationId === home.id);
  const visits = (await repos.networkVisits.list(ctx)).filter((visit) => visit.memberId === member.id);
  const now = new Date();
  const tier = member.membership.tier;
  const place = (id: string, name: string, kind: MemberNetworkPlace['kind'], terms: RoamingTerms, used: number): MemberNetworkPlace => ({
    id, name, kind, allowed: decide(terms, tier, 0).allowed, freeVisitsLeft: freeLeft(terms, used), overQuotaFeeCents: terms.overQuotaFeeCents
  });
  const places = locations.filter((location) => location.id !== home.id).map((location) => {
    const month = monthAt(now, location.timezone);
    const used = visits.filter((visit) => visit.kind === 'location' && visit.visitedLocationId === location.id && visit.month === month).length;
    return place(location.id, location.name, 'location', rules.find((rule) => rule.toLocationId === location.id) ?? OPEN, used);
  });
  const month = monthAt(now, home.timezone);
  for (const agreement of await repos.networkAgreements.list(ctx)) {
    if (agreement.status !== 'active') continue;
    const used = visits.filter((visit) => visit.kind === 'partner-out' && visit.agreementId === agreement.id && visit.month === month).length;
    const partnerCtx = systemContext('network-waiver', agreement.partnerTenantId);
    const theirs = await partnerCopy(partnerCtx, repos, agreement.pairId);
    const waiverAccepted = theirs !== null && await acceptedWaiver(partnerCtx, repos, theirs.id, memberRefFor(agreement.pairId, member.id)) !== null;
    places.push({ ...place(agreement.id, agreement.partnerName, 'partner', agreement.partnerTerms!, used), waiverAccepted });
  }
  return { homeLocationId: home.id, homeLocationName: home.name, places };
}));

// ---------------------------------------------------------------------------------------------------
// Roaming rules and home locations

router.get('/rules', requireAuth, isStaff, handle('The roaming rules could not be loaded', async (ctx, repos, view) =>
  (await repos.roamingRules.list(ctx)).filter((rule) => view.allows(rule.fromLocationId) || view.allows(rule.toLocationId))));

router.post('/rules', requireAuth, isAdmin, networked, handle('The roaming rule could not be saved', async (ctx, repos, view, req): Promise<RoamingRule> => {
  const { fromLocationId, toLocationId, active: _active, ...terms } = readBody(req, ruleSchema);
  if (!fromLocationId || !toLocationId) throw new HttpError(400, 'Choose the members\' home location and the location they visit');
  if (fromLocationId === toLocationId) throw new HttpError(400, 'Choose two different locations');
  await locationIn(ctx, repos, view, fromLocationId);
  await locationIn(ctx, repos, view, toLocationId);
  const rule: RoamingRule = { id: `RMR-${randomUUID()}`, fromLocationId, toLocationId, ...terms, active: true, createdAt: new Date().toISOString() };
  await repos.roamingRules.insert(ctx, rule);
  return rule;
}, { created: true, duplicate: 'There is already a rule for those two locations. Edit it instead' }));

router.put('/rules/:id', requireAuth, isAdmin, networked, handle('The roaming rule could not be saved', async (ctx, repos, view, req): Promise<RoamingRule> => {
  const { fromLocationId: _from, toLocationId: _to, active, ...terms } = readBody(req, ruleSchema);
  const rule = await repos.roamingRules.findById(ctx, pathId(req));
  if (!rule || !view.allows(rule.fromLocationId) || !view.allows(rule.toLocationId)) throw new HttpError(404, 'That roaming rule was not found');
  const saved: RoamingRule = { ...rule, ...terms, active: active ?? rule.active };
  await repos.roamingRules.save(ctx, saved);
  return saved;
}));

router.put('/members/:id/home', requireAuth, requireRoles('admin', 'staff'), handle('The home location could not be saved', async (ctx, repos, view, req) => {
  const { locationId } = readBody(req, homeSchema);
  const member = await repos.members.findById(ctx, pathId(req));
  if (!member) throw new HttpError(404, `Member ${pathId(req)} not found`);
  await locationIn(ctx, repos, view, locationId);
  const saved = { ...member, homeLocationId: locationId };
  await repos.members.save(ctx, saved);
  return saved;
}));

// ---------------------------------------------------------------------------------------------------
// The usage ledger

router.get('/visits', requireAuth, isStaff, handle('The visits could not be loaded', async (ctx, repos, view, req) => {
  const locations = await repos.locations.list(ctx);
  const month = readQuery(req, ledgerQuery).month ?? monthAt(new Date(), locations[0].timezone);
  const visits = (await repos.networkVisits.list(ctx))
    .filter((visit) => visit.month === month && [visit.visitedLocationId, visit.homeLocationId].some((id) => id !== null && view.allows(id)))
    .sort((left, right) => right.at.localeCompare(left.at));
  const views = await visitViews(ctx, repos, visits);
  return { month, visits: views, statement: statementOf(views) };
}));

// ---------------------------------------------------------------------------------------------------
// Agreements with other studios. Each studio keeps its own copy; the platform writes both.

const AGREEMENT_MISSING = 'That agreement was not found';
const partnerContext = (agreement: Pick<NetworkAgreement, 'partnerTenantId'>) => systemContext('network-agreement', agreement.partnerTenantId);

router.get('/agreements', requireAuth, isStaff, handle('The agreements could not be loaded', async (ctx, repos) =>
  (await repos.networkAgreements.list(ctx)).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))));

router.post('/agreements', requireAuth, isAdmin, networked, handle('The proposal could not be sent', async (ctx, repos, _view, req): Promise<NetworkAgreement> => {
  const { partnerSlug, terms } = readBody(req, proposalSchema);
  const partner = await repos.tenants.findBySlug(partnerSlug);
  if (!partner || partner.status !== 'active') throw new HttpError(404, 'No studio on the platform has that address');
  if (partner.id === ctx.tenantId) throw new HttpError(400, 'Choose another studio than your own');
  if (await openAgreementWith(ctx, repos, partner.id)) throw new HttpError(409, `You already have an agreement with ${partner.name}`);
  const own = (await repos.tenants.findById(ctx.tenantId))!;
  const at = new Date().toISOString();
  const pairId = randomUUID();
  const ours: NetworkAgreement = {
    id: `AGR-${randomUUID()}`, pairId, partnerTenantId: partner.id, partnerName: partner.name, status: 'awaiting-partner', ourTerms: terms,
    partnerTerms: null, createdAt: at, updatedAt: at
  };
  await repos.networkAgreements.insert(ctx, ours);
  try {
    await repos.networkAgreements.insert(partnerContext(ours), {
      id: `AGR-${randomUUID()}`, pairId, partnerTenantId: ctx.tenantId, partnerName: own.name, status: 'awaiting-us', ourTerms: null,
      partnerTerms: terms, createdAt: at, updatedAt: at
    });
  } catch (error) {
    // The other studio has an open agreement with this one that this one has lost: keep neither.
    await repos.networkAgreements.delete(ctx, ours.id);
    throw error;
  }
  return ours;
}, { created: true, duplicate: 'That studio already has an agreement with yours' }));

/** This tenant's open copy and the partner's, or a 404; a partner copy that is gone ends this one. */
async function bothCopies(ctx: TenantContext, repos: Repositories, id: string): Promise<[NetworkAgreement, NetworkAgreement]> {
  const ours = await repos.networkAgreements.findById(ctx, id);
  if (!ours || ours.status === 'ended') throw new HttpError(404, AGREEMENT_MISSING);
  const theirs = await partnerCopy(partnerContext(ours), repos, ours.pairId);
  if (!theirs) {
    await repos.networkAgreements.save(ctx, { ...ours, status: 'ended', updatedAt: new Date().toISOString() });
    throw new HttpError(409, `${ours.partnerName} has ended the agreement`);
  }
  return [ours, theirs];
}

router.post('/agreements/:id/accept', requireAuth, isAdmin, networked, handle('The agreement could not be accepted', async (ctx, repos, _view, req) => {
  const { terms } = readBody(req, termsBody);
  const [ours, theirs] = await bothCopies(ctx, repos, pathId(req));
  if (ours.status !== 'awaiting-us') throw new HttpError(409, `The agreement with ${ours.partnerName} is not waiting for you`);
  const updatedAt = new Date().toISOString();
  const accepted: NetworkAgreement = { ...ours, status: 'active', ourTerms: termsOf(terms), updatedAt };
  await repos.networkAgreements.save(ctx, accepted);
  await repos.networkAgreements.save(partnerContext(ours), { ...theirs, status: 'active', partnerTerms: termsOf(terms), updatedAt });
  return accepted;
}));

router.put('/agreements/:id/terms', requireAuth, isAdmin, networked, handle('The terms could not be saved', async (ctx, repos, _view, req) => {
  const { terms } = readBody(req, termsBody);
  const [ours, theirs] = await bothCopies(ctx, repos, pathId(req));
  if (ours.status === 'awaiting-us') throw new HttpError(409, 'Accept the agreement to set your terms');
  const updatedAt = new Date().toISOString();
  const changed: NetworkAgreement = { ...ours, ourTerms: termsOf(terms), updatedAt };
  await repos.networkAgreements.save(ctx, changed);
  await repos.networkAgreements.save(partnerContext(ours), { ...theirs, partnerTerms: termsOf(terms), updatedAt });
  return changed;
}));

/** Ending, declining, and withdrawing are the same: both copies end. A partner that already ended it leaves nothing to do there. */
router.post('/agreements/:id/end', requireAuth, isAdmin, handle('The agreement could not be ended', async (ctx, repos, _view, req) => {
  const ours = await repos.networkAgreements.findById(ctx, pathId(req));
  if (!ours || ours.status === 'ended') throw new HttpError(404, AGREEMENT_MISSING);
  const updatedAt = new Date().toISOString();
  const ended: NetworkAgreement = { ...ours, status: 'ended', updatedAt };
  await repos.networkAgreements.save(ctx, ended);
  const theirs = await partnerCopy(partnerContext(ours), repos, ours.pairId);
  if (theirs) await repos.networkAgreements.save(partnerContext(ours), { ...theirs, status: 'ended', updatedAt });
  return ended;
}));

export default router;
