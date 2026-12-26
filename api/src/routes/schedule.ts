// Planning classes, for staff: /api/schedule. Admins and staff change the plan; franchise owners read it. Members
// and visitors read the active classes from /api/classes.
//
// Every change runs in one unit of work, so its checks (spots taken, an instructor's other classes) still hold when it
// is stored. That a room is free is guaranteed by the database as well; the check here only names the other class.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Router, type Request, type Response } from 'express';
import { repositories, RoomConflictError, unitOfWork, type Repositories } from '../application/persistence.js';
import {
  clashOn, instructorClash, isActive, newInstructor, newRoom, roomClash, timeText, TO_BE_ANNOUNCED, upcoming, weekdayOf
} from '../application/schedule.js';
import { locationView, type LocationView } from '../application/location-scope.js';
import type { TenantContext } from '../application/tenancy.js';
import { fillOpenSpots } from '../application/waitlist.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import {
  classSchema, classStatusSchema, instructorSchema, newInstructorSchema, newRoomSchema, newSubstitutionSchema, roomSchema, substitutionSchema
} from '../http/schedule-schemas.js';
import type { ClassDetails, ClassPlan, ClassSubstitution, StudioClass, SubstitutionStatus } from '../types.js';

const router = Router();
const canManage = requireRoles('admin', 'staff');

type Work<T> = (ctx: TenantContext, repos: Repositories, req: Request) => Promise<T>;

/** A handler that makes one change to the plan in a unit of work and answers with its result. */
function change<T>(failure: string, work: Work<T>, { created = false, duplicate }: { created?: boolean; duplicate?: string } = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = tenantContext(req);
      const data = await unitOfWork().run(ctx, (repos) => work(ctx, repos, req));
      res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      const refused = error instanceof RoomConflictError ? new HttpError(409, 'Another class uses the room at that time') : error;
      respondToError(req, res, refused, failure, duplicate);
    }
  };
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** The record, or a 404 that names what is missing. */
function found<T>(record: T | null, label: string, id: string): T {
  if (!record) throw new HttpError(404, `${label} ${id} not found`);
  return record;
}

router.get('/', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [allClasses, rooms, instructors, substitutions, locations, view] = await Promise.all([
      repos.classes.list(ctx), repos.rooms.list(ctx), repos.instructors.list(ctx), repos.classSubstitutions.list(ctx), repos.locations.list(ctx),
      locationView(ctx, repos, req.authUser!)
    ]);
    // Staff assigned to some locations plan only theirs (#76). Instructors teach anywhere.
    const classes = view.visible(allClasses);
    const shown = new Set(classes.map((cls) => cls.id));
    const plan: ClassPlan = {
      classes,
      rooms: view.visible(rooms),
      instructors,
      substitutions: substitutions.filter((request) => shown.has(request.classId)),
      locations: locations.filter((location) => view.allows(location.id)).map(({ id, name }) => ({ id, name }))
    };
    res.json({ success: true, data: plan });
  } catch (error) {
    respondToError(req, res, error, 'The class schedule could not be loaded');
  }
});

// ---------------------------------------------------------------------------------------------------
// Classes

/** The account's location with this id, or the first of its locations: the main one for an account that has all. */
async function locationOf(ctx: TenantContext, repos: Repositories, view: LocationView, id: string | undefined): Promise<string> {
  const locations = (await repos.locations.list(ctx)).filter((candidate) => view.allows(candidate.id));
  const location = id === undefined ? locations[0] : locations.find((candidate) => candidate.id === id);
  if (!location) throw new HttpError(400, 'Choose one of the studio\'s locations');
  return location.id;
}

/** The account's view of the tenant's locations. */
const viewOf = (ctx: TenantContext, repos: Repositories, req: Request): Promise<LocationView> => locationView(ctx, repos, req.authUser!);

/** The class, or a 404 when it is missing or at a location the account does not work at. */
async function classFor(ctx: TenantContext, repos: Repositories, view: LocationView, id: string): Promise<StudioClass> {
  const cls = await repos.classes.findById(ctx, id);
  return found(cls && view.allows(cls.locationId) ? cls : null, 'Class', id);
}

/**
 * The class staff described. `current` is the stored class on an edit. Its trainer and room text, which came from
 * before the roster and the room list, stays while nobody is chosen instead.
 */
