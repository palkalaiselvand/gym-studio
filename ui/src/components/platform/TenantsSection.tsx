import React from 'react';
import type { SectionProps } from './sections';
import { TenantDetail } from './TenantDetail';
import { TenantList } from './TenantList';

/** /platform/tenants lists the tenants, and /platform/tenants/{id} opens one. Tenant onboarding belongs here as "new". */
export const TenantsSection: React.FC<SectionProps> = ({ rest: [id] }) => id ? <TenantDetail id={id} /> : <TenantList />;
