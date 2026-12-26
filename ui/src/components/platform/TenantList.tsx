import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformTenant } from '../../types';
import { useLoad } from './consoleHooks';
import { formatDate, LIMITS, PLAN_NAMES } from './format';
import { ConsoleLink, LoadState, PageHeading, StatusBadge, TableBox, Usage } from './parts';
import { usePlatform } from './platformContext';

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "3 tenants and 2 demos": demos are never counted as tenants (#34). */
function counted(tenants: PlatformTenant[]): string {
  const demos = tenants.filter((tenant) => tenant.isDemo).length;
  const customers = tenants.length - demos;
  const counts = [customers || !demos ? plural(customers, 'tenant') : '', demos ? plural(demos, 'demo') : ''];
  return counts.filter(Boolean).join(' and ');
}

/** Tenants with their metadata and usage counts. Platform sales gets, and sees, demo tenants only. */
export const TenantList: React.FC = () => {
  const { user } = usePlatform();
  const title = user.role === 'platform-sales' ? 'Demo tenants' : 'Tenants';
  const tenants = useLoad(platformService.getTenants);
  const [search, setSearch] = useState('');

  const query = search.trim().toLowerCase();
  const found = tenants.data?.filter(({ name, slug }) => name.toLowerCase().includes(query) || slug.includes(query));

  return (
    <>
      <PageHeading>{title}</PageHeading>
      {user.role === 'platform-admin' && <p><ConsoleLink to="/platform/tenants/new" className="pc-button pc-primary">New studio</ConsoleLink></p>}
      {!found ? <LoadState of={tenants} what={title} /> : (
        <>
          <div className="pc-toolbar">
            <label>Search by name or address<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <p role="status">{counted(found)}</p>
          </div>
          {found.length === 0 ? (
            <p className="pc-card">{query ? 'No tenant matches your search.' : `There are no ${title.toLowerCase()} yet.`}</p>
          ) : (
            <TableBox label={title}>
              <thead>
                <tr><th>Tenant</th><th>Status</th><th>Plan</th>{LIMITS.map(({ name }) => <th key={name}>{name}</th>)}<th>Created</th></tr>
              </thead>
              <tbody>
                {found.map((tenant) => (
                  <tr key={tenant.id}>
                    <td>
                      <ConsoleLink to={`/platform/tenants/${tenant.id}`}>{tenant.name}</ConsoleLink>
                      {tenant.isDemo && <> <span className="pc-badge pc-note">Demo</span></>}
                      <small>/t/{tenant.slug}</small>
                    </td>
                    <td><StatusBadge status={tenant.status} /></td>
                    <td>{PLAN_NAMES[tenant.planCode]}</td>
                    {LIMITS.map(({ limit, usage }) => <td key={limit}><Usage used={tenant.usage[usage]} limit={tenant.limits[limit]} /></td>)}
                    <td className="pc-date">{formatDate(tenant.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </TableBox>
          )}
        </>
      )}
    </>
  );
};
