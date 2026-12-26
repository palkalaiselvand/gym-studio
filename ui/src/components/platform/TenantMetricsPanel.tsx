import React, { useCallback } from 'react';
import { platformService } from '../../services/platformService';
import type { TenantMetrics } from '../../types';
import { useLoad } from './consoleHooks';
import { formatNumber, formatShare, timeZoneName } from './format';
import { ErrorText, LoadState, TableBox } from './parts';
import type { TenantPanelProps } from './tenantPanels';

const HOUR = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The hours with requests, newest first, each with a bar against the busiest hour. */
const Hours: React.FC<{ hours: TenantMetrics['hours'] }> = ({ hours }) => {
  const busy = hours.filter((hour) => hour.requests > 0).reverse();
  if (busy.length === 0) return <p>No requests in the last 24 hours.</p>;
  const most = Math.max(...busy.map((hour) => hour.requests));
  return (
    <>
      <p>Hours without requests are left out.</p>
      <TableBox label="Requests per hour">
        <thead><tr><th>Hour from ({timeZoneName()})</th><th>Requests</th><th>Server errors</th><th><span className="pc-visually-hidden">Share of the busiest hour</span></th></tr></thead>
        <tbody>
          {busy.map(({ hour, requests, errors }) => (
            <tr key={hour}>
              <td className="pc-date"><time dateTime={hour}>{HOUR.format(new Date(hour))}</time></td>
              <td>{formatNumber(requests)}</td>
              <td>{errors > 0 ? <span className="pc-badge pc-problem">{formatNumber(errors)}</span> : '0'}</td>
              <td className="pc-bar-cell" aria-hidden="true"><span className="pc-bar" style={{ width: `${(requests / most) * 100}%` }} /></td>
            </tr>
          ))}
        </tbody>
      </TableBox>
    </>
  );
};

/** A tenant's traffic for the last 24 hours (#38): counts only, never its records. */
export const TenantMetricsPanel: React.FC<TenantPanelProps> = ({ tenant }) => {
  const metrics = useLoad(useCallback(() => platformService.getTenantMetrics(tenant.id), [tenant.id]));
  return (
    <section className="pc-card" aria-labelledby="tenant-metrics">
      <h2 id="tenant-metrics">Requests in the last 24 hours</h2>
      {!metrics.data ? <LoadState of={metrics} what="The metrics" /> : (
        <>
          <dl className="pc-facts">
            <div><dt>Requests</dt><dd>{formatNumber(metrics.data.totals.requests)}</dd></div>
            <div><dt>Server errors</dt><dd>{formatNumber(metrics.data.totals.errors)}</dd></div>
            <div><dt>Error rate</dt><dd>{formatShare(metrics.data.totals.errors, metrics.data.totals.requests)}</dd></div>
          </dl>
          <Hours hours={metrics.data.hours} />
          <ErrorText>{metrics.error && `The metrics could not be loaded again. ${metrics.error}`}</ErrorText>
          <button type="button" className="pc-button" onClick={metrics.retry}>Load again</button>
        </>
      )}
    </section>
  );
};