async function describedClass(
  ctx: TenantContext, repos: Repositories, view: LocationView, details: ClassDetails, current?: StudioClass
): Promise<StudioClass> {
  const locationId = await locationOf(ctx, repos, view, details.locationId ?? current?.locationId);
  const { name, category, intensity, days, startTime, durationMinutes, capacity, instructorId, roomId } = details;
  const instructor = instructorId === null ? null : await repos.instructors.findById(ctx, instructorId);
  if (instructorId !== null && !instructor) throw new HttpError(400, 'Choose an instructor from the roster');
  const room = roomId === null ? null : await repos.rooms.findById(ctx, roomId);
  if (roomId !== null && room?.locationId !== locationId) throw new HttpError(400, 'Choose one of the location\'s rooms');

  // Everyone who holds a spot keeps it.
  const taken = current ? current.capacity - current.spotsLeft : 0;
  if (capacity < taken) {
    throw new HttpError(409, `${taken} spots are taken, so the capacity cannot be lower than ${taken}`);
  }
  return {
    id: current?.id ?? `CLS-${randomUUID()}`,
    locationId,
    name,
    category,
    intensity,
    days,
    startTime,
    durationMinutes,
    ...timeText(startTime, durationMinutes),
    capacity,
    spotsLeft: capacity - taken,
    trainer: instructor?.name ?? (current && current.instructorId === undefined ? current.trainer : TO_BE_ANNOUNCED),
    room: room?.name ?? (current && current.roomId === undefined ? current.room : TO_BE_ANNOUNCED),
    ...(instructor && { instructorId: instructor.id }),
    ...(room && { roomId: room.id }),
    ...(current?.cancelledAt !== undefined && { cancelledAt: current.cancelledAt })
  };
}

const quote = (cls: StudioClass): string => `"${cls.name}" (${cls.days.join(', ')}, ${cls.time})`;

/** Refuses an active class whose room or instructor is not in use, or is taken at that time. */
async function checkResources(ctx: TenantContext, repos: Repositories, cls: StudioClass, checkInstructor: boolean): Promise<void> {
  if (!isActive(cls)) return;
  const classes = await repos.classes.list(ctx);
  if (cls.roomId !== undefined) {
    if (!(await repos.rooms.findById(ctx, cls.roomId))!.active) throw new HttpError(409, `${cls.room} is not in use`);
    const other = roomClash(cls, classes);
    if (other) throw new HttpError(409, `${cls.room} is taken at that time by ${quote(other)}`);
  }
  if (checkInstructor && cls.instructorId !== undefined) {
    if (!(await repos.instructors.findById(ctx, cls.instructorId))!.active) throw new HttpError(409, `${cls.trainer} is not teaching at the moment`);
    const clash = instructorClash(cls, cls.instructorId, classes, upcoming(await repos.classSubstitutions.list(ctx), today()));
    if (clash) {
      throw new HttpError(409, `${cls.trainer} already teaches ${quote(clash.other)} at that time${clash.date ? ` on ${clash.date}` : ''}`);
    }
  }
}

router.post('/classes', requireAuth, canManage, change('The class could not be created', async (ctx, repos, req) => {
  const cls = await describedClass(ctx, repos, await viewOf(ctx, repos, req), readBody(req, classSchema));
  await checkResources(ctx, repos, cls, true);
  await repos.classes.insertMany(ctx, [cls]);
  return cls;
}, { created: true }));

const teaching = ({ instructorId, days, startTime, durationMinutes }: StudioClass) => ({ instructorId, days, startTime, durationMinutes });

router.put('/classes/:id', requireAuth, canManage, change('The class could not be saved', async (ctx, repos, req) => {
  const id = pathId(req);
  const details = readBody(req, classSchema);
  const view = await viewOf(ctx, repos, req);
  const current = await classFor(ctx, repos, view, id);
  const cls = await describedClass(ctx, repos, view, details, current);
  const teachingChanges = !isDeepStrictEqual(teaching(current), teaching(cls));
  if (teachingChanges && upcoming(await repos.classSubstitutions.list(ctx), today()).some((request) => request.classId === id)) {
    throw new HttpError(409, 'Cancel this class\'s upcoming substitute requests before changing its instructor, days, or time');
  }
  // An instructor who already taught two classes at once before the roster existed does not block other edits.
  await checkResources(ctx, repos, cls, teachingChanges);
  await repos.classes.save(ctx, cls);
  // New spots go to the members who wait for them.
  await fillOpenSpots(ctx, repos, id);
  return repos.classes.findById(ctx, id);
}));

/**
 * Cancelling a class keeps its bookings and waitlist: members see that it is cancelled, nobody can book or be moved
 * up, its room and instructor are free, and its coming substitute requests end. Restoring it needs both to be free
 * again, and everyone still holds their place.
 */
