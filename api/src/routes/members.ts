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
import { repositories, unitOfWork } from '../application/persistence.js';
import { memberForViewer } from '../application/member-view.js';
import { pricingOf } from '../application/pricing.js';
import { renumberWaitlist } from '../application/waitlist.js';
import type { TenantContext } from '../application/tenancy.js';
import type {
  Member,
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

function getMemberForLifecycle(member: Member): Member {
  return reconcileMemberLifecycle(member);
}

/** The studio's plan for `tier`; a member can only switch to a plan the studio offers. */
async function studioPlan(ctx: TenantContext, tier: MembershipTier) {
  return (await pricingOf(ctx, repositories())).plans.find(({ id }) => id === tier)!;
}

const NOT_OFFERED = 'The studio does not offer that plan; choose another';

async function saveLifecycleMember(ctx: TenantContext, member: Member): Promise<void> {
  await repositories().members.save(ctx, member);
}

function canChangeLifecycle(member: Member): boolean {
  const today = new Date().toISOString().slice(0, 10);
  return member.membership.status === 'active' &&
    member.membership.paymentStatus === 'paid' &&
    member.membership.startDate <= today &&
    member.membership.endDate >= today &&
    member.membership.cancellation?.status !== 'requested';
}

async function updateEnrollmentPayment(
  ctx: TenantContext,
  memberId: string,
  actorId: string,
  confirmedAt: string,
  status: 'ACTIVE' | 'RENEWED',
  renewalMonths?: number
): Promise<void> {
  const { enrollments } = repositories();
  const enrollment = await enrollments.findByMember(ctx, memberId);
  if (!enrollment) return;
  await enrollments.save(ctx, {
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
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }

    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);
    if (!canChangeLifecycle(current)) {
      return res.status(409).json({ success: false, error: 'Only a current, paid membership without a pending cancellation can be paused' });
    }
    if (current.membership.freeze || current.membership.pendingPlanChange || current.membership.pendingDowngradeTier) {
      return res.status(409).json({ success: false, error: 'Resolve the existing pause or scheduled plan change first' });
    }

    const today = new Date().toISOString().slice(0, 10);
    const { startDate = today, endDate, reason } = readBody(req, freezeSchema);
    if (endDate < startDate) {
      return res.status(400).json({ success: false, error: 'Enter valid freeze start and resume dates' });
    }
    if (startDate < today) {
      return res.status(400).json({ success: false, error: 'A freeze cannot start in the past' });
    }
    const requestedDays = durationDays(startDate, endDate);
    if (requestedDays < FREEZE_MIN_DAYS) {
      return res.status(400).json({ success: false, error: 'A freeze must be at least 14 days' });
    }
    if (requestedDays > FREEZE_MAX_DAYS_PER_YEAR) {
      return res.status(400).json({ success: false, error: 'A single freeze cannot exceed 90 days' });
    }
    for (let year = Number(startDate.slice(0, 4)); year <= Number(endDate.slice(0, 4)); year += 1) {
      const usedDays = (current.membership.freezeHistory || []).reduce(
        (total, window) => total + overlapDaysInYear(window.startDate, window.endDate, year),
        0
      );
      const requestedInYear = overlapDaysInYear(startDate, endDate, year);
      if (usedDays + requestedInYear > FREEZE_MAX_DAYS_PER_YEAR) {
        return res.status(400).json({ success: false, error: `Freezes are limited to 90 days per calendar year (${year})` });
      }
    }

    const updated = {
      ...current,
      membership: {
        ...current.membership,
        status: startDate <= today ? 'frozen' as const : 'active' as const,
        freeze: { startDate, endDate, reason },
        notes: `Access pause scheduled from ${startDate} until ${endDate}. Payment processing is not configured.`
      }
    };

    await saveLifecycleMember(ctx, updated);
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership freeze could not be saved');
  }
});

