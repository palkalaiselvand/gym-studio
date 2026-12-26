import React from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformDiagnostics, TenantStatus } from '../../types';
import { useLoad } from './consoleHooks';
import { formatDateTime, formatDuration, formatNumber, JOB_NAMES, STATUS_NAMES, timeZoneName } from './format';
import { ErrorText, LoadState, PageHeading, TableBox } from './parts';

const STATUSES: readonly TenantStatus[] = ['active', 'suspended', 'offboarding', 'deleted'];

type Job = PlatformDiagnostics['jobs'][number];

/** Whether the jobs and the database are as they should be, in one line. */
function summarize({ jobs, database: { schemaVersion } }: PlatformDiagnostics): { isHealthy: boolean; text: string } {
  const failing = jobs.filter((job) => !job.isHealthy).map((job) => JOB_NAMES[job.name]);
  const isBehind = schemaVersion !== null && schemaVersion.applied < schemaVersion.latest;
  const problems = [
    failing.length > 0 && `${failing.join(', ')} ${failing.length === 1 ? 'has' : 'have'} not succeeded in the last 10 minutes.`,
    isBehind && 'The database is missing migrations.'
  ].filter(Boolean);
  return problems.length === 0
    ? { isHealthy: true, text: 'Every scheduled job succeeded in the last 10 minutes, and the database is up to date.' }
    : { isHealthy: false, text: problems.join(' ') };
}

const when = (iso: string | null | undefined): React.ReactNode =>
  iso ? <time dateTime={iso}>{formatDateTime(iso)}</time> : 'Never';

const JobRow: React.FC<{ job: Job }> = ({ job: { name, lastRun, lastSucceededAt, isHealthy } }) => (
  <tr>
    <td>{JOB_NAMES[name]}</td>
    <td><span className={`pc-badge pc-${isHealthy ? 'good' : 'problem'}`}>{isHealthy ? 'Healthy' : 'Needs attention'}</span></td>
    <td className="pc-date">{when(lastRun?.finishedAt)}</td>
    <td>{lastRun ? (lastRun.outcome === 'succeeded' ? 'Succeeded' : 'Failed') : '–'}</td>
    <td className="pc-date">{when(lastSucceededAt)}</td>
  </tr>
);

const Report: React.FC<{ diagnostics: PlatformDiagnostics }> = ({ diagnostics }) => {
  const { applicationVersion, nodeVersion, runtime, uptimeSeconds, database: { storage, schemaVersion }, jobs, tenants } = diagnostics;
  const summary = summarize(diagnostics);
  return (
    <>
      <p className={summary.isHealthy ? 'pc-notice' : 'pc-warning'}>{summary.text}</p>
      <section className="pc-card" aria-labelledby="diagnostics-service">
        <h2 id="diagnostics-service">Service</h2>
        <dl className="pc-facts">
          <div><dt>Version</dt><dd>{applicationVersion}</dd></div>
          <div><dt>Environment</dt><dd>{runtime}</dd></div>
          <div><dt>Node.js</dt><dd>{nodeVersion}</dd></div>
          <div><dt>Running for</dt><dd>{formatDuration(uptimeSeconds)}</dd></div>
          <div><dt>Database</dt><dd>{storage}</dd></div>
          <div>
            <dt>Migrations</dt>
            <dd>{schemaVersion === null ? 'Not used by this database' : (
              <>
                {formatNumber(schemaVersion.applied)} of {formatNumber(schemaVersion.latest)} applied
                {schemaVersion.applied < schemaVersion.latest && <> <span className="pc-badge pc-problem">Behind</span></>}
              </>
            )}</dd>
          </div>
        </dl>
      </section>
      <h2>Scheduled jobs</h2>
      <p>Each job runs every minute. A job that has not succeeded in the last 10 minutes needs attention.</p>
      <TableBox label="Scheduled jobs">
        <thead><tr><th>Job</th><th>Health</th><th>Last run ({timeZoneName()})</th><th>Last outcome</th><th>Last success</th></tr></thead>
        <tbody>{jobs.map((job) => <JobRow key={job.name} job={job} />)}</tbody>
      </TableBox>
      <section className="pc-card" aria-labelledby="diagnostics-tenants">
        <h2 id="diagnostics-tenants">Tenants</h2>
        <dl className="pc-facts">
          <div><dt>Customers</dt><dd>{formatNumber(tenants.total)}</dd></div>
          {STATUSES.map((status) => (
            <div key={status}><dt>{STATUS_NAMES[status]}</dt><dd>{formatNumber(tenants.byStatus[status])}</dd></div>
          ))}
          <div><dt>Demos</dt><dd>{formatNumber(tenants.demos)}</dd></div>
        </dl>
      </section>
    </>
  );
};

/** The service as a whole (#45): for platform administrators, never a studio's records. */
export const DiagnosticsSection: React.FC = () => {
  const diagnostics = useLoad(platformService.getDiagnostics);
  return (
    <>
      <PageHeading>Diagnostics</PageHeading>
      {!diagnostics.data ? <LoadState of={diagnostics} what="The diagnostics" /> : (
        <>
          <div className="pc-toolbar">
            <p role="status">Checked {formatDateTime(diagnostics.data.generatedAt)} ({timeZoneName()})</p>
            <button type="button" className="pc-button" onClick={diagnostics.retry}>Check again</button>
          </div>
          <ErrorText>{diagnostics.error && `The diagnostics could not be checked again. ${diagnostics.error}`}</ErrorText>
          <Report diagnostics={diagnostics.data} />
        </>
      )}
    </>
  );
};
