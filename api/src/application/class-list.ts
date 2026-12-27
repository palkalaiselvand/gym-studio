// The class list as members and visitors see it: the active classes, with who teaches them.
import type { ScheduledClass } from '../types.js';
import type { Repositories } from './persistence.js';
import { isActive, upcoming } from './schedule.js';
import { studioToday } from './clock.js';
import type { TenantContext } from './tenancy.js';

/** The tenant's active classes, or those of one category. */
export async function listActiveClasses(ctx: TenantContext, repos: Repositories, filter?: { category: string }): Promise<ScheduledClass[]> {
  const [classes, instructors, substitutions] = await Promise.all([
    repos.classes.list(ctx, filter), repos.instructors.list(ctx), repos.classSubstitutions.list(ctx)
  ]);
  const roster = new Map(instructors.map((instructor) => [instructor.id, instructor]));
  const assigned = upcoming(substitutions, await studioToday(ctx, repos))
    .flatMap(({ classId, date, substituteId }) => (substituteId ? [{ classId, date, trainer: roster.get(substituteId)!.name }] : []))
    .sort((left, right) => left.date.localeCompare(right.date));
  return classes.filter(isActive).map((cls) => {
    const specialties = roster.get(cls.instructorId ?? '')?.specialties;
    const substitutes = assigned.filter((cover) => cover.classId === cls.id).map(({ date, trainer }) => ({ date, trainer }));
    return {
      ...cls,
      ...(specialties && { instructorSpecialties: specialties }),
      ...(substitutes.length > 0 && { substitutes })
    };
  });
}