router.post('/:id/resume', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }

    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);

    if (!current.membership.freeze) {
      return res.status(409).json({ success: false, error: 'This membership has no scheduled or active pause' });
    }

    const today = new Date().toISOString().slice(0, 10);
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
    const updated = {
      ...current,
      membership: {
        ...current.membership,
        // Reconciliation clears the pause of a membership whose term has ended, and that case answers 409
        // above, so the term is still running here.
        /* c8 ignore next */
        status: current.membership.endDate < today ? 'expired' as const : 'active' as const,
        freeze: undefined,
        freezeHistory: history,
        notes: 'Membership access pause ended. Payment processing is not configured.'
      }
    };

    await saveLifecycleMember(ctx, updated);
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership resume could not be saved');
  }
});

router.post('/:id/upgrade', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }

    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);

    const { tier } = readBody(req, upgradeSchema);

    if (!canChangeLifecycle(current)) {
      return res.status(409).json({ success: false, error: 'Only a current, paid membership without a pending cancellation can change tiers' });
    }
    if (getMembershipTierRank(tier) <= getMembershipTierRank(current.membership.tier)) {
      return res.status(400).json({ success: false, error: 'Choose a tier above the current tier to schedule an upgrade' });
    }
    if (current.membership.freeze || current.membership.pendingPlanChange || current.membership.pendingDowngradeTier) {
      return res.status(409).json({ success: false, error: 'Resolve the existing pause or scheduled plan change first' });
    }
    const plan = await studioPlan(ctx, tier);
    if (!plan.offered) {
      return res.status(400).json({ success: false, error: NOT_OFFERED });
    }
    const updated = {
      ...current,
      membership: {
        ...current.membership,
        pendingPlanChange: {
          tier,
          effectiveDate: addCalendarDays(current.membership.endDate, 1),
          requestedAt: new Date().toISOString(),
          pricePerMonth: plan.monthlyPrice
        },
        notes: `Upgrade to ${tier} scheduled for ${addCalendarDays(current.membership.endDate, 1)}. No payment has been collected or scheduled.`
      }
    };

    await saveLifecycleMember(ctx, updated);
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership upgrade could not be saved');
  }
});

router.post('/:id/downgrade', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }

    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);

    const { tier } = readBody(req, downgradeSchema);

    if (!canChangeLifecycle(current)) {
      return res.status(409).json({ success: false, error: 'Only a current, paid membership without a pending cancellation can change tiers' });
    }
    if (getMembershipTierRank(tier) >= getMembershipTierRank(current.membership.tier)) {
      return res.status(400).json({ success: false, error: 'Choose a tier below the current tier to schedule a downgrade' });
    }
    if (current.membership.freeze || current.membership.pendingPlanChange) {
      return res.status(409).json({ success: false, error: 'Resolve the existing pause or scheduled plan change first' });
    }
    const plan = await studioPlan(ctx, tier);
    if (!plan.offered) {
      return res.status(400).json({ success: false, error: NOT_OFFERED });
    }
    const effectiveDate = addCalendarDays(current.membership.endDate, 1);
    const updated = {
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
        notes: `${current.name} will switch to ${tier} on ${effectiveDate}. No payment has been collected or scheduled.`
      }
    };

    await saveLifecycleMember(ctx, updated);
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Membership downgrade could not be saved');
  }
});

router.post('/:id/cancel-plan-change', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }
    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);
    if (!current.membership.pendingPlanChange) {
      return res.status(409).json({ success: false, error: 'There is no scheduled plan change to cancel' });
    }
    const updated = {
      ...current,
      membership: {
        ...current.membership,
        pendingPlanChange: undefined,
        pendingDowngradeTier: null,
        notes: 'Scheduled plan change cancelled.'
      }
    };
    await saveLifecycleMember(ctx, updated);
    return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
  } catch (error) {
    respondToError(req, res, error, 'Scheduled plan change could not be cancelled');
  }
});

