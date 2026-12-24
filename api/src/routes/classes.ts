import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { hasStudioAccess } from '../membership.js';
import { repositories, reservationKey, unitOfWork, type ClassBooking, type Repositories } from '../application/persistence.js';
import { renumberWaitlist } from '../application/waitlist.js';
import type { TenantContext } from '../application/tenancy.js';
import type { ClassWaitlistEntry } from '../types.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { requirePlanFeature } from '../plan-feature.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readQuery } from '../http/request.js';
import { classListQuery } from '../http/schemas.js';

const router = Router();
const ALREADY_BOOKED = 'You already have a reservation for this class';
const ALREADY_WAITING = 'You are already on the waitlist for this class';

/** Books the next waiting member into a freed spot. Runs inside the cancellation's unit of work. */
async function promoteNextWaitlistedMember(ctx: TenantContext, repos: Repositories, classId: string): Promise<string | null> {
  const { classBookings, classWaitlist, classes } = repos;
  const [next] = await classWaitlist.listWaiting(ctx, classId);
  if (!next) {
    return null;
  }

  // The waiting member exists: deleting a member removes its waitlist entries (a foreign key guarantees it).
  if (await classBookings.findForMember(ctx, next.memberId, classId)) {
    await classWaitlist.markCancelled(ctx, next.id, new Date().toISOString());
    return null;
  }

  // No spot left (it was taken again): the member keeps waiting.
  if (!await classes.reserveSpot(ctx, classId)) {
    return null;
  }

  await classBookings.insert(ctx, {
    id: randomUUID(),
    bookingKey: reservationKey(next.memberId, classId),
    classId,
    memberId: next.memberId,
    cancellationStarted: false,
    createdAt: new Date().toISOString()
  });
  await classWaitlist.markPromoted(ctx, next.id, new Date().toISOString());
  await renumberWaitlist(ctx, repos, classId);

  return next.memberId;
}

// GET /api/classes - List all classes
export async function listClasses(req: Request, res: Response) {
  try {
    const { category } = readQuery(req, classListQuery);
    const filter = category && category !== 'ALL' ? { category } : undefined;

    const classes = await repositories().classes.list(tenantContext(req), filter);
    res.json({ success: true, count: classes.length, data: classes });
  } catch (error) {
    respondToError(req, res, error, 'Classes could not be loaded');
  }
}

router.get('/', listClasses);

router.get('/bookings/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const bookings = await repositories().classBookings.listForMember(tenantContext(req), req.authUser!.memberId!);
    res.json({ success: true, data: bookings.map((booking) => booking.classId) });
  } catch (error) {
    respondToError(req, res, error, 'Class bookings could not be loaded');
  }
});

router.get('/waitlist/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const waitlist = await repositories().classWaitlist.listWaitingForMember(tenantContext(req), req.authUser!.memberId!);
    res.json({ success: true, data: waitlist.map((entry) => entry.classId) });
  } catch (error) {
    respondToError(req, res, error, 'Class waitlist could not be loaded');
  }
});

// Staff only: it names the waiting members. Members read their own entries from /waitlist/me.
router.get('/:id/waitlist', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const repos = repositories();
    const classRow = await repos.classes.findById(ctx, id);
    if (!classRow) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }

    const entries = await repos.classWaitlist.listWaiting(ctx, id);
    const members = await repos.members.findByIds(ctx, entries.map((entry) => entry.memberId));
    const memberLookup = new Map(members.map((member) => [member.id, member.name]));

    res.json({
      success: true,
      data: entries
        .map((entry) => ({
          ...entry,
          memberName: memberLookup.get(entry.memberId) || 'Member'
        }))
    });
  } catch (error) {
    respondToError(req, res, error, 'Class waitlist could not be loaded');
  }
});

router.post('/:id/waitlist', requireAuth, requireRoles('member'), requirePlanFeature('class-booking'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const repos = repositories();
    const cls = await repos.classes.findById(ctx, id);
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }

    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    const member = await repos.members.findById(ctx, memberId);
    if (!member || !hasStudioAccess(member)) {
      return res.status(403).json({ success: false, error: 'Membership must be active and paid before joining a waitlist' });
    }

    // One unit of work, so the checks still hold when the entry is stored and two members joining at
    // once get different positions.
    const position = await unitOfWork().run(ctx, async (tx) => {
      if (await tx.classBookings.findForMember(ctx, memberId, id)) {
        throw new HttpError(409, ALREADY_BOOKED);
      }
      // An entry that was cancelled or promoted does not keep the member from joining again.
      if ((await tx.classWaitlist.findForMember(ctx, memberId, id))?.status === 'waiting') {
        throw new HttpError(409, ALREADY_WAITING);
      }
      if ((await tx.classes.findById(ctx, id))!.spotsLeft > 0) {
        throw new HttpError(409, 'This class still has open spots. Please book directly instead of joining the waitlist.');
      }

      const entries = await tx.classWaitlist.listWaiting(ctx, id);
      const waitlistEntry: ClassWaitlistEntry = {
        id: randomUUID(),
        classId: id,
        memberId,
        waitlistKey: reservationKey(memberId, id),
        status: 'waiting',
        position: entries.length + 1,
        createdAt: new Date().toISOString()
      };
      await tx.classWaitlist.insert(ctx, waitlistEntry);
      return waitlistEntry.position;
    });

    res.json({
      success: true,
      message: `You joined the waitlist for ${cls.name}`,
      data: { classId: id, position }
    });
  } catch (error) {
    respondToError(req, res, error, 'Class waitlist could not be updated', ALREADY_WAITING);
  }
});

