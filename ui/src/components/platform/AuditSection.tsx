import React, { useCallback, useState } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformAuditAction, PlatformAuditEvent, PlatformAuditPage, PlatformAuditQuery } from '../../types';
import { useAction, useLoad } from './consoleHooks';
import { ACTION_NAMES, ACTIONS, describeDetails, formatDateTime, OUTCOME_NAMES, timeZoneName } from './format';
import { ErrorText, LoadState, PageHeading, TableBox } from './parts';
import { usePlatform } from './platformContext';

/** Names by id. The log holds ids only, and what an id names may be gone. */
type Names = ReadonlyMap<string, string>;

/** The names of the tenants and accounts there are now. Without them the log is still complete, with ids. */
async function loadNames(): Promise<{ tenants: Names; users: Names }> {
  const [tenants, users] = await Promise.all([platformService.getTenants(), platformService.getUsers()]);
  return { tenants: new Map(tenants.map(({ id, name }) => [id, name])), users: new Map(users.map(({ id, email }) => [id, email])) };
}

const NO_NAMES = { tenants: new Map(), users: new Map() } as const;

const OUTCOME_TONES = { success: 'good', denied: 'careful', failed: 'problem' } as const;

interface EntriesProps {
  filter: Pick<PlatformAuditQuery, 'tenantId' | 'action'>;
  names: { tenants: Names; users: Names };
}

/** One filter's entries. A new filter gets a new component, so a late answer never mixes with another filter's. */
const Entries: React.FC<EntriesProps> = ({ filter, names }) => {
  const page = useLoad<PlatformAuditPage>(useCallback(() => platformService.getAuditLog(filter), [filter]));
  const older = useAction();
  if (!page.data) return <LoadState of={page} what="The audit log" />;

  const { events, nextBefore } = page.data;
  const showOlder = (before: string) => {
    void older.run(async () => {
      const next = await platformService.getAuditLog({ ...filter, before });
      page.setData({ events: [...events, ...next.events], nextBefore: next.nextBefore });
    });
  };
  const about = ({ tenantId, targetPlatformUserId }: PlatformAuditEvent) => [
    tenantId && (names.tenants.get(tenantId) ?? `Tenant ${tenantId}`),
    targetPlatformUserId && (names.users.get(targetPlatformUserId) ?? targetPlatformUserId)
  ].filter(Boolean).join(', ') || '–';

  if (events.length === 0) return <p className="pc-card" role="status">No entries match.</p>;
  return (
    <>
      <TableBox label="Audit log entries">
        <thead><tr><th>Time ({timeZoneName()})</th><th>Action</th><th>Outcome</th><th>By</th><th>About</th><th>Details</th></tr></thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td className="pc-date"><time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time></td>
              <td>{ACTION_NAMES[event.action]}</td>
              <td><span className={`pc-badge pc-${OUTCOME_TONES[event.outcome]}`}>{OUTCOME_NAMES[event.outcome]}</span></td>
              <td>{event.actorPlatformUserId ? names.users.get(event.actorPlatformUserId) ?? event.actorPlatformUserId : 'No account'}</td>
              <td>{about(event)}</td>
              <td>{describeDetails(event.details).map((line) => <small key={line}>{line}</small>)}</td>
            </tr>
          ))}
        </tbody>
      </TableBox>
      <ErrorText>{older.error}</ErrorText>
      <div className="pc-toolbar">
        <p role="status">{events.length === 1 ? '1 entry' : `${events.length} entries`}{nextBefore ? ', newest first' : '. These are all of them'}</p>
        {nextBefore && <button type="button" className="pc-button" aria-disabled={older.isBusy} onClick={() => showOlder(nextBefore)}>Show older entries</button>}
      </div>
    </>
  );
};

/** The platform audit log (#19). /platform/audit?tenantId=... opens it for one tenant. */
export const AuditSection: React.FC = () => {
  const { address } = usePlatform();
  const names = useLoad(loadNames);
  const { tenants, users } = names.data ?? NO_NAMES;
  const [filter, setFilter] = useState<EntriesProps['filter']>(() => ({
    tenantId: new URLSearchParams(address.split('?')[1]).get('tenantId') ?? undefined
  }));
  const { tenantId = '', action = '' } = filter;

  return (
    <>
      <PageHeading>Audit log</PageHeading>
      <div className="pc-toolbar">
        <label>
          Tenant
          <select value={tenantId} onChange={(event) => setFilter({ ...filter, tenantId: event.target.value || undefined })}>
            <option value="">All tenants</option>
            {/* The one the address names, while the names load or when it is gone. */}
            {tenantId && !tenants.has(tenantId) && <option value={tenantId}>{tenantId}</option>}
            {[...tenants].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label>
          Action
          <select value={action} onChange={(event) => setFilter({ ...filter, action: (event.target.value || undefined) as PlatformAuditAction | undefined })}>
            <option value="">All actions</option>
            {ACTIONS.map((known) => <option key={known} value={known}>{ACTION_NAMES[known]}</option>)}
          </select>
        </label>
      </div>
      {names.error && <p className="pc-notice" role="status">Names could not be loaded, so the log shows ids. {names.error}</p>}
      <Entries key={`${tenantId} ${action}`} filter={filter} names={{ tenants, users }} />
    </>
  );
};
