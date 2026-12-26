// Data for the platform console's tests, and a console opened at an address by a signed-in account.
import { render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { PlatformApp } from '../src/components/platform/PlatformApp';
import { platformService } from '../src/services/platformService';
import type { Plan, PlatformTenant, PlatformUser } from '../src/types';

const user = (id: string, role: PlatformUser['role'], overrides: Partial<PlatformUser> = {}): PlatformUser =>
  ({ id, email: `${id}@vendor.test`, role, active: true, mustChangePassword: false, createdAt: '2026-12-01T10:00:00.000Z', ...overrides });

export const ADMIN = user('asha', 'platform-admin');
export const SALES = user('sam', 'platform-sales');
export const makePlatformUser = user;

export const PLANS: Plan[] = [
  { code: 'STARTER', maxLocations: 1, includedSeats: 3, maxActiveMembers: 500, features: ['member-directory', 'class-booking'] },
  { code: 'GROWTH', maxLocations: 3, includedSeats: 10, maxActiveMembers: 5000, features: ['member-directory', 'class-booking', 'facility-ops'] },
  { code: 'ENTERPRISE', maxLocations: 25, includedSeats: 50, maxActiveMembers: 25000, features: ['member-directory', 'support-portal'] }
];

/** An active customer on GROWTH, using a little of everything, unless overridden. */
export function makeTenant(overrides: Partial<PlatformTenant> = {}): PlatformTenant {
  return {
    id: 't-iron', slug: 'iron-works', name: 'Iron Works', status: 'active', isDemo: false, createdAt: '2026-12-01T10:00:00.000Z',
    planCode: 'GROWTH', overrides: { maxSeats: null, maxLocations: null, maxActiveMembers: null },
    limits: { maxSeats: 10, maxLocations: 3, maxActiveMembers: 5000 }, usage: { seats: 4, locations: 2, members: 120 },
    statusChangedAt: null, deletableAfter: null,
    ...overrides
  };
}

/** Opens the console, and waits for the screen's heading. */
export async function openConsole(address: string, signedIn: PlatformUser, heading: string) {
  vi.spyOn(platformService, 'getCurrentUser').mockResolvedValue(signedIn);
  window.history.replaceState(null, '', address);
  const view = render(<PlatformApp />);
  await screen.findByRole('heading', { level: 1, name: heading });
  return view;
}
