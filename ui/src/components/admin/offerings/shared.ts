// What the parts of the offerings panel share (#72).
import type { Instructor, Member, OfferingPolicy, PtSessionView, RecoveryBookingView, RecoveryService } from '../../../types';
import { LOCALE } from '../../../utils/dates';

export interface OfferingsData {
  services: RecoveryService[];
  /** The roster of the chosen day. */
  bookings: RecoveryBookingView[];
  /** Sessions from today on. */
  sessions: PtSessionView[];
  policy: OfferingPolicy;
  instructors: Instructor[];
  /** The locations the account works at. */
  locations: Array<{ id: string; name: string }>;
}

/** Makes one change, tells the user how it went, and reloads. True when it worked. */
export type Run = (done: string, change: () => Promise<unknown>) => Promise<boolean>;

export interface SectionProps {
  data: OfferingsData;
  members: Member[];
  /** False for franchise owners, who only read. */
  canEdit: boolean;
  isSaving: boolean;
  run: Run;
}

/** Today in the browser's own calendar, as YYYY-MM-DD. */
export const today = (): string => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

export const dayText = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', month: 'short', day: 'numeric' });

export const STATUS_TEXT = { booked: 'Booked', cancelled: 'Cancelled', attended: 'Attended', 'no-show': 'Missed' } as const;
