// Waitlist rules shared by the class routes and member deletion.
import type { Repositories } from './persistence.js';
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
