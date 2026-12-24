/** The time zone a new location starts with, as in the API. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

/** The time zones to choose from: those the browser knows, and `current`. Browsers list India by its old name. */
export function timeZones(current: string): string[] {
  const known = Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'Asia/Calcutta');
  return [...new Set([...known, DEFAULT_TIME_ZONE, 'UTC', current])].sort();
}
