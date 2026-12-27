// Recovery amenities, personal training, and the no-show policy: /api/offerings (#72, Pillar 2). Members book
// recovery slots and see their credits; staff keep the services, take attendance, grant credits for packages paid
// at the desk, and book sessions; admins set the policy. No payments are taken here (that is Phase 7).
import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { chosenLocation, locationView, type LocationView } from '../application/location-scope.js';
import {
  addDays, BOOKING_WINDOW_DAYS, bookingViews, countsAgainstCap, creditLots, instantOf, isLate, localDay, memberOfferings, policyOf, sessionViews,
  slotTimes, standing
} from '../application/offerings.js';
import { unitOfWork, type Repositories } from '../application/persistence.js';
import { minutesOf } from '../application/schedule.js';
import type { TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import {
  attendanceSchema, bookingSchema, creditGrantSchema, listQuery, policySchema, recoveryServiceSchema, sessionSchema, slotsQuery
} from '../http/offering-schemas.js';
import { pathId, readBody, readQuery } from '../http/request.js';
import { hasStudioAccess } from '../membership.js';
import type { LocationRecord } from '../application/persistence.js';
import type { PtCreditEntry, PtSession, RecoveryBooking, RecoveryService, RecoverySlot } from '../types.js';
import { studioToday } from '../application/clock.js';

const router = Router();
const isStaff = requireRoles('admin', 'staff', 'franchise-owner');
const canManage = requireRoles('admin', 'staff');

type Work<T> = (ctx: TenantContext, repos: Repositories, view: LocationView, req: Request) => Promise<T>;

/** A handler that does its work in one unit of work and answers with its result. */
function handle<T>(failure: string, work: Work<T>, { created = false, duplicate }: { created?: boolean; duplicate?: string } = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = tenantContext(req);
      const data = await unitOfWork().run(ctx, async (repos) => work(ctx, repos, await locationView(ctx, repos, req.authUser!), req));
      res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      respondToError(req, res, error, failure, duplicate);
    }
  };
}

/** The record, or a 404 when it is missing or at a location the account does not work at. */
function visible<T extends { locationId: string }>(record: T | null, view: LocationView, missing: string): T {
  if (!record || !view.allows(record.locationId)) throw new HttpError(404, missing);
  return record;
}

async function locationOf(ctx: TenantContext, repos: Repositories, id: string): Promise<LocationRecord> {
  return (await repos.locations.list(ctx)).find((location) => location.id === id)!;
}

/** The signed-in member's id. Only routes that require the member role call this, and every member account has one. */
const ownMemberId = (req: Request): string => req.authUser!.memberId!;

async function memberFor(ctx: TenantContext, repos: Repositories, id: string) {
  const member = await repos.members.findById(ctx, id);
  if (!member) throw new HttpError(404, `Member ${id} not found`);
  return member;
}


router.get('/me', requireAuth, requireRoles('member'), handle('Your bookings could not be loaded', async (ctx, repos, _view, req) =>
  memberOfferings(ctx, repos, ownMemberId(req), await studioToday(ctx, repos))));

router.get('/members/:id', requireAuth, isStaff, handle('The member\'s bookings could not be loaded', async (ctx, repos, _view, req) => {
  const id = pathId(req);
  await memberFor(ctx, repos, id);
  return memberOfferings(ctx, repos, id, await studioToday(ctx, repos));
}));

// ---------------------------------------------------------------------------------------------------
// The policy

router.get('/policy', requireAuth, handle('The policy could not be loaded', (ctx, repos) => policyOf(ctx, repos)));

router.put('/policy', requireAuth, requireRoles('admin'), handle('The policy could not be saved', async (ctx, repos, _view, req) => {
  const policy = readBody(req, policySchema);
  await repos.settings.saveOfferingPolicy(ctx, policy);
  return policy;
}));

// ---------------------------------------------------------------------------------------------------
// Recovery amenities (Epic 2.4)

const SERVICE_MISSING = 'Recovery service not found';
const BOOKING_MISSING = 'Recovery booking not found';

/** Members see the services on offer at every location; staff see every service at their locations. */
router.get('/recovery', requireAuth, handle('The recovery services could not be loaded', async (ctx, repos, view, req) => {
  const services = view.visible(await repos.recoveryServices.list(ctx));
  const shown = req.authUser!.role === 'member' ? services.filter((service) => service.active) : services;
  return shown.sort((left, right) => left.name.localeCompare(right.name));
}));

