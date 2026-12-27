/**
 * Adds calendar months to a yyyy-mm-dd date. A day the target month lacks becomes its last day (Jan 31 + 1 month is
 * Feb 28 or 29), as the API does for renewals. It works on the calendar date alone, in UTC throughout, so the result
 * never depends on the browser's time zone or a daylight-saving change.
 */
export function addMonths(dateText: string, months: number): string {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

/**
 * Today's yyyy-mm-dd date on the browser's own calendar. Membership dates follow the studio's local day, so a
 * member in India sees today's date after midnight there, not the UTC date that lags it by 5½ hours.
 */
export function localToday(now = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * Whole calendar days from today to a yyyy-mm-dd date: 0 on the date itself, negative once it has passed. Both are
 * calendar dates, so the answer is the same all day, whatever the hour or the browser's time zone.
 */
export function daysUntil(dateText: string, today = localToday()): number {
  return Math.round((Date.parse(`${dateText}T00:00:00.000Z`) - Date.parse(`${today}T00:00:00.000Z`)) / 86_400_000);
}

/** Gym Studio is sold in India: dates and times read the Indian way, such as "29 Dec 2026, 4:05 pm". */
export const LOCALE = 'en-IN';

/** A moment on the browser's clock, written the Indian way, such as "29 Dec 2026, 4:05 pm". */
export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** A yyyy-mm-dd calendar date written the Indian way, such as "29 Dec 2026", whatever the browser's time zone. */
export function formatDay(dateText: string): string {
  return new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${dateText}T00:00:00.000Z`));
}
