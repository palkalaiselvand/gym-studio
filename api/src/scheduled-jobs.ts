// The jobs the API runs at startup and every minute: membership lifecycle changes, and the purge of expired demos.
// Each job is on its own: one that fails is logged and runs again next time, and does not stop the other.
import { purgeExpiredDemos } from './application/demos.js';
import { repositories, unitOfWork } from './application/persistence.js';
import { processMembershipLifecycle } from './membershipLifecycle.js';

export async function runScheduledJobs(now = new Date()): Promise<void> {
  try {
    await processMembershipLifecycle();
  } catch (error) {
    console.error('Failed to process scheduled membership lifecycle changes', error);
  }
  try {
    await purgeExpiredDemos(repositories(), unitOfWork(), now);
  } catch (error) {
    console.error('Failed to purge expired demos', error);
  }
}
