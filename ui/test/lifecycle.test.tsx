// A tenant's lifecycle (#27, #28): the console's account status panel, the suspension banner, and a closed studio.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { apiService } from '../src/services/apiService';
import { platformService } from '../src/services/platformService';
import type { PlatformTenant } from '../src/types';
import { makeUser, mockFetch, ok, requests } from './helpers';
import { ADMIN, makeTenant, openConsole, PLANS, SALES } from './platform-helpers';

const dialog = () => screen.getByRole('dialog');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openTenant(tenant: PlatformTenant, signedIn = ADMIN) {
  vi.spyOn(platformService, 'getPlans').mockResolvedValue(PLANS);
  vi.spyOn(platformService, 'getTenant').mockResolvedValue(tenant);
  return openConsole(`/platform/tenants/${tenant.id}`, signedIn, tenant.name);
}

const panel = () => within(screen.getByRole('heading', { name: 'Account status' }).closest('section') as HTMLElement);

describe('the service calls', () => {
  it('reach the lifecycle and export addresses', async () => {
    const fetch = mockFetch({
      'POST /platform/tenants/t1/suspend': ok(makeTenant({ status: 'suspended' })),
      'POST /platform/tenants/t1/offboard': ok(makeTenant({ status: 'offboarding' })),
      'GET /platform/tenants/t1/export': ok({ schemaVersion: 1 })
    });
    expect((await platformService.changeTenantStatus('t1', 'suspend')).status).toBe('suspended');
    expect((await platformService.changeTenantStatus('t1', 'offboard')).status).toBe('offboarding');
    expect(await platformService.getTenantExport('t1')).toEqual({ schemaVersion: 1 });
    expect(requests(fetch)).toEqual(['POST /platform/tenants/t1/suspend', 'POST /platform/tenants/t1/offboard', 'GET /platform/tenants/t1/export']);
  });
});