router.post('/recovery', requireAuth, canManage, handle('The recovery service could not be added', async (ctx, repos, view, req) => {
  const { active: _new, locationId, ...details } = readBody(req, recoveryServiceSchema);
  const service: RecoveryService = {
    id: `RCV-${randomUUID()}`, locationId: await chosenLocation(ctx, repos, view, locationId), ...details, active: true, createdAt: new Date().toISOString()
  };
  await repos.recoveryServices.insert(ctx, service);
  return service;
}, { created: true }));

/** A service stays at its location. Bookings already made keep their slots. */
router.put('/recovery/:id', requireAuth, canManage, handle('The recovery service could not be saved', async (ctx, repos, view, req) => {
  const { active, locationId: _fixed, ...details } = readBody(req, recoveryServiceSchema);
  const current = visible(await repos.recoveryServices.findById(ctx, pathId(req)), view, SERVICE_MISSING);
  const service: RecoveryService = { ...current, ...details, active: active ?? current.active };
  await repos.recoveryServices.save(ctx, service);
  return service;
}));

/** A service members may use: active, and seen by the account. */
async function bookable(ctx: TenantContext, repos: Repositories, view: LocationView, id: string): Promise<RecoveryService> {
  const service = visible(await repos.recoveryServices.findById(ctx, id), view, SERVICE_MISSING);
  if (!service.active) throw new HttpError(404, SERVICE_MISSING);
  return service;
}

const taken = (booking: RecoveryBooking, service: RecoveryService, date: string, startTime: string): boolean =>
  booking.serviceId === service.id && booking.date === date && booking.startTime === startTime && booking.status !== 'cancelled';

router.get('/recovery/:id/slots', requireAuth, handle('The slots could not be loaded', async (ctx, repos, view, req): Promise<RecoverySlot[]> => {
  const service = await bookable(ctx, repos, view, pathId(req));
  const { date } = readQuery(req, slotsQuery);
  const bookings = await repos.recoveryBookings.list(ctx);
  return slotTimes(service).map((startTime) => ({
    startTime, free: service.units - bookings.filter((booking) => taken(booking, service, date, startTime)).length
  }));
}));

/**
 * Books the first free unit of a slot for the signed-in member. The database keeps each unit to one booking, so of
 * two members booking the last unit at once, one is refused.
 */
router.post('/recovery/:id/book', requireAuth, requireRoles('member'), handle('The slot could not be booked', async (ctx, repos, view, req) => {
  const memberId = ownMemberId(req);
  const service = await bookable(ctx, repos, view, pathId(req));
  const { date, startTime } = readBody(req, bookingSchema);
  const member = (await repos.members.findById(ctx, memberId))!;
  if (!hasStudioAccess(member, await studioToday(ctx, repos))) throw new HttpError(403, 'Your membership must be active and paid to book');
  if (!slotTimes(service).includes(startTime)) throw new HttpError(400, `${service.name} has no slot at ${startTime}`);
  const { timezone } = await locationOf(ctx, repos, service.locationId);
  const now = new Date();
  const today = localDay(now, timezone);
  if (instantOf(date, startTime, timezone) <= now) throw new HttpError(400, 'That slot has already started');
  if (date > addDays(today, BOOKING_WINDOW_DAYS)) throw new HttpError(400, `Slots can be booked up to ${BOOKING_WINDOW_DAYS} days ahead`);

  const [mine, sessions, all, policy] = await Promise.all([
    repos.recoveryBookings.listForMember(ctx, memberId), repos.ptSessions.listForMember(ctx, memberId), repos.recoveryBookings.list(ctx), policyOf(ctx, repos)
  ]);
  const { blockedUntil } = standing([...mine, ...sessions], policy, today);
  if (blockedUntil) throw new HttpError(403, `After missed or late-cancelled bookings, you can book again from ${blockedUntil}`);
  const cap = service.monthlyCaps[member.membership.tier];
  const used = mine.filter((booking) => countsAgainstCap(booking, service.id, date.slice(0, 7))).length;
  if (cap !== null && used >= cap) {
    throw new HttpError(409, cap === 0 ? `${service.name} is not included in the ${member.membership.tier} plan` : `Your plan includes ${cap} ${service.name} bookings a month, and you have used them`);
  }
  if (mine.some((booking) => booking.date === date && booking.startTime === startTime && booking.status === 'booked')) {
    throw new HttpError(409, 'You already have a booking at that time');
  }
  const units = new Set(all.filter((booking) => taken(booking, service, date, startTime)).map((booking) => booking.unit));
  const unit = Array.from({ length: service.units }, (_, index) => index + 1).find((candidate) => !units.has(candidate));
  if (unit === undefined) throw new HttpError(409, 'That slot is full');
  const booking: RecoveryBooking = {
    id: `RCB-${randomUUID()}`, serviceId: service.id, locationId: service.locationId, memberId, date, startTime, unit, status: 'booked',
    createdAt: now.toISOString()
  };
  await repos.recoveryBookings.insert(ctx, booking);
  return (await bookingViews(ctx, repos, [booking]))[0];
}, { created: true, duplicate: 'That slot was just taken. Choose another' }));

