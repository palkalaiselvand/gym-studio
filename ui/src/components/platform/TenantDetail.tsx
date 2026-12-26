import React, { useCallback } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformTenant } from '../../types';
import { useLoad } from './consoleHooks';
import { formatDate, LIMITS, PLAN_NAMES } from './format';
import { ConsoleLink, LoadState, PageHeading, StatusBadge, Usage } from './parts';
import { usePlatform } from './platformContext';
import { TENANT_PANELS } from './tenantPanels';

const Facts: React.FC<{ tenant: PlatformTenant }> = ({ tenant }) => (
  <section className="pc-card" aria-label="Details">
    <dl className="pc-facts">
      <div><dt>Status</dt><dd><StatusBadge status={tenant.status} /></dd></div>
      <div><dt>Type</dt><dd>{tenant.isDemo ? 'Demo, with sample data only' : 'Customer'}</dd></div>
      <div><dt>Address</dt><dd>/t/{tenant.slug}</dd></div>
      <div><dt>Plan</dt><dd>{PLAN_NAMES[tenant.planCode]}</dd></div>
      <div><dt>Created</dt><dd>{formatDate(tenant.createdAt)}</dd></div>
      {LIMITS.map(({ name, limit, usage }) => (
        <div key={limit}><dt>{name}</dt><dd><Usage used={tenant.usage[usage]} limit={tenant.limits[limit]} /></dd></div>
      ))}
      <div><dt>Tenant id</dt><dd><code>{tenant.id}</code></dd></div>
    </dl>
  </section>
);

/** One tenant: metadata and counts, never its members or business records (Pillar 8 Epic 8.2 item 2). */
export const TenantDetail: React.FC<{ id: string }> = ({ id }) => {
  const { user } = usePlatform();
  const tenant = useLoad(useCallback(() => platformService.getTenant(id), [id]));

  return (
    <>
      <p>{user.role === 'platform-sales'
        ? <ConsoleLink to="/platform/demos">← All demos</ConsoleLink>
        : <ConsoleLink to="/platform/tenants">← All tenants</ConsoleLink>}</p>
      <PageHeading>{tenant.data?.name ?? 'Tenant'}</PageHeading>
      {!tenant.data ? <LoadState of={tenant} what="The tenant" /> : (
        <>
          <Facts tenant={tenant.data} />
          {TENANT_PANELS.filter((panel) => panel.roles.includes(user.role)).map(({ id: panelId, Component }) => (
            <Component key={panelId} tenant={tenant.data!} onChange={tenant.setData} />
          ))}
          {user.role === 'platform-admin' && (
            <p><ConsoleLink to={`/platform/audit?tenantId=${encodeURIComponent(tenant.data.id)}`}>Audit log of this tenant</ConsoleLink></p>
          )}
        </>
      )}
    </>
  );
};
