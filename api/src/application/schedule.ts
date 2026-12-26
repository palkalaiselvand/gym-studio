// The rules of the class schedule: when classes meet, which of them overlap, and who teaches on a date. Pure
// functions over records, shared by the routes, the seed data, and the in-memory adapter.
//
// A class is a weekly recurring template (days, start time, duration) in its location's local time. Classes have no
// dated sessions: the one thing that belongs to a date is a substitution, which names the date itself.
import { randomUUID } from 'node:crypto';
import type { ClassCategory, ClassSubstitution, Instructor, Room, StudioClass, Weekday } from '../types.js';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const satisfies readonly Weekday[];
export const MINUTES_PER_DAY = 24 * 60;

/** Shown as the instructor or room of a class that has none. */
export const TO_BE_ANNOUNCED = 'To be announced';

export const isActive = (cls: StudioClass): boolean => cls.cancelledAt === undefined;

export function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

function clockText(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two(hour % 12 || 12)}:${two(minutes % 60)} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** The text fields that show a class's time and duration, for example "07:00 AM - 07:50 AM" and "50 mins". */
export function timeText(startTime: string, durationMinutes: number): Pick<StudioClass, 'time' | 'duration'> {
  const start = minutesOf(startTime);
  return { time: `${clockText(start)} - ${clockText(start + durationMinutes)}`, duration: `${durationMinutes} mins` };
}

/** Whether two classes run at the same time of day. Back to back is not an overlap. An unreadable old time overlaps nothing. */
export function sameTimeOfDay(left: StudioClass, right: StudioClass): boolean {
  if (!left.startTime || !right.startTime) return false;
  const [leftStart, rightStart] = [minutesOf(left.startTime), minutesOf(right.startTime)];
  return leftStart < rightStart + right.durationMinutes! && rightStart < leftStart + left.durationMinutes!;
}

/** Whether two active classes meet at the same time in any week. */
export function overlaps(left: StudioClass, right: StudioClass): boolean {
  return left.id !== right.id && isActive(left) && isActive(right) &&
    left.days.some((day) => right.days.includes(day)) && sameTimeOfDay(left, right);
}

/** The class that already uses this class's room at the same time, if any. */
export function roomClash(cls: StudioClass, classes: readonly StudioClass[]): StudioClass | undefined {
  return cls.roomId === undefined ? undefined : classes.find((other) => other.roomId === cls.roomId && overlaps(cls, other));
}

export function weekdayOf(date: string): Weekday {
  return WEEKDAYS[(new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7];
}

/** The requests that still count: not cancelled, and for `today` or later. */
export function upcoming(substitutions: readonly ClassSubstitution[], today: string): ClassSubstitution[] {
  return substitutions.filter((request) => request.status !== 'cancelled' && request.date >= today);
}

/** Who teaches the class on the date: null while a request for that date is open. */
function teacherOn(date: string, cls: StudioClass, live: readonly ClassSubstitution[]): string | null | undefined {
  const request = live.find((candidate) => candidate.classId === cls.id && candidate.date === date);
  return request ? request.substituteId : cls.instructorId;
}

/** The class the instructor already teaches at this class's time on the date, as its instructor or as a substitute. */
export function clashOn(
  date: string, cls: StudioClass, instructorId: string, classes: readonly StudioClass[], live: readonly ClassSubstitution[]
): StudioClass | undefined {
  const day = weekdayOf(date);
  return classes.find((other) => other.id !== cls.id && isActive(other) && other.days.includes(day) &&
    sameTimeOfDay(cls, other) && teacherOn(date, other, live) === instructorId);
}

/** The class that keeps the instructor from teaching this one every week: another of theirs, or one they cover on a date. */
export function instructorClash(
  cls: StudioClass, instructorId: string, classes: readonly StudioClass[], live: readonly ClassSubstitution[]
): { other: StudioClass; date?: string } | undefined {
  const weekly = classes.find((other) => other.instructorId === instructorId && overlaps(cls, other));
  if (weekly) return { other: weekly };
  for (const { substituteId, date } of live) {
    if (substituteId !== instructorId || !cls.days.includes(weekdayOf(date))) continue;
    const other = clashOn(date, cls, instructorId, classes, live);
    if (other) return { other, date };
  }
  return undefined;
}

export const newRoom = (name: string, locationId: string): Room =>
  ({ id: `ROOM-${randomUUID()}`, locationId, name, active: true, createdAt: new Date().toISOString() });

export const newInstructor = (name: string, specialties: ClassCategory[]): Instructor =>
  ({ id: `INS-${randomUUID()}`, name, specialties, active: true, createdAt: new Date().toISOString() });

/**
 * The rooms and instructors that seeded classes name in text, and the classes linked to them. An instructor's
 * specialties are the categories of their classes. Migrations 21 and 22 do the same for stored classes.
 */
export function rosterFromClasses(classes: readonly StudioClass[], locationId: string): { classes: StudioClass[]; rooms: Room[]; instructors: Instructor[] } {
  const rooms = new Map([...new Set(classes.map((cls) => cls.room))].map((name) => [name, newRoom(name, locationId)]));
  const instructors = new Map([...new Set(classes.map((cls) => cls.trainer))].map((name) =>
    [name, newInstructor(name, [...new Set(classes.filter((cls) => cls.trainer === name).map((cls) => cls.category))])]));
  return {
    rooms: [...rooms.values()],
    instructors: [...instructors.values()],
    classes: classes.map((cls) => ({
      ...cls, locationId, roomId: rooms.get(cls.room)!.id, instructorId: instructors.get(cls.trainer)!.id
    }))
  };
}