/** Staff see a day's bookings at their locations, today's by default. */
router.get('/recovery/bookings', requireAuth, isStaff, handle('The bookings could not be loaded', async (ctx, repos, view, req) => {
  const date = readQuery(req, listQuery).date ?? await studioToday(ctx, repos);
  const bookings = view.visible(await repos.recoveryBookings.list(ctx)).filter((booking) => booking.date === date);
  return (await bookingViews(ctx, repos, bookings)).sort((left, right) => left.startTime.localeCompare(right.startTime) || left.unit - right.unit);
}));

/** A booking the account may change: a member's own, or one at a staff account's locations. */
async function bookingFor(ctx: TenantContext, repos: Repositories, view: LocationView, req: Request): Promise<RecoveryBooking> {
  const booking = visible(await repos.recoveryBookings.findById(ctx, pathId(req)), view, BOOKING_MISSING);
  if (req.authUser!.role === 'member' && booking.memberId !== req.authUser!.memberId) throw new HttpError(404, BOOKING_MISSING);
  return booking;
}

/** Cancelling inside the cutoff still frees the slot, but counts as a strike. */
router.post('/recovery/bookings/:id/cancel', requireAuth, requireRoles('admin', 'staff', 'member'), handle('The booking could not be cancelled', async (ctx, repos, view, req) => {
  const booking = await bookingFor(ctx, repos, view, req);
  if (booking.status !== 'booked') throw new HttpError(409, `The booking is already ${booking.status}`);
  const now = new Date();
  const startsAt = instantOf(booking.date, booking.startTime, (await locationOf(ctx, repos, booking.locationId)).timezone);
  if (startsAt <= now) throw new HttpError(409, 'The booking has already started. Staff mark it attended or missed');
  const cancelled: RecoveryBooking = { ...booking, status: 'cancelled', ...(isLate(startsAt, now, await policyOf(ctx, repos)) && { lateCancellation: true }) };
  await repos.recoveryBookings.save(ctx, cancelled);
  return (await bookingViews(ctx, repos, [cancelled]))[0];
}));

router.patch('/recovery/bookings/:id', requireAuth, canManage, handle('The attendance could not be recorded', async (ctx, repos, view, req) => {
  const booking = await bookingFor(ctx, repos, view, req);
  const { status } = readBody(req, attendanceSchema);
  if (booking.status === 'cancelled') throw new HttpError(409, 'The booking was cancelled');
  if (booking.date > localDay(new Date(), (await locationOf(ctx, repos, booking.locationId)).timezone)) throw new HttpError(409, 'The booking has not happened yet');
  const marked: RecoveryBooking = { ...booking, status };
  await repos.recoveryBookings.save(ctx, marked);
  return (await bookingViews(ctx, repos, [marked]))[0];
}));

// ---------------------------------------------------------------------------------------------------
// Personal training (Epic 2.5 item 3)

const SESSION_MISSING = 'Personal-training session not found';

/** Credits for a package the member paid for at the desk. They end `expiresInDays` from today, or never. */
router.post('/pt/credits', requireAuth, canManage, handle('The credits could not be added', async (ctx, repos, _view, req) => {
  const { memberId, credits, expiresInDays, note } = readBody(req, creditGrantSchema);
  await memberFor(ctx, repos, memberId);
  const at = new Date().toISOString();
  const entry: PtCreditEntry = {
    id: `PTC-${randomUUID()}`, memberId, credits, reason: 'package', expiresOn: expiresInDays === null ? null : addDays(at.slice(0, 10), expiresInDays),
    at, by: req.authUser!.email, note
  };
  await repos.ptCreditEntries.insert(ctx, entry);
  return memberOfferings(ctx, repos, memberId, at.slice(0, 10));
}, { created: true }));

const overlapsSession = (left: Pick<PtSession, 'date' | 'startTime' | 'durationMinutes'>, right: PtSession): boolean =>
  left.date === right.date && minutesOf(left.startTime) < minutesOf(right.startTime) + right.durationMinutes &&
  minutesOf(right.startTime) < minutesOf(left.startTime) + left.durationMinutes;

