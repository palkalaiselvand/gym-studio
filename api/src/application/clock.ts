// What day and time it is at a studio. Gym Studio is sold in India, where the clock runs 5½ hours ahead of UTC, so
// a date taken from UTC is yesterday's from midnight until 5:30 in the morning. Membership dates (when a term ends,
// when a pause starts, the day of a visit) follow the studio's main location instead (default Asia/Kolkata).
import type { Repositories } from './persistence.js';
import { DEFAULT_TIME_ZONE } from './studio.js';
import type { TenantContext } from './tenancy.js';

/** Where "now" comes from. Tests replace `now` to stand at another moment. */
export const clock = { now: (): Date => new Date() };

/** The date a clock in `timeZone` shows at `now`, as YYYY-MM-DD. */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The time a clock in `timeZone` shows at `now`, such as "06:45 AM". */
export function localTime(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit' }).format(now);
}

/** The time zone of the studio's main location (its first), or the default when it has none yet. */
export async function studioTimeZone(ctx: TenantContext, repos: Repositories): Promise<string> {
  const [main] = await repos.locations.list(ctx);
  return main?.timezone ?? DEFAULT_TIME_ZONE;
}

/** Today at the studio's main location. */
export async function studioToday(ctx: TenantContext, repos: Repositories, now = clock.now()): Promise<string> {
  return localDay(now, await studioTimeZone(ctx, repos));
}

/** The moment a clock in `timeZone` shows `hour`:00 on `day` (YYYY-MM-DD). */
export function zonedHour(day: string, hour: number, timeZone: string): Date {
  const guess = new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(guess).map((part) => [part.type, part.value]));
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

/** The day and minute a clock in `timeZone` shows at `now`, as "YYYY-MM-DD HH:mm", to compare with a chosen time. */
export function localMinute(now: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