router.patch('/classes/:id/status', requireAuth, canManage, change('The class status could not be changed', async (ctx, repos, req) => {
  const id = pathId(req);
  const { status } = readBody(req, classStatusSchema);
  const current = await classFor(ctx, repos, await viewOf(ctx, repos, req), id);
  if (isActive(current) === (status === 'active')) throw new HttpError(409, `The class is already ${status}`);

  if (status === 'cancelled') {
    await repos.classes.save(ctx, { ...current, cancelledAt: new Date().toISOString() });
    for (const request of upcoming(await repos.classSubstitutions.list(ctx), today())) {
      if (request.classId === id) await repos.classSubstitutions.save(ctx, step(request, 'cancelled', req));
    }
  } else {
    const { cancelledAt: _removed, ...restored } = current;
    await checkResources(ctx, repos, restored, true);
    await repos.classes.save(ctx, restored);
    await fillOpenSpots(ctx, repos, id);
  }
  return repos.classes.findById(ctx, id);
}));

/** Copies a renamed room or instructor's name to the classes that show it. */
async function renameOnClasses(ctx: TenantContext, repos: Repositories, ofRecord: (cls: StudioClass) => boolean, text: Partial<StudioClass>): Promise<void> {
  for (const cls of await repos.classes.list(ctx)) {
    if (ofRecord(cls)) await repos.classes.save(ctx, { ...cls, ...text });
  }
}

// ---------------------------------------------------------------------------------------------------
// Rooms

const ROOM_NAME_TAKEN = 'The location already has a room with that name';

router.post('/rooms', requireAuth, canManage, change('The room could not be added', async (ctx, repos, req) => {
  const { name, locationId } = readBody(req, newRoomSchema);
  const room = newRoom(name, await locationOf(ctx, repos, await viewOf(ctx, repos, req), locationId));
  await repos.rooms.insertMany(ctx, [room]);
  return room;
}, { created: true, duplicate: ROOM_NAME_TAKEN }));

router.put('/rooms/:id', requireAuth, canManage, change('The room could not be saved', async (ctx, repos, req) => {
  const id = pathId(req);
  const { name, active } = readBody(req, roomSchema);
  const view = await viewOf(ctx, repos, req);
  const stored = await repos.rooms.findById(ctx, id);
  const room = { ...found(stored && view.allows(stored.locationId) ? stored : null, 'Room', id), name, active };
  const user = active ? undefined : (await repos.classes.list(ctx)).find((cls) => cls.roomId === id && isActive(cls));
  if (user) throw new HttpError(409, `${quote(user)} uses this room. Move or cancel the class first`);
  await repos.rooms.save(ctx, room);
  await renameOnClasses(ctx, repos, (cls) => cls.roomId === id, { room: name });
  return room;
}, { duplicate: ROOM_NAME_TAKEN }));

// ---------------------------------------------------------------------------------------------------
// Instructors

router.post('/instructors', requireAuth, canManage, change('The instructor could not be added', async (ctx, repos, req) => {
  const { name, specialties } = readBody(req, newInstructorSchema);
  const instructor = newInstructor(name, specialties);
  await repos.instructors.insertMany(ctx, [instructor]);
  return instructor;
}, { created: true }));

router.put('/instructors/:id', requireAuth, canManage, change('The instructor could not be saved', async (ctx, repos, req) => {
  const id = pathId(req);
  const { name, specialties, active } = readBody(req, instructorSchema);
  const instructor = { ...found(await repos.instructors.findById(ctx, id), 'Instructor', id), name, specialties, active };
  if (!active) {
    const taught = (await repos.classes.list(ctx)).find((cls) => cls.instructorId === id && isActive(cls));
    if (taught) throw new HttpError(409, `They teach ${quote(taught)}. Give the class to someone else first`);
    const covered = upcoming(await repos.classSubstitutions.list(ctx), today()).find((request) => request.substituteId === id);
    if (covered) throw new HttpError(409, `They are the substitute for a class on ${covered.date}. Reopen that request first`);
  }
  await repos.instructors.save(ctx, instructor);
  await renameOnClasses(ctx, repos, (cls) => cls.instructorId === id, { trainer: name });
  return instructor;
}));

// ---------------------------------------------------------------------------------------------------
// Substitutes

/** Which statuses a request can move to. A cancelled request is history; a new one can be made for the date. */
const NEXT: Record<SubstitutionStatus, readonly SubstitutionStatus[]> = {
  open: ['assigned', 'cancelled'],
  assigned: ['open', 'cancelled'],
  cancelled: []
};
const ACTIONS = { open: 'reopened', assigned: 'assigned', cancelled: 'cancelled' } as const;

