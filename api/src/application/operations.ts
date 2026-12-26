// What the platform's operators see of the service itself (milestone 6.6): the scheduled jobs' last runs and the
// database schema's version. Platform records: no tenant data, and never an error's text, which may quote a record.

export const JOB_NAMES = ['membership-lifecycle', 'demo-purge'] as const;
export type JobName = (typeof JOB_NAMES)[number];

export interface JobRun {
  name: JobName;
  startedAt: string;
  finishedAt: string;
  outcome: 'succeeded' | 'failed';
}

/** A job's latest run, and when it last succeeded. */
export interface JobStatus {
  name: JobName;
  lastRun: JobRun;
  lastSucceededAt: string | null;
}

export interface JobRunRepository {
  /** Records a run as the job's latest; a success also becomes its last success. */
  record(run: JobRun): Promise<void>;
  list(): Promise<JobStatus[]>;
}

/** The schema migrations the database has applied, and how many this build has. */
export interface SchemaVersion {
  applied: number;
  latest: number;
}

/** Jobs run every minute; one that has not succeeded for this long is reported as unhealthy. */
export const JOB_STALE_MINUTES = 10;

export const isHealthy = (status: JobStatus | undefined, now: Date): boolean =>
  !!status?.lastSucceededAt && now.getTime() - Date.parse(status.lastSucceededAt) <= JOB_STALE_MINUTES * 60_000;