router.post('/:id/cancel', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to manage this member' });
    }

    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);
    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const current = getMemberForLifecycle(found);

    const today = new Date().toISOString().slice(0, 10);
    if (!canChangeLifecycle(current) && current.membership.status !== 'frozen') {
      return res.status(409).json({ success: false, error: 'Only a current membership can be cancelled' });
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
        return res.status(409).json({ success: false, error: 'A pause offer is unavailable for this membership' });
      }
      const endDate = addCalendarDays(today, 30);
      for (let year = Number(today.slice(0, 4)); year <= Number(endDate.slice(0, 4)); year += 1) {
        const usedDays = (current.membership.freezeHistory || []).reduce(
          (total, window) => total + overlapDaysInYear(window.startDate, window.endDate, year),
          0
        );
        if (usedDays + overlapDaysInYear(today, endDate, year) > FREEZE_MAX_DAYS_PER_YEAR) {
          return res.status(409).json({ success: false, error: `The annual pause allowance for ${year} has already been used` });
        }
      }
      const updated = {
        ...current,
        membership: {
          ...current.membership,
          status: 'frozen' as const,
          freeze: { startDate: today, endDate, reason: 'retention' as const },
          pendingPlanChange: undefined,
          pendingDowngradeTier: null,
          retentionHistory,
          notes: `Membership pause accepted until ${endDate}. Payment processing is not configured.`
        }
      };
      await saveLifecycleMember(ctx, updated);
      return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
    }

    if (retentionOffer === 'downgrade') {
      if (!offerTier || !canChangeLifecycle(current) ||
        getMembershipTierRank(offerTier) >= getMembershipTierRank(current.membership.tier) ||
        current.membership.pendingPlanChange || current.membership.pendingDowngradeTier || current.membership.freeze) {
        return res.status(409).json({ success: false, error: 'Choose an available lower tier for the retention offer' });
      }
      const plan = await studioPlan(ctx, offerTier);
      if (!plan.offered) {
        return res.status(409).json({ success: false, error: 'Choose an available lower tier for the retention offer' });
      }
      const effectiveDate = addCalendarDays(current.membership.endDate, 1);
      const updated = {
        ...current,
        membership: {
          ...current.membership,
          pendingPlanChange: { tier: offerTier, effectiveDate, requestedAt: new Date().toISOString(), pricePerMonth: plan.monthlyPrice },
          pendingDowngradeTier: offerTier,
          retentionHistory,
          notes: `Retention downgrade to ${offerTier} scheduled for ${effectiveDate}. No payment has been collected or scheduled.`
        }
      };
      await saveLifecycleMember(ctx, updated);
      return res.json({ success: true, data: memberForViewer(req.authUser!.role, updated) });
    }

    const effectiveDate = current.membership.endDate;
    const updated = {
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
        notes: `Cancellation requested for ${effectiveDate}. Access remains available through that date. No refund or future charge was processed.`
      }
    };

    await saveLifecycleMember(ctx, updated);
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
    let members: Member[] = await repositories().members.list(ctx);
    members = await Promise.all(members.map(async (member) => {
      const refreshed = getMemberForLifecycle(member);
      if (refreshed !== member) await saveLifecycleMember(ctx, refreshed);
      return refreshed;
    }));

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
    const ctx = tenantContext(req);
    const found = await repositories().members.findById(ctx, id);

    if (!found) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const member = getMemberForLifecycle(found);
    if (member !== found) await saveLifecycleMember(ctx, member);

    res.json({ success: true, data: memberForViewer(req.authUser!.role, member) });
  } catch (error) {
    respondToError(req, res, error, 'Member could not be loaded');
  }
});

