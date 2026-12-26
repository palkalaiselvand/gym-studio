// What can be done to a tenant, and what it is doing, as panels on its page. Each shows for its roles only. To add
// one, add an entry and its component: it gets the tenant, and calls onChange with the API's answer after changing it.
import type { FC } from 'react';
import type { PlatformRole, PlatformTenant } from '../../types';
import { TenantLifecyclePanel } from './TenantLifecyclePanel';
import { TenantMetricsPanel } from './TenantMetricsPanel';
import { TenantPlanPanel } from './TenantPlanPanel';

export interface TenantPanelProps {
  tenant: PlatformTenant;
  onChange: (tenant: PlatformTenant) => void;
}

export interface TenantPanel {
  id: string;
  roles: readonly PlatformRole[];
  Component: FC<TenantPanelProps>;
}

export const TENANT_PANELS: readonly TenantPanel[] = [
  { id: 'plan', roles: ['platform-admin'], Component: TenantPlanPanel },
  { id: 'lifecycle', roles: ['platform-admin'], Component: TenantLifecyclePanel },
  { id: 'metrics', roles: ['platform-admin'], Component: TenantMetricsPanel }
];