/** The request in its next status, with the step added to its history. Reopening names the substitute who dropped out. */
function step(request: ClassSubstitution, status: SubstitutionStatus, req: Request, substituteId: string | null = null): ClassSubstitution {
  const named = status === 'open' ? request.substituteId : substituteId;
  return {
    ...request,
    status,
    substituteId: status === 'cancelled' ? request.substituteId : substituteId,
    history: [...request.history, {
      at: new Date().toISOString(), action: ACTIONS[status], by: req.authUser!.email, ...(named !== null && { substituteId: named })
    }]
  };
}

/** Refuses a substitute who is not on the active roster, is the class's own instructor, or teaches at that time. */
async function checkSubstitute(
  ctx: TenantContext, repos: Repositories, cls: StudioClass, date: string, substituteId: string | undefined, others: ClassSubstitution[]
): Promise<string> {
  const substitute = substituteId === undefined ? null : await repos.instructors.findById(ctx, substituteId);
  if (!substitute) throw new HttpError(400, 'Choose an instructor from the roster');
  if (!substitute.active) throw new HttpError(409, `${substitute.name} is not teaching at the moment`);
  if (substitute.id === cls.instructorId) throw new HttpError(409, `${substitute.name} is the class's own instructor`);
  const other = clashOn(date, cls, substitute.id, await repos.classes.list(ctx), others);
  if (other) throw new HttpError(409, `${substitute.name} already teaches ${quote(other)} at that time on ${date}`);
  return substitute.id;
}

router.post('/substitutions', requireAuth, canManage, change('The substitute request could not be saved', async (ctx, repos, req) => {
  const { classId, date, substituteId } = readBody(req, newSubstitutionSchema);
  const cls = await classFor(ctx, repos, await viewOf(ctx, repos, req), classId);
  if (!isActive(cls)) throw new HttpError(409, 'The class is cancelled');
  if (cls.instructorId === undefined) throw new HttpError(409, 'The class has no instructor to stand in for. Give it one instead');
  if (!cls.days.includes(weekdayOf(date))) throw new HttpError(400, `The class does not meet on ${date}. It meets on ${cls.days.join(', ')}`);

  const now = new Date().toISOString();
  let request: ClassSubstitution = {
    id: `SUB-${randomUUID()}`, classId, date, instructorId: cls.instructorId, substituteId: null, status: 'open', createdAt: now,
    history: [{ at: now, action: 'requested', by: req.authUser!.email }]
  };
  if (substituteId !== undefined) {
    const live = upcoming(await repos.classSubstitutions.list(ctx), today());
    request = step(request, 'assigned', req, await checkSubstitute(ctx, repos, cls, date, substituteId, live));
  }
  await repos.classSubstitutions.insert(ctx, request);
  return request;
}, { created: true, duplicate: 'There is already a substitute request for this class and date' }));

router.patch('/substitutions/:id', requireAuth, canManage, change('The substitute request could not be changed', async (ctx, repos, req) => {
  const id = pathId(req);
  const { status, substituteId } = readBody(req, substitutionSchema);
  const stored = await repos.classSubstitutions.findById(ctx, id);
  const view = await viewOf(ctx, repos, req);
  const ofClass = stored && (await repos.classes.findById(ctx, stored.classId));
  const request = found(ofClass && view.allows(ofClass.locationId) ? stored : null, 'Substitute request', id);
  if (!NEXT[request.status].includes(status)) throw new HttpError(409, `A request that is ${request.status} cannot become ${status}`);
  if (request.date < today()) throw new HttpError(409, 'The date of this request has passed');

  // The class is active: cancelling it cancels its coming requests.
  const cls = ofClass!;
  const others = upcoming(await repos.classSubstitutions.list(ctx), today()).filter((other) => other.id !== id);
  let changed: ClassSubstitution;
  if (status === 'assigned') {
    changed = step(request, status, req, await checkSubstitute(ctx, repos, cls, request.date, substituteId, others));
  } else {
    if (status === 'cancelled') {
      // The class goes back to its own instructor, who may have taken over another class meanwhile.
      const other = clashOn(request.date, cls, request.instructorId, await repos.classes.list(ctx), others);
      if (other) throw new HttpError(409, `${cls.trainer} now teaches ${quote(other)} at that time on ${request.date}`);
    }
    changed = step(request, status, req);
  }
  await repos.classSubstitutions.save(ctx, changed);
  return changed;
}));

export default router;
