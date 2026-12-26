// Recovery amenities booked in time slices, personal-training credits and sessions, and the no-show policy (#72,
// Pillar 2 Epics 2.2, 2.4, and 2.5). Pure rules here; the routes run them in units of work.
import type {
  MemberOfferings, OfferingPolicy, PtCreditEntry, PtSession, PtSessionView, RecoveryBooking, RecoveryBookingView, RecoveryService
} from '../types.js';
import type { Repositories } from './persistence.js';
import { minutesOf } from './schedule.js';
import type { TenantContext } from './tenancy.js';

/** What a studio that never set its own policy gets. */
export const DEFAULT_POLICY: OfferingPolicy = { cancelCutoffHours: 4, noShowLimit: 3, windowDays: 30, blockDays: 7 };
/** How far ahead members book recovery slots. */
export const BOOKING_WINDOW_DAYS = 14;

const DAY = 86_400_000;

export async function policyOf(ctx: TenantContext, repos: Repositories): Promise<OfferingPolicy> {
  return (await repos.settings.getOfferingPolicy(ctx)) ?? DEFAULT_POLICY;
}

const pad = (value: number): string => String(value).padStart(2, '0');
export const timeOf = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** The start of every slot of a day: from opening, every slotMinutes, as long as the slot ends by closing. */
export function slotTimes(service: Pick<RecoveryService, 'opensAt' | 'closesAt' | 'slotMinutes'>): string[] {
  const times: string[] = [];
  for (let start = minutesOf(service.opensAt); start + service.slotMinutes <= minutesOf(service.closesAt); start += service.slotMinutes) {
    times.push(timeOf(start));
  }
  return times;
}

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function offsetAt(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)!.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - at.getTime();
}

/** The moment a location's clock shows `time` on `date`. */
export function instantOf(date: string, time: string, timeZone: string): Date {
  const wall = new Date(`${date}T${time}:00Z`);
  const first = new Date(wall.getTime() - offsetAt(wall, timeZone));
  return new Date(wall.getTime() - offsetAt(first, timeZone));
}

/** The date a location's calendar shows at `now`. */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function addDays(day: string, days: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY).toISOString().slice(0, 10);
}

/** Whether cancelling now, before something that starts at `startsAt`, is inside the policy's cutoff. */
export const isLate = (startsAt: Date, now: Date, policy: OfferingPolicy): boolean => startsAt.getTime() - now.getTime() < policy.cancelCutoffHours * 3_600_000;

type Attended = Pick<RecoveryBooking | PtSession, 'date' | 'status' | 'lateCancellation'>;
const isStrike = (record: Attended): boolean => record.status === 'no-show' || record.lateCancellation === true;

/**
 * The member's strikes in the policy's window, and the day they may book recovery slots again if they are blocked. A late
 * cancellation counts as soon as it is made, though its booking's day has not come yet.
 */
export function standing(records: readonly Attended[], policy: OfferingPolicy, today: string): { strikes: number; blockedUntil: string | null } {
  const since = addDays(today, -policy.windowDays);
  const strikes = records.filter((record) => isStrike(record) && record.date >= since && (record.date <= today || record.lateCancellation === true)).map((record) => record.date).sort();
  if (strikes.length < policy.noShowLimit) return { strikes: strikes.length, blockedUntil: null };
  const until = addDays(strikes.at(-1)!, policy.blockDays);
  return { strikes: strikes.length, blockedUntil: until > today ? until : null };
}

/** The credit lots still to use on `day`: those with credits left that end on or after it, the soonest to end first. */
export function creditLots(entries: readonly PtCreditEntry[], day: string): Array<{ expiresOn: string | null; credits: number }> {
  const lots = new Map<string | null, number>();
  for (const entry of entries) lots.set(entry.expiresOn, (lots.get(entry.expiresOn) ?? 0) + entry.credits);
  return [...lots].filter(([expiresOn, credits]) => credits > 0 && (expiresOn === null || expiresOn >= day))
    .map(([expiresOn, credits]) => ({ expiresOn, credits }))
    .sort((left, right) => (left.expiresOn ?? '9999').localeCompare(right.expiresOn ?? '9999'));
}

/** Monthly bookings that count against a cap: every booking of the month but the cancelled ones. */
export const countsAgainstCap = (booking: RecoveryBooking, serviceId: string, month: string): boolean =>
  booking.serviceId === serviceId && booking.date.startsWith(month) && booking.status !== 'cancelled';

export async function bookingViews(ctx: TenantContext, repos: Repositories, bookings: readonly RecoveryBooking[]): Promise<RecoveryBookingView[]> {
  const [services, members] = await Promise.all([repos.recoveryServices.list(ctx), repos.members.findByIds(ctx, [...new Set(bookings.map((booking) => booking.memberId))])]);
  return bookings.map((booking) => ({
    ...booking,
    serviceName: services.find((service) => service.id === booking.serviceId)!.name,
    memberName: members.find((member) => member.id === booking.memberId)!.name
  }));
}

export async function sessionViews(ctx: TenantContext, repos: Repositories, sessions: readonly PtSession[]): Promise<PtSessionView[]> {
  const [instructors, members] = await Promise.all([repos.instructors.list(ctx), repos.members.findByIds(ctx, [...new Set(sessions.map((session) => session.memberId))])]);
  return sessions.map((session) => ({
    ...session,
    instructorName: instructors.find((instructor) => instructor.id === session.instructorId)!.name,
    memberName: members.find((member) => member.id === session.memberId)!.name
  }));
}

const byWhen = <T extends { date: string; startTime: string }>(left: T, right: T): number =>
  left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime);

export async function memberOfferings(ctx: TenantContext, repos: Repositories, memberId: string, today: string): Promise<MemberOfferings> {
  const [entries, sessions, bookings, policy] = await Promise.all([
    repos.ptCreditEntries.listForMember(ctx, memberId), repos.ptSessions.listForMember(ctx, memberId), repos.recoveryBookings.listForMember(ctx, memberId),
    policyOf(ctx, repos)
  ]);
  const lots = creditLots(entries, today);
  return {
    memberId,
    ptCredits: lots.reduce((total, lot) => total + lot.credits, 0),
    ptCreditLots: lots,
    ptSessions: (await sessionViews(ctx, repos, sessions)).sort(byWhen),
    recoveryBookings: (await bookingViews(ctx, repos, bookings)).sort(byWhen),
    ...standing([...sessions, ...bookings], policy, today)
  };
}

/** Everything of the member's offerings, before the member goes. */
export async function deleteMemberOfferings(ctx: TenantContext, repos: Repositories, memberId: string): Promise<void> {
  await repos.recoveryBookings.deleteForMember(ctx, memberId);
  await repos.ptSessions.deleteForMember(ctx, memberId);
  await repos.ptCreditEntries.deleteForMember(ctx, memberId);
}
