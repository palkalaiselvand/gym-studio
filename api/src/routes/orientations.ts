// Orientations: a member asks for a time and staff confirm or decline it, or a member books one of the times
// trainers offer (slots), which is confirmed at once. Times are the studio's local times: a free request is checked
// against the main location's clock, a slot against its own location's.
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { clock, localMinute, studioTimeZone } from '../application/clock.js';
import { DuplicateKeyError, repositories, unitOfWork, type OrientationSlotRecord, type Repositories } from '../application/persistence.js';
import { DEFAULT_TIME_ZONE } from '../application/studio.js';
import type { TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import type { OrientationRequest, OrientationSlot } from '../types.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import {
  orientationBookingSchema, orientationSchema, orientationSlotSchema, orientationStatusSchema, PREFERRED_MESSAGE, SLOT_TIME_MESSAGE
} from '../http/schemas.js';

const router = Router();
const isStaff = requireRoles('admin', 'staff');

/** The slots that have not started yet at their location, soonest first, with whoever booked each. */
async function slotViews(ctx: TenantContext, repos: Repositories, { upcomingOnly }: { upcomingOnly: boolean }): Promise<OrientationSlot[]> {
  const locations = new Map((await repos.locations.list(ctx)).map((location) => [location.id, location]));
  const booked = new Map((await repos.orientationRequests.list(ctx))
    .filter((request) => request.status === 'confirmed' && request.slotId !== undefined)
    .map((request) => [request.slotId!, request]));
  const now = clock.now();
  return (await repos.orientationSlots.list(ctx))
    .filter((slot) => !upcomingOnly || `${slot.date} ${slot.time}` > localMinute(now, locations.get(slot.locationId)?.timezone ?? DEFAULT_TIME_ZONE))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`) || a.id.localeCompare(b.id))
    .map(({ createdAt: _createdAt, createdBy: _createdBy, ...slot }) => {
      const request = booked.get(slot.id);
      return {
        ...slot,
        locationName: locations.get(slot.locationId)?.name ?? 'A removed location',
        booking: request ? { requestId: request.id, memberId: request.memberId, memberName: request.memberName } : null
      };
    });
}

/** The signed-in member's id; 403 for an account without a membership. */
function memberOf(req: Request): string {
  const memberId = req.authUser!.memberId;
  if (!memberId) throw new HttpError(403, 'Member account is not linked to a membership');
  return memberId;
}

// GET /api/orientations/slots - Staff: the times on offer from today on, with their bookings.
router.get('/slots', requireAuth, isStaff, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await slotViews(tenantContext(req), repositories(), { upcomingOnly: true }) });
  } catch (error) {
    respondToError(req, res, error, 'Orientation times could not be loaded');
  }
});

// POST /api/orientations/slots - Staff: offers a time with a trainer.
router.post('/slots', requireAuth, isStaff, async (req: Request, res: Response) => {
  try {
    const body = readBody(req, orientationSlotSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const locations = await repos.locations.list(ctx);
    const location = body.locationId === undefined ? locations[0] : locations.find((one) => one.id === body.locationId);
    if (!location) throw new HttpError(400, 'Choose one of the studio\'s locations');
    if (`${body.date} ${body.time}` <= localMinute(clock.now(), location.timezone)) throw new HttpError(400, SLOT_TIME_MESSAGE);
    const slot: OrientationSlotRecord = {
      id: `ORS-${randomUUID()}`, date: body.date, time: body.time, durationMinutes: body.durationMinutes, trainerName: body.trainerName,
      locationId: location.id, notes: body.notes, createdAt: clock.now().toISOString(), createdBy: req.authUser!.id
    };
    await repos.orientationSlots.insert(ctx, slot);
    const data = (await slotViews(ctx, repos, { upcomingOnly: false })).find((view) => view.id === slot.id);
    res.status(201).json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The orientation time could not be saved');
  }
});

// DELETE /api/orientations/slots/:id - Staff: withdraws a time; a booking of it is declined.
router.delete('/slots/:id', requireAuth, isStaff, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const ctx = tenantContext(req);
    await unitOfWork().run(ctx, async (repos) => {
      if (!await repos.orientationSlots.findById(ctx, id)) throw new HttpError(404, 'That orientation time was not found');
      const booking = (await repos.orientationRequests.list(ctx)).find((request) => request.slotId === id && request.status === 'confirmed');
      if (booking) await repos.orientationRequests.save(ctx, { ...booking, status: 'declined', updatedAt: clock.now().toISOString() });
      await repos.orientationSlots.delete(ctx, id);
    });
    res.json({ success: true, data: null });
  } catch (error) {
    respondToError(req, res, error, 'The orientation time could not be withdrawn');
  }
});

// GET /api/orientations/slots/open - Members: the times still free.
router.get('/slots/open', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const open = (await slotViews(tenantContext(req), repositories(), { upcomingOnly: true }))
      .filter((slot) => slot.booking === null)
      .map(({ booking: _booking, ...slot }) => slot);
    res.json({ success: true, data: open });
  } catch (error) {
    respondToError(req, res, error, 'Orientation times could not be loaded');
  }
});

// POST /api/orientations/slots/:id/book - Members: books a free time, confirmed at once.
router.post('/slots/:id/book', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = memberOf(req);
    const id = pathId(req);
    const { notes } = readBody(req, orientationBookingSchema);
    const ctx = tenantContext(req);
    const booked = await unitOfWork().run(ctx, async (repos) => {
      const member = (await repos.members.findById(ctx, memberId))!;
      const views = await slotViews(ctx, repos, { upcomingOnly: true });
      const slot = views.find((view) => view.id === id);
      if (!slot) throw new HttpError(404, 'That orientation time is no longer available');
      if (slot.booking) throw new HttpError(409, 'Someone has just booked that time. Choose another.');
      const mine = await repos.orientationRequests.listForMember(ctx, memberId);
      if (mine.some((request) => request.status === 'pending')) throw new HttpError(409, 'Cancel your pending orientation request first');
      if (views.some((view) => view.booking?.memberId === memberId)) {
        throw new HttpError(409, 'You already have an orientation booked');
      }
      const now = clock.now().toISOString();
      const request: OrientationRequest = {
        id: randomUUID(), memberId, memberName: member.name, memberEmail: member.email, preferredDate: slot.date, preferredTime: slot.time,
        notes, status: 'confirmed', createdAt: now, updatedAt: now, confirmedAt: now, slotId: slot.id, trainerName: slot.trainerName
      };
      await repos.orientationRequests.insert(ctx, request);
      return request;
    });
    res.status(201).json({ success: true, data: booked });
  } catch (error) {
    // Two members booking the same time at once: the second insert breaks the one-booking-per-slot index.
    if (error instanceof DuplicateKeyError) {
      res.status(409).json({ success: false, error: 'Someone has just booked that time. Choose another.' });
      return;
    }
    respondToError(req, res, error, 'The orientation time could not be booked');
  }
});

router.get('/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const requests = await repositories().orientationRequests.listForMember(tenantContext(req), memberId);
    requests.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return res.json({ success: true, data: requests });
  } catch (error) {
    respondToError(req, res, error, 'Orientation requests could not be loaded');
  }
});

router.post('/', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const { preferredDate, preferredTime, notes } = readBody(req, orientationSchema);
    const ctx = tenantContext(req);
    if (`${preferredDate} ${preferredTime}` <= localMinute(clock.now(), await studioTimeZone(ctx, repositories()))) {
      return res.status(400).json({ success: false, error: PREFERRED_MESSAGE });
    }
    const member = await repositories().members.findById(ctx, memberId);
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member profile was not found' });
    }

    // The unit of work keeps two simultaneous requests from both finding no pending request.
    const orientationRequest = await unitOfWork().run(ctx, async ({ orientationRequests }) => {
      const existing = await orientationRequests.findPendingForMember(ctx, memberId);
      if (existing) return null;
      const now = new Date().toISOString();
      const created: OrientationRequest = {
        id: randomUUID(),
        memberId,
        memberName: member.name,
        memberEmail: member.email,
        preferredDate,
        preferredTime,
        notes,
        status: 'pending',
        createdAt: now,
        updatedAt: now
      };
      await orientationRequests.insert(ctx, created);
      return created;
    });

    if (!orientationRequest) {
      return res.status(409).json({ success: false, error: 'You already have a pending orientation request' });
    }
    return res.status(201).json({ success: true, data: orientationRequest });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be saved');
  }
});

router.delete('/:id', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const id = pathId(req);
    const ctx = tenantContext(req);
    const result = await unitOfWork().run(ctx, async (repos) => {
      // A pending request, or a booked time that has not started yet.
      let existing = await repos.orientationRequests.findPending(ctx, id, memberId);
      if (!existing) {
        const upcoming = new Set((await slotViews(ctx, repos, { upcomingOnly: true })).map((view) => view.id));
        existing = (await repos.orientationRequests.listForMember(ctx, memberId))
          .find((request) => request.id === id && request.status === 'confirmed' && request.slotId !== undefined && upcoming.has(request.slotId)) ?? null;
      }
      if (!existing) return null;
      const updated: OrientationRequest = { ...existing, status: 'cancelled', updatedAt: new Date().toISOString() };
      await repos.orientationRequests.save(ctx, updated);
      return updated;
    });
    if (!result) {
      return res.status(404).json({ success: false, error: 'Pending orientation request was not found' });
    }
    return res.json({ success: true, data: result });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be cancelled');
  }
});

router.get('/', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const requests = await repositories().orientationRequests.list(tenantContext(req));
    requests.sort((left, right) =>
      Number(right.status === 'pending') - Number(left.status === 'pending') ||
      right.createdAt.localeCompare(left.createdAt)
    );
    return res.json({ success: true, data: requests });
  } catch (error) {
    respondToError(req, res, error, 'Orientation requests could not be loaded');
  }
});

router.patch('/:id/status', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const { status } = readBody(req, orientationStatusSchema);
    const ctx = tenantContext(req);
    const updated = await unitOfWork().run(ctx, async ({ orientationRequests }) => {
      const existing = await orientationRequests.findPending(ctx, id);
      if (!existing) return null;
      const now = new Date().toISOString();
      const request: OrientationRequest = {
        ...existing,
        status,
        updatedAt: now,
        ...(status === 'confirmed' ? { confirmedAt: now, confirmedBy: req.authUser!.id } : {})
      };
      await orientationRequests.save(ctx, request);
      return request;
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Pending orientation request was not found' });
    }
    return res.json({ success: true, data: updated });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be updated');
  }
});

export default router;
