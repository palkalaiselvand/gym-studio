// The console's screens. The navigation, the addresses (/platform/{path}), and the check of the role all come from
// this list. The API decides what a role may do; this keeps the console from offering what it would refuse.
//
// To add a screen (demo management, diagnostics, ...), add an entry and its component. `rest` holds the parts of the
// address after the path: /platform/tenants/{id} gives ['{id}'].
import type { FC } from 'react';
import { Building2, KeyRound, Layers, ScrollText, Users, type LucideIcon } from 'lucide-react';
import type { PlatformRole } from '../../types';
import { AuditSection } from './AuditSection';
import { ChangePassword } from './ChangePassword';
import { PlansSection } from './PlansSection';
import { TenantsSection } from './TenantsSection';
import { UsersSection } from './UsersSection';

export interface SectionProps {
  rest: string[];
}

export interface ConsoleSection {
  path: string;
  label: string;
  /** Its name for platform sales, when that differs. */
  salesLabel?: string;
  icon: LucideIcon;
  roles: readonly PlatformRole[];
  Component: FC<SectionProps>;
  /** Opened from somewhere other than the navigation. */
  isHidden?: boolean;
}

const EVERYONE = ['platform-admin', 'platform-sales'] as const;
const ADMINS = ['platform-admin'] as const;

export const SECTIONS: readonly ConsoleSection[] = [
  { path: 'tenants', label: 'Tenants', salesLabel: 'Demo tenants', icon: Building2, roles: EVERYONE, Component: TenantsSection },
  { path: 'plans', label: 'Plans', icon: Layers, roles: ADMINS, Component: PlansSection },
  { path: 'users', label: 'Platform users', icon: Users, roles: ADMINS, Component: UsersSection },
  { path: 'audit', label: 'Audit log', icon: ScrollText, roles: ADMINS, Component: AuditSection },
  { path: 'password', label: 'Change password', icon: KeyRound, roles: EVERYONE, Component: ChangePassword, isHidden: true }
];

export const sectionLabel = ({ label, salesLabel }: ConsoleSection, role: PlatformRole): string =>
  role === 'platform-sales' ? salesLabel ?? label : label;

/** What an address opens: /platform itself opens the first section. Undefined when there is no such screen. */
export function findSection(address: string): { section: ConsoleSection; rest: string[] } | undefined {
  const [path = SECTIONS[0].path, ...rest] = address.split('?')[0].split('/').slice(2).filter(Boolean);
  const section = SECTIONS.find((candidate) => candidate.path === path);
  return section && { section, rest };
}
