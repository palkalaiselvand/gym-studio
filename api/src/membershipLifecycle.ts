import { studioToday } from './application/clock.js';
import { repositories, unitOfWork } from './application/persistence.js';
import { systemContext } from './application/tenancy.js';
import { reconcileMemberLifecycle } from './membership.js';
import { log, withLogContext } from './logger.js';

// Runs at startup and every 60 s, once per tenant with that tenant's context. A tenant that fails is
// logged and retried on the next run; it does not stop the other tenants. Each tenant's members are read and saved
// in one unit of work, so a change a request makes meanwhile is never overwritten with an older copy, and "today" is
// the studio's own date.
export async function processMembershipLifecycle(): Promise<void> {
  for (const tenant of await repositories().tenants.list()) {
    const ctx = systemContext('membership-lifecycle', tenant.id);
    await withLogContext({ tenant_id: tenant.id }, async () => {
      try {
        await unitOfWork().run(ctx, async (repos) => {
          const today = await studioToday(ctx, repos);
          for (const member of await repos.members.list(ctx)) {
            const updated = reconcileMemberLifecycle(member, today);
            if (updated !== member) await repos.members.save(ctx, updated);
          }
        });
      } catch (error) {
        log.error('Failed to process scheduled membership lifecycle changes for a tenant', error);
      }
    });
  }
}
