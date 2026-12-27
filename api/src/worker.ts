// The worker (6.6, #42): runs the scheduled jobs every minute, so that API replicas, started with
// RUN_SCHEDULED_JOBS=false, do not each run them. It never migrates: the release step does (migrate.ts), and the
// worker stops if the schema is behind, to be restarted once it is current.
import 'dotenv/config';
import { prepareSchema } from './application/data-setup.js';
import { configOrExit, connect } from './runtime.js';
import { scheduledJobsTick } from './scheduled-jobs.js';
import { log } from './logger.js';

export async function startWorker(): Promise<void> {
  const config = configOrExit('the worker');
  try {
    const persistence = connect(config);
    await prepareSchema(persistence, false);
    await scheduledJobsTick();
    setInterval(() => { void scheduledJobsTick(); }, 60_000);
    log.info('Worker running: the scheduled jobs run every minute');
  } catch (error) {
    log.error('The worker could not start', error);
    process.exit(1);
  }
}

void startWorker();
