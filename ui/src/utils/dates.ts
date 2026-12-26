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