router.patch('/:id/duplicate-review', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const { enrollments, members } = repositories();
    const current = await members.findById(ctx, id);
    if (!current) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    const { status } = readBody(req, duplicateReviewSchema);
    const updated: Member = {
      ...current,
      duplicateReview: {
        status,
        candidateMemberIds: current.duplicateReview?.candidateMemberIds || [],
        reviewedAt: new Date().toISOString(),
        reviewedBy: req.authUser!.id
      }
    };
    await members.save(ctx, updated);
    const enrollment = await enrollments.findByMember(ctx, id);
    if (enrollment) {
      await enrollments.save(ctx, {
        ...enrollment,
        identityReview: { ...enrollment.identityReview, status: status === 'reviewed' ? 'REVIEWED' : 'REVIEW_REQUIRED', reviewedAt: updated.duplicateReview!.reviewedAt, reviewedBy: req.authUser!.id }
      });
    }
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

/** The record after a staff edit. Only the fields memberEditSchema lists can change. */
function staffEdit(req: Request, current: Member): Member {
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
  const today = new Date().toISOString().slice(0, 10);
  if (
    (next.status === 'active' && status !== 'active' && (paymentStatus !== 'paid' || endDate < today)) ||
    (next.paymentStatus === 'paid' && paymentStatus !== 'paid') ||
    next.endDate !== endDate || next.tier !== tier || next.pricePerMonth !== pricePerMonth
  ) {
    throw new HttpError(409, 'Membership activation, renewal, and plan changes require payment setup');
  }
  if (next.startDate !== startDate && next.startDate > endDate) {
    throw new HttpError(400, 'The membership must start on or before its end date');
  }
  return updated;
}

// PUT /api/members/:id - Update member details
router.put('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const actor = req.authUser!;
    if (!canAccessMember(req, id)) {
      return res.status(403).json({ success: false, error: 'You are not authorized to update this member' });
    }
    const ctx = tenantContext(req);
    const { members } = repositories();
    const current = await members.findById(ctx, id);

    if (!current) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }

    const updatedDocument = actor.role === 'member' ? selfServiceEdit(req, current) : staffEdit(req, current);
    await members.save(ctx, updatedDocument);
    const refreshed = (await members.findById(ctx, id))!;

    res.json({ success: true, data: memberForViewer(actor.role, refreshed) });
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
    const current = await repositories().members.findById(ctx, id);
    if (!current) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    if (hasStudioAccess(current)) {
      return res.status(409).json({ success: false, error: 'Membership is already active and paid' });
    }
    if (current.duplicateReview?.status === 'review_required') {
      return res.status(409).json({ success: false, error: 'Complete the possible-duplicate review before activating this member' });
    }
    const confirmedAt = new Date().toISOString();
    const today = confirmedAt.slice(0, 10);
    const endDate = current.membership.endDate >= today
      ? current.membership.endDate
      : addMembershipMonths(today, 1);
    const updated: Member = {
      ...current,
      membership: {
        ...current.membership,
        status: 'active',
        paymentStatus: 'paid',
        endDate,
        autoRenew: false,
        lastOfflinePaymentConfirmation: { confirmedAt, confirmedBy: req.authUser!.id }
      }
    };
    await repositories().members.save(ctx, updated);
    // A referral converts when the member it brought is first activated.
    await settleReferral(ctx, repositories(), id);
    await updateEnrollmentPayment(ctx, id, req.authUser!.id, confirmedAt, 'ACTIVE');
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
    const current = await repositories().members.findById(ctx, id);
    if (!current) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    if (current.membership.status === 'pending') {
      return res.status(409).json({ success: false, error: 'Activate the pending enrollment before renewing it' });
    }
    const today = new Date().toISOString().slice(0, 10);
    const baseDate = current.membership.endDate > today ? current.membership.endDate : today;
    const endDate = addMembershipMonths(baseDate, months);
    const confirmedAt = new Date().toISOString();
    const updated: Member = {
      ...current,
      membership: {
        ...current.membership,
        status: 'active',
        paymentStatus: 'paid',
        endDate,
        autoRenew: false,
        lastOfflinePaymentConfirmation: { confirmedAt, confirmedBy: req.authUser!.id, renewalMonths: months }
      }
    };
    await repositories().members.save(ctx, updated);
    await updateEnrollmentPayment(ctx, id, req.authUser!.id, confirmedAt, 'RENEWED', months);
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
    const { members } = repositories();
    const current = await members.findById(ctx, id);

    if (!current) {
      return res.status(404).json({ success: false, error: `Member ${id} not found` });
    }
    if (!hasStudioAccess(current)) {
      return res.status(403).json({ success: false, error: 'Membership must be active and paid before studio access is granted' });
    }

    const updatedDocument = recordCheckIn(current, readBody(req, checkInSchema).activity || 'Staff-recorded studio access');

    await members.save(ctx, updatedDocument);
    await awardCheckIn(ctx, repositories(), id);
    const refreshed = await members.findById(ctx, id);

    res.json({
      success: true,
      message: `Access recorded! Streak is now ${updatedDocument.attendanceStreak} days`,
      data: refreshed
    });
  } catch (error) {
    respondToError(req, res, error, 'Check-in could not be recorded');
  }
});

export default router;
