// Facility operations beyond tickets (#73, Pillar 1 Epics 1.1–1.4): when an open ticket should have had an answer,
// when a maintenance schedule is next due, and when a cleaning area should next be cleaned. Pure functions of the
// records and the time, so the routes, the summary, and the tests agree.
import type {
  HygieneArea, HygieneAreaStatus, HygieneLog, MaintenanceSchedule, MaintenanceScheduleView, MaintenanceTicket, MaintenanceTicketView
} from '../types.js';

const HOUR = 3_600_000;
/** How long the team has to answer a ticket of each severity (Epic 1.3): P1 at once, P2 within a day, P3 within a week. */
export const RESPONSE_HOURS: Record<MaintenanceTicket['severity'], number> = { P1: 4, P2: 24, P3: 24 * 7 };
const CLOSED: ReadonlyArray<MaintenanceTicket['status']> = ['Resolved', 'Closed'];
const SEVERITY_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2 };

export const isOpen = (ticket: MaintenanceTicket): boolean => !CLOSED.includes(ticket.status);

export function ticketView(ticket: MaintenanceTicket, now: Date): MaintenanceTicketView {
  // A ticket of an unknown severity is treated as P2.
  const hours = RESPONSE_HOURS[ticket.severity] ?? RESPONSE_HOURS.P2;
  const respondBy = new Date(new Date(ticket.createdAt).getTime() + hours * HOUR);
  return { ...ticket, respondBy: respondBy.toISOString(), escalated: isOpen(ticket) && respondBy < now };
}

/** Escalated tickets first, then by severity, then the oldest; closed tickets after the open ones, the latest first. */
export function byUrgency(left: MaintenanceTicketView, right: MaintenanceTicketView): number {
  return Number(isOpen(right)) - Number(isOpen(left))
    || Number(right.escalated) - Number(left.escalated)
    || (SEVERITY_RANK[left.severity] ?? 3) - (SEVERITY_RANK[right.severity] ?? 3)
    || (isOpen(left) ? left.createdAt.localeCompare(right.createdAt) : right.createdAt.localeCompare(left.createdAt));
}

/** YYYY-MM-DD of `date`, in UTC like every other date the API stores. */
export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

/** The day `days` days after `day`. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dayOf(date);
}

export function scheduleView(schedule: MaintenanceSchedule, assetTag: string, today: string): MaintenanceScheduleView {
  return { ...schedule, assetTag, overdue: schedule.active && schedule.nextDueOn < today };
}

/** The latest completions kept on a schedule. */
export const COMPLETIONS_KEPT = 20;

export function areaStatus(area: HygieneArea, logs: readonly HygieneLog[], now: Date): HygieneAreaStatus {
  const last = logs.filter((log) => log.areaId === area.id).reduce<string | null>((latest, log) => (latest === null || log.at > latest ? log.at : latest), null);
  const dueAt = last === null ? now : new Date(new Date(last).getTime() + area.intervalMinutes * 60_000);
  return { ...area, lastCleanedAt: last, dueAt: dueAt.toISOString(), overdue: area.active && dueAt <= now };
}

/** How far back the cleaning board shows the log. */
export const RECENT_HOURS = 24;
