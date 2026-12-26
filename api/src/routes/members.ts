import { Router, Request, Response } from 'express';
import { recordCheckIn } from '../attendance.js';
import {
  addCalendarDays,
  addMembershipMonths,
  getMembershipTierRank,
  hasStudioAccess,
  reconcileMemberLifecycle
} from '../membership.js';
import { awardCheckIn, deleteMemberLoyalty, settleReferral } from '../application/loyalty.js';
import { deleteMemberNetwork } from '../application/network.js';
import { deleteMemberOfferings } from '../application/offerings.js';
import { repositories, unitOfWork, type Repositories } from '../application/persistence.js';
import { memberForViewer } from '../application/member-view.js';
import { pricingOf } from '../application/pricing.js';
import { renumberWaitlist } from '../application/waitlist.js';
import { studioTimeZone, studioToday } from '../application/clock.js';
import type { TenantContext } from '../application/tenancy.js';
import type {
  Member,
  MembershipActivity,
  MembershipTier
} from '../types.js';
import { canAccessMember, requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody, readQuery } from '../http/request.js';
import { activateSchema, cancelSchema, checkInSchema, downgradeSchema, duplicateReviewSchema, freezeSchema, memberEditSchema, memberListQuery, renewSchema, selfServiceEditSchema, upgradeSchema } from '../http/schemas.js';

const router = Router();

const FREEZE_MIN_DAYS = 14;
const FREEZE_MAX_DAYS_PER_YEAR = 90;