describe('the account status panel', () => {
  it('suspends an active tenant after confirming, and reactivates it', async () => {
    const change = vi.spyOn(platformService, 'changeTenantStatus')
      .mockRejectedValueOnce(new Error('The tenant could not be suspended'))
      .mockResolvedValueOnce(makeTenant({ status: 'suspended', statusChangedAt: '2026-12-26T10:00:00.000Z' }))
      .mockResolvedValueOnce(makeTenant({ status: 'active', statusChangedAt: '2026-12-26T11:00:00.000Z' }));
    await openTenant(makeTenant());
    expect(panel().getByText('Active.')).toBeInTheDocument();
    expect(panel().queryByRole('button', { name: 'Reactivate' })).not.toBeInTheDocument();
    await userEvent.click(panel().getByRole('button', { name: 'Suspend' }));
    expect(dialog()).toHaveTextContent('Members are not affected.');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await userEvent.click(panel().getByRole('button', { name: 'Suspend' }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Suspend' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('The tenant could not be suspended');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(change).toHaveBeenLastCalledWith('t-iron', 'suspend');
    expect(screen.getByText('Iron Works is suspended.')).toBeInTheDocument();
    expect(panel().getByText(/^Suspended since/)).toBeInTheDocument();
    expect(screen.getAllByText('Suspended').length).toBeGreaterThan(0);

    await userEvent.click(panel().getByRole('button', { name: 'Reactivate' }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Reactivate' }));
    expect(await screen.findByText('Iron Works is active again.')).toBeInTheDocument();
    expect(change).toHaveBeenLastCalledWith('t-iron', 'reactivate');
  });

  it('offboards a tenant, then offers its final export, reactivation, and deletion', async () => {
    const offboarding = makeTenant({ status: 'offboarding', statusChangedAt: '2026-12-26T10:00:00.000Z', deletableAfter: '2027-01-25T10:00:00.000Z' });
    vi.spyOn(platformService, 'changeTenantStatus')
      .mockResolvedValueOnce(offboarding)
      .mockRejectedValueOnce(new Error('The tenant is kept until 2027-01-25T10:00:00.000Z, when its retention window ends'))
      .mockResolvedValueOnce(makeTenant({ status: 'deleted' }));
    await openTenant(makeTenant({ status: 'suspended' }));
    expect(panel().getByText(/^Suspended\./)).toBeInTheDocument();
    await userEvent.click(panel().getByRole('button', { name: 'Start offboarding' }));
    expect(dialog()).toHaveTextContent('Everyone is signed out at once');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Start offboarding' }));
    expect(await screen.findByText('Iron Works is offboarding.')).toBeInTheDocument();
    expect(panel().getByText(/It can be deleted from 25 Jan 2027/)).toBeInTheDocument();
    expect(panel().getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();

    const getExport = vi.spyOn(platformService, 'getTenantExport').mockRejectedValueOnce(new Error('The export could not be generated')).mockResolvedValue({ schemaVersion: 1 });
    const createObjectURL = vi.fn(() => 'blob:export');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await userEvent.click(panel().getByRole('button', { name: 'Download final export' }));
    expect(await panel().findByRole('alert')).toHaveTextContent('The export could not be generated');
    await userEvent.click(panel().getByRole('button', { name: 'Download final export' }));
    expect(await screen.findByText('The final export of Iron Works was downloaded.')).toBeInTheDocument();
    expect(getExport).toHaveBeenCalledWith('t-iron');
    expect(click).toHaveBeenCalled();
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('iron-works-final-export.json');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');

    await userEvent.click(panel().getByRole('button', { name: 'Delete' }));
    expect(dialog()).toHaveAccessibleName('Delete Iron Works and all its data?');
    expect(dialog()).toHaveTextContent('Only once its retention window has ended. Every record of the studio is removed at once');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('when its retention window ends');
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Iron Works and all its data were deleted.')).toBeInTheDocument();
  });

  it('offers nothing for a deleted tenant, and nothing to platform sales', async () => {
    const first = await openTenant(makeTenant({ status: 'deleted' }));
    expect(panel().getByText('Deleted. Nothing more can be changed.')).toBeInTheDocument();
    expect(panel().queryByRole('button')).not.toBeInTheDocument();
    first.unmount();
    await openTenant(makeTenant({ isDemo: true }), SALES);
    expect(screen.queryByRole('heading', { name: 'Account status' })).not.toBeInTheDocument();
  });

  it('words a status that never changed without a date', async () => {
    const first = await openTenant(makeTenant({ status: 'offboarding', deletableAfter: '2027-01-25T10:00:00.000Z' }));
    expect(panel().getByText(/^Offboarding\. Nobody can sign in\./)).toBeInTheDocument();
    first.unmount();
  });
});

describe('the studio app', () => {
  const start = () => {
    vi.spyOn(apiService, 'checkHealth').mockResolvedValue(true);
    vi.spyOn(apiService, 'getMembers').mockResolvedValue([]);
    vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [] });
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
    vi.spyOn(apiService, 'getSetupProgress').mockResolvedValue({ done: [], dismissed: true });
  };

  it('shows staff of a suspended studio the banner, after a restored session and after signing in', async () => {
    start();
    vi.spyOn(apiService, 'studioAvailability').mockResolvedValue('available');
    vi.spyOn(apiService, 'getCurrentUser').mockResolvedValueOnce({ user: makeUser('staff'), csrfToken: 'c', tenantSlug: 'studio', tenantStatus: 'suspended', isDemo: false });
    const first = render(<App />);
    expect(await screen.findByText(/account is suspended/)).toBeInTheDocument();
    first.unmount();

    vi.spyOn(apiService, 'getCurrentUser').mockResolvedValue(null);
    vi.spyOn(apiService, 'login').mockResolvedValue({ user: makeUser('admin'), csrfToken: 'c', tenantSlug: 'studio', tenantStatus: 'suspended', isDemo: false });
    render(<App />);
    await userEvent.type(await screen.findByLabelText('Email address'), 'admin@x.co');
    await userEvent.type(screen.getByLabelText('Password'), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/account is suspended/)).toBeInTheDocument();
  });

  it('says when a studio is no longer available', async () => {
    start();
    vi.spyOn(apiService, 'studioAvailability').mockResolvedValue('closed');
    const current = vi.spyOn(apiService, 'getCurrentUser');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'This studio is no longer available' })).toBeInTheDocument();
    expect(current).not.toHaveBeenCalled();
  });
});
