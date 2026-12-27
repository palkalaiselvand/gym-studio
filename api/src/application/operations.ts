// What the platform's operators see of the service itself (milestone 6.6): the scheduled jobs' last runs and the
// database schema's version. Platform records: no tenant data, and never an error's text, which may quote a record.

export const JOB_NAMES = ['membership-lifecycle', 'demo-purge', 'housekeeping', 'notifications'] as const;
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

/** Counters in fixed time windows, shared by every API instance: request rate limits and sign-in throttling (#38). */
export interface RateLimitRepository {
  /** Adds one to the key's count in the window that started at `windowStart`, and returns the new count. */
  hit(key: string, windowStart: string): Promise<number>;
  count(key: string, windowStart: string): Promise<number>;
  /** Forgets the key in every window. */
  clear(key: string): Promise<void>;
  /** Forgets windows that started before `time`. */
  deleteBefore(time: string): Promise<void>;
}

/** One tenant's requests in one hour, for the platform's per-tenant metrics (#38). Counts only. */
export interface TenantRequestMetric {
  tenantId: string;
  /** The hour's start, as an ISO timestamp. */
  hour: string;
  requests: number;
  /** Requests answered with a server error (5xx). */
  errors: number;
}

export interface MetricsRepository {
  recordRequest(tenantId: string, hour: string, isError: boolean): Promise<void>;
  /** The tenant's hours from `since` on, oldest first. */
  listForTenant(tenantId: string, since: string): Promise<TenantRequestMetric[]>;
  deleteBefore(hour: string): Promise<void>;
  /** Removes the tenant's metrics (#40: the hard delete keeps only audit entries and minimal metadata). */
  deleteForTenant(tenantId: string): Promise<void>;
}

/** Request metrics are kept for this long. */
export const METRICS_RETENTION_DAYS = 31;

/** Removes rate limit windows over an hour old (the longest is 15 minutes) and metrics past their retention. */
export async function housekeeping(repos: { rateLimits: RateLimitRepository; metrics: MetricsRepository }, now: Date): Promise<void> {
  await repos.rateLimits.deleteBefore(new Date(now.getTime() - 60 * 60_000).toISOString());
  await repos.metrics.deleteBefore(new Date(now.getTime() - METRICS_RETENTION_DAYS * 24 * 60 * 60_000).toISOString());
}

/** The start of the window of `length` milliseconds that holds `now`. */
export const windowStart = (now: Date, length: number): string => new Date(Math.floor(now.getTime() / length) * length).toISOString();
