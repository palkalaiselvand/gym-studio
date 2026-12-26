import React from 'react';
import { NewTenant } from './NewTenant';
import { usePlatform } from './platformContext';
import type { SectionProps } from './sections';
import { TenantDetail } from './TenantDetail';
import { TenantList } from './TenantList';

/** /platform/tenants lists the tenants, /platform/tenants/new onboards one (platform administrators), and /platform/tenants/{id} opens one. */
export const TenantsSection: React.FC<SectionProps> = ({ rest: [id] }) => {
  const { user } = usePlatform();
  if (id === 'new' && user.role === 'platform-admin') return <NewTenant />;
  return id ? <TenantDetail id={id} /> : <TenantList />;
};