/** Books a session for a member, using one credit of the lot that ends soonest but still on the session's day. */
router.post('/pt/sessions', requireAuth, canManage, handle('The session could not be booked', async (ctx, repos, view, req) => {
  const details = readBody(req, sessionSchema);
  const member = await memberFor(ctx, repos, details.memberId);
  if (!hasStudioAccess(member, await studioToday(ctx, repos))) throw new HttpError(409, 'The membership must be active and paid to book a session');
  const instructor = await repos.instructors.findById(ctx, details.instructorId);
  if (!instructor?.active) throw new HttpError(400, 'Choose an instructor who is teaching');
  const locationId = await chosenLocation(ctx, repos, view, details.locationId);
  if (instantOf(details.date, details.startTime, (await locationOf(ctx, repos, locationId)).timezone) <= new Date()) {
    throw new HttpError(400, 'Choose a time that has not started');
  }
  const booked = (await repos.ptSessions.list(ctx)).filter((session) => session.status === 'booked');
  if (booked.some((session) => session.instructorId === instructor.id && overlapsSession(details, session))) {
    throw new HttpError(409, `${instructor.name} has another session at that time`);
  }
  const [lot] = creditLots(await repos.ptCreditEntries.listForMember(ctx, member.id), details.date);
  if (!lot) throw new HttpError(409, `${member.name} has no personal-training credits to use on ${details.date}`);
  const at = new Date().toISOString();
  const session: PtSession = {
    id: `PTS-${randomUUID()}`, memberId: member.id, instructorId: instructor.id, locationId, date: details.date, startTime: details.startTime,
    durationMinutes: details.durationMinutes, status: 'booked', creditExpiresOn: lot.expiresOn, createdAt: at
  };
  await repos.ptSessions.insert(ctx, session);
  await repos.ptCreditEntries.insert(ctx, {
    id: `PTC-${randomUUID()}`, memberId: member.id, credits: -1, reason: 'session', expiresOn: lot.expiresOn, at, by: req.authUser!.email,
    note: `Session on ${details.date} at ${details.startTime} with ${instructor.name}`
  });
  return (await sessionViews(ctx, repos, [session]))[0];
}, { created: true }));

/** Staff see the sessions at their locations: one day's, or from today on. */
router.get('/pt/sessions', requireAuth, isStaff, handle('The sessions could not be loaded', async (ctx, repos, view, req) => {
  const { date } = readQuery(req, listQuery);
  const today = await studioToday(ctx, repos);
  const sessions = view.visible(await repos.ptSessions.list(ctx)).filter((session) => (date ? session.date === date : session.date >= today));
  return (await sessionViews(ctx, repos, sessions)).sort((left, right) => left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime));
}));

/** Cancelling before the cutoff gives the credit back; inside it, the credit stays used and it counts as a strike. */
router.post('/pt/sessions/:id/cancel', requireAuth, canManage, handle('The session could not be cancelled', async (ctx, repos, view, req) => {
  const session = visible(await repos.ptSessions.findById(ctx, pathId(req)), view, SESSION_MISSING);
  if (session.status !== 'booked') throw new HttpError(409, `The session is already ${session.status}`);
  const now = new Date();
  const startsAt = instantOf(session.date, session.startTime, (await locationOf(ctx, repos, session.locationId)).timezone);
  if (startsAt <= now) throw new HttpError(409, 'The session has already started. Mark it attended or missed');
  const late = isLate(startsAt, now, await policyOf(ctx, repos));
  const cancelled: PtSession = { ...session, status: 'cancelled', ...(late && { lateCancellation: true }) };
  await repos.ptSessions.save(ctx, cancelled);
  if (!late) {
    await repos.ptCreditEntries.insert(ctx, {
      id: `PTC-${randomUUID()}`, memberId: session.memberId, credits: 1, reason: 'refund', expiresOn: session.creditExpiresOn, at: now.toISOString(),
      by: req.authUser!.email, note: `Session on ${session.date} at ${session.startTime} cancelled`
    });
  }
  return (await sessionViews(ctx, repos, [cancelled]))[0];
}));

router.patch('/pt/sessions/:id', requireAuth, canManage, handle('The attendance could not be recorded', async (ctx, repos, view, req) => {
  const session = visible(await repos.ptSessions.findById(ctx, pathId(req)), view, SESSION_MISSING);
  const { status } = readBody(req, attendanceSchema);
  if (session.status === 'cancelled') throw new HttpError(409, 'The session was cancelled');
  if (session.date > localDay(new Date(), (await locationOf(ctx, repos, session.locationId)).timezone)) throw new HttpError(409, 'The session has not happened yet');
  const marked: PtSession = { ...session, status };
  await repos.ptSessions.save(ctx, marked);
  return (await sessionViews(ctx, repos, [marked]))[0];
}));

export default router;
