// What the parts of the facility work panel share (#73).
import type { FacilityAsset, HygieneBoard, MaintenanceScheduleView } from '../../../types';
import { LOCALE } from '../../../utils/dates';

export interface FacilityWork {
  assets: FacilityAsset[];
  schedules: MaintenanceScheduleView[];
  hygiene: HygieneBoard;
  /** The locations the account works at. */
  locations: Array<{ id: string; name: string }>;
}

/** Makes one change, tells the user how it went, and reloads. True when it worked. */
export type Run = (done: string, change: () => Promise<unknown>) => Promise<boolean>;

export interface SectionProps {
  work: FacilityWork;
  /** False for franchise owners, who only read. */
  canEdit: boolean;
  isSaving: boolean;
  run: Run;
}

/** A time as the person's own clock shows it. */
export const clock = (at: string): string => new Date(at).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
