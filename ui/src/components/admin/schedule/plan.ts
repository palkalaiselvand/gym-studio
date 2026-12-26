// What the parts of the class schedule panel share.
import type { ClassCategory, ClassPlan, StudioClass, Weekday } from '../../../types';

export const WEEKDAYS: readonly Weekday[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const CATEGORIES: readonly ClassCategory[] = ['HIIT', 'Yoga', 'Spin', 'Strength', 'Pilates', 'Boxing'];

/** Makes one change, tells the user how it went, and reloads the plan. True when it worked. */
export type Run = (done: string, change: () => Promise<unknown>) => Promise<boolean>;

export interface SectionProps {
  plan: ClassPlan;
  /** False for franchise owners, who only read. */
  canEdit: boolean;
  isSaving: boolean;
  run: Run;
}

export const byName = <T extends { name: string }>(records: readonly T[]): T[] => [...records].sort((a, b) => a.name.localeCompare(b.name));

/** The item added to the list, or taken out when it is there. */
export const toggled = <T>(list: readonly T[], item: T): T[] => (list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);

/** Today as the server sees it: the UTC day. */
export const today = (): string => new Date().toISOString().slice(0, 10);

/** The class's next `count` dates from today on, each with its weekday. */
export function comingDates(cls: StudioClass, count: number): Array<{ date: string; day: string }> {
  const dates: Array<{ date: string; day: string }> = [];
  const next = new Date(`${today()}T00:00:00.000Z`);
  while (dates.length < count) {
    const day = WEEKDAYS[(next.getUTCDay() + 6) % 7];
    if (cls.days.includes(day)) dates.push({ date: next.toISOString().slice(0, 10), day });
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return dates;
}