function durationDays(startDate: string, endDate: string): number {
  return Math.floor(
    (Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`)) / 86_400_000
  );
}

function overlapDaysInYear(startDate: string, endDate: string, year: number): number {
  const yearStart = `${year}-01-01`;
  const yearEndExclusive = `${year + 1}-01-01`;
  const overlapStart = startDate > yearStart ? startDate : yearStart;
  const overlapEnd = endDate < yearEndExclusive ? endDate : yearEndExclusive;
  return overlapStart < overlapEnd ? durationDays(overlapStart, overlapEnd) : 0;
}

/** The studio's plan for `tier`; a member can only switch to a plan the studio offers. */
async function studioPlan(ctx: TenantContext, repos: Repositories, tier: MembershipTier) {
  return (await pricingOf(ctx, repos)).plans.find(({ id }) => id === tier)!;
}

const NOT_OFFERED = 'The studio does not offer that plan; choose another';

/** How many entries a membership's activity keeps; older ones drop off. */
const ACTIVITY_KEPT = 50;

/**
 * The membership's activity with `text` added. What the app does to a membership goes here, never into the notes,
 * which are the staff's own words.
 */
function logged(member: Member, text: string, at = new Date().toISOString()): MembershipActivity[] {
  return [...(member.membership.activity ?? []), { at, text }].slice(-ACTIVITY_KEPT);
}

interface ChangeContext {
  repos: Repositories;
  /** Today at the studio (application/clock.ts). */
  today: string;
}

/**
 * Reads the member, brings its lifecycle up to date, applies `change`, and saves the result, all in one unit of work.
 * Units of work run one at a time per studio, so two changes to the same member never overwrite each other. A
 * refusal is thrown as an HttpError, which rolls the unit of work back; a member that does not exist answers 404.
 */
async function changeMember(
  req: Request,
  id: string,
  change: (current: Member, context: ChangeContext) => Member | Promise<Member>
): Promise<Member> {
  const ctx = tenantContext(req);
  return unitOfWork().run(ctx, async (repos) => {
    const found = await repos.members.findById(ctx, id);
    if (!found) throw new HttpError(404, `Member ${id} not found`);
    const today = await studioToday(ctx, repos);
    const updated = await change(reconcileMemberLifecycle(found, today), { repos, today });
    if (updated !== found) await repos.members.save(ctx, updated);
    return updated;
  });
}

function canChangeLifecycle(member: Member, today: string): boolean {
  return member.membership.status === 'active' &&
    member.membership.paymentStatus === 'paid' &&
    member.membership.startDate <= today &&
    member.membership.endDate >= today &&
    member.membership.cancellation?.status !== 'requested';
}

async function updateEnrollmentPayment(
  ctx: TenantContext,
  repos: Repositories,
  memberId: string,
  actorId: string,
  confirmedAt: string,
  status: 'ACTIVE' | 'RENEWED',
  renewalMonths?: number
): Promise<void> {
  const enrollment = await repos.enrollments.findByMember(ctx, memberId);
  if (!enrollment) return;
  await repos.enrollments.save(ctx, {
    ...enrollment,
    status,
    payment: {
      status: 'OFFLINE_CONFIRMED',
      confirmedAt,
      confirmedBy: actorId,
      ...(renewalMonths ? { renewalMonths } : {})
    }
  });
}

router.post('/:id/freeze', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }

    const updated = await changeMember(req, id, async (current, { today }) => {
      if (!canChangeLifecycle(current, today)) {
        throw new HttpError(409, 'Only a current, paid membership without a pending cancellation can be paused');
      }
      if (current.membership.freeze || current.membership.pendingPlanChange || current.membership.pendingDowngradeTier) {
        throw new HttpError(409, 'Resolve the existing pause or scheduled plan change first');
      }

      const { startDate = today, endDate, reason } = readBody(req, freezeSchema);
      if (endDate < startDate) {
        throw new HttpError(400, 'Enter valid freeze start and resume dates');
      }
      if (startDate < today) {
        throw new HttpError(400, 'A freeze cannot start in the past');
      }
      const requestedDays = durationDays(startDate, endDate);
      if (requestedDays < FREEZE_MIN_DAYS) {
        throw new HttpError(400, 'A freeze must be at least 14 days');
      }
      if (requestedDays > FREEZE_MAX_DAYS_PER_YEAR) {
        throw new HttpError(400, 'A single freeze cannot exceed 90 days');
      }
      for (let year = Number(startDate.slice(0, 4)); year <= Number(endDate.slice(0, 4)); year += 1) {
        const usedDays = (current.membership.freezeHistory || []).reduce(
          (total, window) => total + overlapDaysInYear(window.startDate, window.endDate, year),
          0
        );
        const requestedInYear = overlapDaysInYear(startDate, endDate, year);
        if (usedDays + requestedInYear > FREEZE_MAX_DAYS_PER_YEAR) {
          throw new HttpError(400, `Freezes are limited to 90 days per calendar year (${year})`);
        }
      }

      const changed = {
        ...current,
        membership: {
          ...current.membership,
          status: startDate <= today ? 'frozen' as const : 'active' as const,
          freeze: { startDate, endDate, reason },
          activity: logged(current, `Access pause scheduled from ${startDate} until ${endDate}. Payment processing is not configured.`)
        }
      };

      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership freeze could not be saved');
  }
});

router.post('/:id/resume', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }

    const updated = await changeMember(req, id, async (current, { today }) => {
      if (!current.membership.freeze) {
        throw new HttpError(409, 'This membership has no scheduled or active pause');
      }

      const history = [...(current.membership.freezeHistory || [])];
      if (current.membership.freeze.startDate <= today) {
        history.push({
          ...current.membership.freeze,
          // Reconciliation has already closed any pause that ended, so an open pause always ends after today.
          /* c8 ignore next */
          endDate: today < current.membership.freeze.endDate ? today : current.membership.freeze.endDate,
          resumedAt: new Date().toISOString()
        });
      }
      const changed = {
        ...current,
        membership: {
          ...current.membership,
          // Reconciliation clears the pause of a membership whose term has ended, and that case answers 409
          // above, so the term is still running here.
          /* c8 ignore next */
          status: current.membership.endDate < today ? 'expired' as const : 'active' as const,
          freeze: undefined,
          freezeHistory: history,
          activity: logged(current, 'Membership access pause ended. Payment processing is not configured.')
        }
      };

      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership resume could not be saved');
  }
});

router.post('/:id/upgrade', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }

    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      const { tier } = readBody(req, upgradeSchema);

      if (!canChangeLifecycle(current, today)) {
        throw new HttpError(409, 'Only a current, paid membership without a pending cancellation can change tiers');
      }
      if (getMembershipTierRank(tier) <= getMembershipTierRank(current.membership.tier)) {
        throw new HttpError(400, 'Choose a tier above the current tier to schedule an upgrade');
      }
      if (current.membership.freeze || current.membership.pendingPlanChange || current.membership.pendingDowngradeTier) {
        throw new HttpError(409, 'Resolve the existing pause or scheduled plan change first');
      }
      const plan = await studioPlan(tenantContext(req), repos, tier);
      if (!plan.offered) {
        throw new HttpError(400, NOT_OFFERED);
      }
      const changed = {
        ...current,
        membership: {
          ...current.membership,
          pendingPlanChange: {
            tier,
            effectiveDate: addCalendarDays(current.membership.endDate, 1),
            requestedAt: new Date().toISOString(),
            pricePerMonth: plan.monthlyPrice
          },
          activity: logged(current, `Upgrade to ${tier} scheduled for ${addCalendarDays(current.membership.endDate, 1)}. No payment has been collected or scheduled.`)
        }
      };

      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership upgrade could not be saved');
  }
});

router.post('/:id/downgrade', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }

    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      const { tier } = readBody(req, downgradeSchema);

      if (!canChangeLifecycle(current, today)) {
        throw new HttpError(409, 'Only a current, paid membership without a pending cancellation can change tiers');
      }
      if (getMembershipTierRank(tier) >= getMembershipTierRank(current.membership.tier)) {
        throw new HttpError(400, 'Choose a tier below the current tier to schedule a downgrade');
      }
      if (current.membership.freeze || current.membership.pendingPlanChange) {
        throw new HttpError(409, 'Resolve the existing pause or scheduled plan change first');
      }
      const plan = await studioPlan(tenantContext(req), repos, tier);
      if (!plan.offered) {
        throw new HttpError(400, NOT_OFFERED);
      }
      const effectiveDate = addCalendarDays(current.membership.endDate, 1);
      const changed = {
        ...current,
        membership: {
          ...current.membership,
          pendingPlanChange: {
            tier,
            effectiveDate,
            requestedAt: new Date().toISOString(),
            pricePerMonth: plan.monthlyPrice
          },
          pendingDowngradeTier: tier,
          activity: logged(current, `${current.name} will switch to ${tier} on ${effectiveDate}. No payment has been collected or scheduled.`)
        }
      };

      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership downgrade could not be saved');
  }
});

router.post('/:id/cancel-plan-change', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }
    const updated = await changeMember(req, id, async (current) => {
      if (!current.membership.pendingPlanChange) {
        throw new HttpError(409, 'There is no scheduled plan change to cancel');
      }
      const changed = {
        ...current,
        membership: {
          ...current.membership,
          pendingPlanChange: undefined,
          pendingDowngradeTier: null,
          activity: logged(current, 'Scheduled plan change cancelled.')
        }
      };
      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Scheduled plan change could not be cancelled');
  }
});

router.post('/:id/cancel', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      throw new HttpError(403, 'You are not authorized to manage this member');
    }

    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      if (!canChangeLifecycle(current, today) && current.membership.status !== 'frozen') {
        throw new HttpError(409, 'Only a current membership can be cancelled');
      }
      const { reason, retentionOffer, offerTier } = readBody(req, cancelSchema);
      const retentionHistory = [
        ...(current.membership.retentionHistory || []),
        {
          requestedAt: new Date().toISOString(),
          reason,
          offer: retentionOffer,
          accepted: retentionOffer !== 'declined'
        }
      ];

      if (retentionOffer === 'pause') {
        if (current.membership.freeze || current.membership.status !== 'active' || current.membership.endDate < today) {
          throw new HttpError(409, 'A pause offer is unavailable for this membership');
        }
        const endDate = addCalendarDays(today, 30);
        for (let year = Number(today.slice(0, 4)); year <= Number(endDate.slice(0, 4)); year += 1) {
          const usedDays = (current.membership.freezeHistory || []).reduce(
            (total, window) => total + overlapDaysInYear(window.startDate, window.endDate, year),
            0
          );
          if (usedDays + overlapDaysInYear(today, endDate, year) > FREEZE_MAX_DAYS_PER_YEAR) {
            throw new HttpError(409, `The annual pause allowance for ${year} has already been used`);
          }
        }
        const changed = {
          ...current,
          membership: {
            ...current.membership,
            status: 'frozen' as const,
            freeze: { startDate: today, endDate, reason: 'retention' as const },
            pendingPlanChange: undefined,
            pendingDowngradeTier: null,
            retentionHistory,
            activity: logged(current, `Membership pause accepted until ${endDate}. Payment processing is not configured.`)
          }
        };
        return changed;
      }

      if (retentionOffer === 'downgrade') {
        if (!offerTier || !canChangeLifecycle(current, today) ||
          getMembershipTierRank(offerTier) >= getMembershipTierRank(current.membership.tier) ||
          current.membership.pendingPlanChange || current.membership.pendingDowngradeTier || current.membership.freeze) {
          throw new HttpError(409, 'Choose an available lower tier for the retention offer');
        }
        const plan = await studioPlan(tenantContext(req), repos, offerTier);
        if (!plan.offered) {
          throw new HttpError(409, 'Choose an available lower tier for the retention offer');
        }
        const effectiveDate = addCalendarDays(current.membership.endDate, 1);
        const changed = {
          ...current,
          membership: {
            ...current.membership,
            pendingPlanChange: { tier: offerTier, effectiveDate, requestedAt: new Date().toISOString(), pricePerMonth: plan.monthlyPrice },
            pendingDowngradeTier: offerTier,
            retentionHistory,
            activity: logged(current, `Retention downgrade to ${offerTier} scheduled for ${effectiveDate}. No payment has been collected or scheduled.`)
          }
        };
        return changed;
      }

      const effectiveDate = current.membership.endDate;
      const changed = {
        ...current,
        membership: {
          ...current.membership,
          autoRenew: false,
          cancellation: {
            requestedAt: new Date().toISOString(),
            effectiveDate,
            reason,
            status: 'requested' as const
          },
          pendingDowngradeTier: null,
          pendingPlanChange: undefined,
          retentionHistory,
          activity: logged(current, `Cancellation requested for ${effectiveDate}. Access remains available through that date. No refund or future charge was processed.`)
        }
      };

      return changed;
    });
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership cancellation could not be saved');
  }
});

// GET /api/members - List members with optional query filtering
router.get('/', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const { search, tier, status, payment } = readQuery(req, memberListQuery);

    const ctx = tenantContext(req);
    // Lifecycle changes that fell due are saved in the same unit of work as the read, so a change another request
    // makes meanwhile is never overwritten with this older copy.
    let members: Member[] = await unitOfWork().run(ctx, async (repos) => {
      const today = await studioToday(ctx, repos);
      return Promise.all((await repos.members.list(ctx)).map(async (member) => {
        const refreshed = reconcileMemberLifecycle(member, today);
        if (refreshed !== member) await repos.members.save(ctx, refreshed);
        return refreshed;
      }));
    });

    if (tier !== 'ALL') {
      members = members.filter((member) => member.membership.tier === tier);
    }
    if (status !== 'ALL') {
      members = members.filter((member) => member.membership.status === status);
    }
    if (payment !== 'ALL') {
      members = members.filter((member) => member.membership.paymentStatus === payment);
    }

    // Apply text search filtering if provided
    if (search) {
      const q = search.toLowerCase();
      members = members.filter(
        (m: Member) =>
          m.name.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          m.phone.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q)
      );
    }

    res.json({
      success: true,
      count: members.length,
      data: members
    });
  } catch (error) {
    respondToError(req, res, error, 'Members could not be loaded');
  }
});

// GET /api/members/:id - Get single member
router.get('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to view this member' });
    }
    const member = await changeMember(req, id, (current) => current);
    res.json({ success: true, data: memberForViewer(req.authUser!.role, member) });
  } catch (error) {
    respondToError(req, res, error, 'Member could not be loaded');
  }
});

router.patch('/:id/duplicate-review', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const { status } = readBody(req, duplicateReviewSchema);
    const updated = await changeMember(req, id, async (current, { repos }) => {
      const reviewed: Member = {
        ...current,
        duplicateReview: {
          status,
          candidateMemberIds: current.duplicateReview?.candidateMemberIds || [],
          reviewedAt: new Date().toISOString(),
          reviewedBy: req.authUser!.id
        }
      };
      const enrollment = await repos.enrollments.findByMember(ctx, id);
      if (enrollment) {
        await repos.enrollments.save(ctx, {
          ...enrollment,
          identityReview: { ...enrollment.identityReview, status: status === 'reviewed' ? 'REVIEWED' : 'REVIEW_REQUIRED', reviewedAt: reviewed.duplicateReview!.reviewedAt, reviewedBy: req.authUser!.id }
        });
      }
      return reviewed;
    });
    return res.json({ success: true, data: updated });
  } catch (error) {
    respondToError(req, res, error, 'Identity review could not be saved');
  }
});

/** The record after a member's own edit of their phone and emergency contact. */
function selfServiceEdit(req: Request, current: Member): Member {
  // Named before anything is checked, so a member learns what they may change rather than how to format it.
  if (Object.keys(req.body ?? {}).some((key) => !['phone', 'emergencyContact'].includes(key))) {
    throw new HttpError(403, 'Members may only update their phone and emergency contact');
  }
  const { phone = current.phone, emergencyContact } = readBody(req, selfServiceEditSchema);
  return { ...current, phone, emergencyContact: { ...current.emergencyContact, ...emergencyContact } };
}

const STATUS_ACTION = 'Change that status with its own action: pause, resume, cancel, activate, or renew';

/**
 * The record after a staff edit. Only the fields memberEditSchema lists can change. Staff may suspend a current
 * membership and lift a suspension; every other status, the end date, the tier, the price, and payment have actions
 * of their own, because each writes more than one field.
 */
function staffEdit(req: Request, current: Member, today: string): Member {
  const { email, emergencyContact, membership, ...profile } = readBody(req, memberEditSchema);
  if (email !== undefined && email !== current.email) {
    throw new HttpError(409, 'Member account email cannot be changed from the profile editor');
  }
  const updated: Member = {
    ...current,
    ...profile,
    emergencyContact: { ...current.emergencyContact, ...emergencyContact },
    membership: membership ? { ...current.membership, ...membership, autoRenew: false } : current.membership
  };
  if (!membership) return updated;

  const { status, paymentStatus, startDate, endDate, tier, pricePerMonth } = current.membership;
  const next = updated.membership;
  if (
    (next.status === 'active' && status !== 'active' && (paymentStatus !== 'paid' || endDate < today)) ||
    (next.paymentStatus === 'paid' && paymentStatus !== 'paid') ||
    next.endDate !== endDate || next.tier !== tier || next.pricePerMonth !== pricePerMonth
  ) {
    throw new HttpError(409, 'Membership activation, renewal, and plan changes require payment setup');
  }
  const suspends = next.status === 'suspended' && (status === 'active' || status === 'frozen');
  const liftsSuspension = next.status === 'active' && status === 'suspended';
  if (next.status !== status && !suspends && !liftsSuspension) {
    throw new HttpError(409, STATUS_ACTION);
  }
  if (next.startDate !== startDate && next.startDate > endDate) {
    throw new HttpError(400, 'The membership must start on or before its end date');
  }
  if (next.status === status) return updated;
  return { ...updated, membership: { ...next, activity: logged(current, suspends ? 'Membership suspended by staff.' : 'Suspension lifted by staff.') } };
}

// PUT /api/members/:id - Update member details
router.put('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const actor = req.authUser!;
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to update this member' });
    }
    const updated = await changeMember(req, id, (current, { today }) =>
      actor.role === 'member' ? selfServiceEdit(req, current) : staffEdit(req, current, today));
    res.json({ success: true, data: memberForViewer(actor.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Member could not be updated');
  }
});

// DELETE /api/members/:id - Delete member document
router.delete('/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const removed = await unitOfWork().run(ctx, async (repos) => {
      if (!await repos.members.delete(ctx, id)) return false;
      await repos.orientationRequests.deleteForMember(ctx, id);

      const memberUser = await repos.users.findByMemberId(ctx, id);
      if (memberUser) {
        await repos.users.save(ctx, { ...memberUser, active: false });
        await repos.sessions.deleteForUser(ctx, memberUser.id);
      }
      for (const booking of await repos.classBookings.listForMember(ctx, id)) {
        await repos.classes.releaseSpot(ctx, booking.classId);
        await repos.classBookings.delete(ctx, booking.id);
      }
      // Records that name the member go with it (foreign keys); the members behind it move up.
      const waiting = await repos.classWaitlist.listWaitingForMember(ctx, id);
      await repos.classWaitlist.deleteForMember(ctx, id);
      for (const classId of new Set(waiting.map((entry) => entry.classId))) {
        await renumberWaitlist(ctx, repos, classId);
      }
      await repos.accessPasses.deleteForMember(ctx, id);
      await deleteMemberLoyalty(ctx, repos, id);
      await deleteMemberOfferings(ctx, repos, id);
      await deleteMemberNetwork(ctx, repos, id);
      return true;
    });

    if (!removed) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }

    res.json({ success: true, message: `Member ${id} deleted successfully` });
  } catch (error) {
    respondToError(req, res, error, 'Member could not be deleted');
  }
});

router.post('/:id/activate', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    readBody(req, activateSchema);
    const ctx = tenantContext(req);
    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      if (hasStudioAccess(current, today)) {
        throw new HttpError(409, 'Membership is already active and paid');
      }
      if (current.duplicateReview?.status === 'review_required') {
        throw new HttpError(409, 'Complete the possible-duplicate review before activating this member');
      }
      const confirmedAt = new Date().toISOString();
      // A pending enrollment whose start date has passed starts today, so the member gets the whole first month they
      // paid for. Any other membership keeps its term while it lasts, and gets a month from today once it has ended.
      const isPending = current.membership.status === 'pending';
      const startDate = isPending && current.membership.startDate < today ? today : current.membership.startDate;
      const endDate = isPending && startDate !== current.membership.startDate
        ? addMembershipMonths(startDate, 1)
        : current.membership.endDate >= today ? current.membership.endDate : addMembershipMonths(today, 1);
      const activated: Member = {
        ...current,
        membership: {
          ...current.membership,
          status: 'active',
          paymentStatus: 'paid',
          startDate,
          endDate,
          autoRenew: false,
          lastOfflinePaymentConfirmation: { confirmedAt, confirmedBy: req.authUser!.id },
          activity: logged(current, `Activated after payment was collected outside the app. The term runs ${startDate} to ${endDate}.`, confirmedAt)
        }
      };
      // A referral converts when the member it brought is first activated.
      await settleReferral(ctx, repos, id);
      await updateEnrollmentPayment(ctx, repos, id, req.authUser!.id, confirmedAt, 'ACTIVE');
      return activated;
    });
    return res.json({ success: true, data: updated });
  } catch (error) {
    respondToError(req, res, error, 'Membership could not be activated');
  }
});

// POST /api/members/:id/renew - Record externally collected payment and renew
router.post('/:id/renew', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const { months } = readBody(req, renewSchema);
    const ctx = tenantContext(req);
    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      if (current.membership.status === 'pending') {
        throw new HttpError(409, 'Activate the pending enrollment before renewing it');
      }
      const baseDate = current.membership.endDate > today ? current.membership.endDate : today;
      const endDate = addMembershipMonths(baseDate, months);
      const confirmedAt = new Date().toISOString();
      const withdrawn = current.membership.cancellation ? ' The cancellation was withdrawn.' : '';
      // Renewing takes the membership back from a cancellation, requested or completed, which would otherwise end the
      // renewed term at the old end date. Reconciling afterwards keeps a pause that covers today.
      const renewed = reconcileMemberLifecycle({
        ...current,
        membership: {
          ...current.membership,
          status: 'active',
          paymentStatus: 'paid',
          endDate,
          autoRenew: false,
          cancellation: undefined,
          lastOfflinePaymentConfirmation: { confirmedAt, confirmedBy: req.authUser!.id, renewalMonths: months },
          activity: logged(current, `Renewed for ${months} month${months === 1 ? '' : 's'} after payment was collected outside the app, to ${endDate}.${withdrawn}`, confirmedAt)
        }
      }, today);
      await updateEnrollmentPayment(ctx, repos, id, req.authUser!.id, confirmedAt, 'RENEWED', months);
      return renewed;
    });
    return res.json({ success: true, data: updated });
  } catch (error) {
    respondToError(req, res, error, 'Renewal request could not be processed');
  }
});

// POST /api/members/:id/check-in - Turnstile NFC check-in simulation
router.post('/:id/check-in', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    // requireRoles('admin', 'staff') above already guarantees access to every member.
    /* c8 ignore start */
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to check in this member' });
    }
    /* c8 ignore stop */
    const ctx = tenantContext(req);
    const { activity } = readBody(req, checkInSchema);
    const updated = await changeMember(req, id, async (current, { repos, today }) => {
      if (!hasStudioAccess(current, today)) {
        throw new HttpError(403, 'Membership must be active and paid before studio access is granted');
      }
      const checkedIn = recordCheckIn(current, activity || 'Staff-recorded studio access', await studioTimeZone(ctx, repos));
      await awardCheckIn(ctx, repos, id);
      return checkedIn;
    });

    res.json({
      success: true,
      message: `Access recorded! Streak is now ${updated.attendanceStreak} days`,
      data: updated
    });
  } catch (error) {
    respondToError(req, res, error, 'Check-in could not be recorded');
  }
});

export default router;
