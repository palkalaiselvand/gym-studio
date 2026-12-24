// Waitlist rules shared by the class routes, class management, and member deletion.
import { randomUUID } from 'node:crypto';
import { reservationKey, type Repositories } from './persistence.js';
import type { TenantContext } from './tenancy.js';

/** Renumbers the class's waiting entries 1, 2, 3, ... in the order they joined. */
export async function renumberWaitlist(ctx: TenantContext, { classWaitlist }: Repositories, classId: string): Promise<void> {
  const remaining = await classWaitlist.listWaiting(ctx, classId);
  for (let index = 0; index < remaining.length; index += 1) {
    const entry = remaining[index];
    if (entry.position !== index + 1) {
      await classWaitlist.setPosition(ctx, entry.id, index + 1);
    }
  }
}

/**
 * Books waiting members into the class's open spots, oldest entry first, and returns their ids. Members keep waiting
 * when no spot is left or the class is cancelled. Run it in the unit of work that opened the spots.
 */
export async function fillOpenSpots(ctx: TenantContext, repos: Repositories, classId: string): Promise<string[]> {
  const { classBookings, classWaitlist, classes } = repos;
  const promoted: string[] = [];
  // The waiting members exist: deleting a member removes its waitlist entries (a foreign key guarantees it).
  for (const next of await classWaitlist.listWaiting(ctx, classId)) {
    const now = new Date().toISOString();
    if (await classBookings.findForMember(ctx, next.memberId, classId)) {
      await classWaitlist.markCancelled(ctx, next.id, now);
      continue;
    }
    if (!await classes.reserveSpot(ctx, classId)) break;
    await classBookings.insert(ctx, {
      id: randomUUID(),
      bookingKey: reservationKey(next.memberId, classId),
      classId,
      memberId: next.memberId,
      cancellationStarted: false,
      createdAt: now
    });
    await classWaitlist.markPromoted(ctx, next.id, now);
    promoted.push(next.memberId);
  }
  await renumberWaitlist(ctx, repos, classId);
  return promoted;
}