router.delete('/:id/waitlist', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    const ctx = tenantContext(req);
    // One unit of work: leaving and renumbering the members behind are stored together or not at all.
    await unitOfWork().run(ctx, async (tx) => {
      const waitlistEntry = await tx.classWaitlist.findForMember(ctx, memberId, id);
      if (waitlistEntry?.status !== 'waiting') {
        throw new HttpError(404, 'You are not on the waitlist for this class');
      }
      await tx.classWaitlist.markCancelled(ctx, waitlistEntry.id, new Date().toISOString());
      await renumberWaitlist(ctx, tx, id);
    });

    res.json({ success: true, message: 'You left the class waitlist' });
  } catch (error) {
    respondToError(req, res, error, 'Class waitlist could not be updated');
  }
});

// POST /api/classes/:id/book - Reserve spot in a class
router.post('/:id/book', requireAuth, requireRoles('member'), requirePlanFeature('class-booking'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const repos = repositories();
    const cls = await repos.classes.findById(ctx, id);
    const actor = req.authUser!;
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }
    const member = actor.memberId ? await repos.members.findById(ctx, actor.memberId) : null;
    if (!member || !hasStudioAccess(member)) {
      return res.status(403).json({ success: false, error: 'Membership must be active and paid before booking classes' });
    }
    if (member.healthScreening?.physicianClearanceRequired && ['High', 'Extreme'].includes(cls.intensity)) {
      return res.status(403).json({ success: false, error: 'Physician clearance is required before booking high-intensity classes' });
    }

    // One unit of work: the booking and the spot it takes are stored together or not at all.
    const { booking, refreshed } = await unitOfWork().run(ctx, async (tx) => {
      if (await tx.classBookings.findForMember(ctx, member.id, id)) {
        throw new HttpError(409, ALREADY_BOOKED);
      }
      const booking: ClassBooking = {
        id: randomUUID(),
        bookingKey: reservationKey(member.id, id),
        classId: id,
        memberId: member.id,
        cancellationStarted: false,
        createdAt: new Date().toISOString()
      };
      await tx.classBookings.insert(ctx, booking);
      if (!await tx.classes.reserveSpot(ctx, id)) {
        throw new HttpError(409, 'Class is completely booked');
      }
      return { booking, refreshed: await tx.classes.findById(ctx, id) };
    });

    res.json({
      success: true,
      message: `Spot booked in ${cls.name}`,
      data: { class: refreshed, booking }
    });
  } catch (error) {
    respondToError(req, res, error, 'Class reservation could not be saved', ALREADY_BOOKED);
  }
});

// POST /api/classes/:id/cancel - Cancel reservation in a class
router.post('/:id/cancel', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    const cls = await repositories().classes.findById(ctx, id);
    if (!cls) {
      return res.status(404).json({ success: false, error: `Class ${id} not found` });
    }
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }

    // One unit of work: the cancellation, the spot it frees, and the waitlist promotion into that spot are
    // stored together or not at all.
    const { refreshed, promotedMemberId } = await unitOfWork().run(ctx, async (tx) => {
      const booking = await tx.classBookings.findForMember(ctx, memberId, id);
      if (!booking) {
        throw new HttpError(404, 'Class reservation was not found');
      }
      if (!await tx.classBookings.claimCancellation(ctx, booking.id)) {
        throw new HttpError(409, 'This class reservation is already being cancelled');
      }
      if (!await tx.classes.releaseSpot(ctx, id)) {
        throw new HttpError(409, 'Class capacity is already restored; contact studio staff');
      }
      await tx.classBookings.delete(ctx, booking.id);
      const refreshed = await tx.classes.findById(ctx, id);
      return { refreshed, promotedMemberId: await promoteNextWaitlistedMember(ctx, tx, id) };
    });

    res.json({
      success: true,
      message: `Reservation cancelled for ${cls.name}`,
      data: { class: refreshed, promotedMemberId }
    });
  } catch (error) {
    respondToError(req, res, error, 'Class reservation could not be cancelled');
  }
});

export default router;
