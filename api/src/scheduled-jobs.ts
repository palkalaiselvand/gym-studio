// The scheduled jobs: membership lifecycle changes, the purge of expired demos, housekeeping (old rate limit
// counters and metrics), and the studios' messages. The worker (worker.ts) runs them
// every minute; the API runs them too unless RUN_SCHEDULED_JOBS=false (a deployment with a worker sets that).
// Each job is on its own: one that fails is logged and runs again next time, and does not stop the other. Each run
// is recorded for the platform's diagnostics (#45); a run that cannot be recorded is logged and does not fail.
import { purgeExpiredDemos } from './application/demos.js';
import { runNotifications } from './application/notifications/service.js';
import { housekeeping, type JobName } from './application/operations.js';
import { repositories, unitOfWork } from './application/persistence.js';
import { processMembershipLifecycle } from './membershipLifecycle.js';
import { log, withLogContext } from './logger.js';

const FAILURES: Record<JobName, string> = {
  'membership-lifecycle': 'Failed to process scheduled membership lifecycle changes',
  'demo-purge': 'Failed to purge expired demos',
  housekeeping: 'Failed to remove old rate limit counters and metrics',
  notifications: 'Failed to send the studios\' messages'
};

function runJob(name: JobName, job: () => Promise<unknown>): Promise<void> {
  return withLogContext({ job: name }, () => recordRun(name, job));
}

async function recordRun(name: JobName, job: () => Promise<unknown>): Promise<void> {
  const startedAt = new Date().toISOString();
  let outcome: 'succeeded' | 'failed' = 'succeeded';
  try {
    await job();
  } catch (error) {
    outcome = 'failed';
    log.error(FAILURES[name], error);
  }
  try {
    await repositories().jobRuns.record({ name, startedAt, finishedAt: new Date().toISOString(), outcome });
  } catch (error) {
    log.error(`The run of the job ${name} could not be recorded`, error);
  }
}

export async function runScheduledJobs(now = new Date()): Promise<void> {
  await runJob('membership-lifecycle', () => processMembershipLifecycle());
  await runJob('demo-purge', () => purgeExpiredDemos(repositories(), unitOfWork(), now));
  await runJob('housekeeping', () => housekeeping(repositories(), now));
  await runJob('notifications', () => runNotifications(now));
}
