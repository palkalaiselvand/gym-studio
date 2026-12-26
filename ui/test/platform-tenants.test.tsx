// Tenants in the console (#20, #22): the list, one tenant, and its plan and limits. Metadata and counts only.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { platformService } from '../src/services/platformService';
import type { TenantMetrics } from '../src/types';
import { deferred } from './helpers';
import { ADMIN, makeTenant, openConsole, PLANS, SALES, makeDemo } from './platform-helpers';

const dialog = () => screen.getByRole('dialog');
const saveInDialog = (name: string) => userEvent.click(within(dialog()).getByRole('button', { name }));

const quietMetrics = (): TenantMetrics => ({
  tenantId: 't-iron', totals: { requests: 0, errors: 0 }, usage: makeTenant().usage, limits: makeTenant().limits,
  hours: Array.from({ length: 24 }, (_, index) => ({ hour: new Date(Date.UTC(2026, 11, 26, index)).toISOString(), requests: 0, errors: 0 }))
});

beforeEach(() => {
  vi.spyOn(platformService, 'getPlans').mockResolvedValue(PLANS);
  vi.spyOn(platformService, 'getTenantMetrics').mockResolvedValue(quietMetrics());
});

describe('the tenant list', () => {
  it('shows each tenant with its metadata and usage', async () => {
    vi.spyOn(platformService, 'getTenants').mockResolvedValue([
      makeTenant({ limits: { maxSeats: 4, maxLocations: 1, maxActiveMembers: 5000 } }),
      makeTenant({ id: 't-demo', slug: 'demo-acme', name: 'Acme demo', isDemo: true, status: 'suspended', planCode: 'STARTER' })
    ]);
    await openConsole('/platform/tenants', ADMIN, 'Tenants');
    const row = (await screen.findByRole('link', { name: 'Iron Works' })).closest('tr') as HTMLElement;
    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Iron Works/t/iron-works', 'Active', 'Growth', '4 of 4 Full', '2 of 1 Over limit', '120 of 5,000', '1 Dec 2026'
    ]);
    const demo = screen.getByRole('link', { name: 'Acme demo' }).closest('tr') as HTMLElement;
    expect(within(demo).getByText('Demo')).toBeInTheDocument();
    expect(within(demo).getByText('Suspended')).toBeInTheDocument();
    expect(screen.getByText('1 tenant and 1 demo')).toBeInTheDocument();
  });

  it('counts demos apart from tenants (#34)', async () => {
    vi.spyOn(platformService, 'getTenants').mockResolvedValue([makeDemo(), makeDemo({ id: 't-two', name: 'Two (demo)' })]);
    await openConsole('/platform/tenants', SALES, 'Demo tenants');
    expect(await screen.findByText('2 demos')).toBeInTheDocument();
  });

  it('finds tenants by name or address', async () => {
    vi.spyOn(platformService, 'getTenants').mockResolvedValue([makeTenant(), makeTenant({ id: 't2', slug: 'lotus', name: 'Yoga House' })]);
    await openConsole('/platform', ADMIN, 'Tenants');
    const search = await screen.findByLabelText('Search by name or address');
    await userEvent.type(search, 'LOTUS');
    expect(screen.getByText('1 tenant')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Yoga House' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Iron Works' })).not.toBeInTheDocument();
    await userEvent.type(search, 'x');
    expect(screen.getByText('No tenant matches your search.')).toBeInTheDocument();
  });

  it('says when there are none, for each role, and when they could not be loaded', async () => {
    vi.spyOn(platformService, 'getTenants').mockRejectedValueOnce(new Error('Tenants could not be loaded')).mockResolvedValue([]);
    const first = await openConsole('/platform', ADMIN, 'Tenants');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('There are no tenants yet.')).toBeInTheDocument();
    first.unmount();
    await openConsole('/platform/tenants', SALES, 'Demo tenants');
    expect(await screen.findByText('There are no demo tenants yet.')).toBeInTheDocument();
  });
});

describe('a tenant', () => {
  it('shows platform sales a demo without anything to change', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeTenant({ id: 't-demo', name: 'Acme demo', isDemo: true }));
    await openConsole('/platform/tenants/t-demo', SALES, 'Acme demo');
    expect(screen.getByText('Demo, with sample data only')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Plan and limits' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Audit log of this tenant' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← All demos' })).toHaveAttribute('href', '/platform/demos');
    expect(platformService.getPlans).not.toHaveBeenCalled();
  });

  it('says why platform sales cannot open a customer', async () => {
    vi.spyOn(platformService, 'getTenant').mockRejectedValue(new Error('You can open demo tenants only'));
    await openConsole('/platform/tenants/t-iron', SALES, 'Tenant');
    expect(await screen.findByRole('alert')).toHaveTextContent('You can open demo tenants only');
  });

  it('links an administrator to the audit log of this tenant, and reports plans that cannot be loaded', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeTenant());
    vi.spyOn(platformService, 'getPlans').mockRejectedValueOnce(new Error('Plans are down'));
    await openConsole('/platform/tenants/t-iron', ADMIN, 'Iron Works');
    expect(screen.getByText('Customer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Audit log of this tenant' })).toHaveAttribute('href', '/platform/audit?tenantId=t-iron');
    expect(await screen.findByRole('alert')).toHaveTextContent('Plans are down');
  });
});

describe('the traffic of a tenant', () => {
  const busyMetrics = (): TenantMetrics => {
    const metrics = quietMetrics();
    metrics.hours[3] = { ...metrics.hours[3], requests: 40, errors: 0 };
    metrics.hours[20] = { ...metrics.hours[20], requests: 160, errors: 4 };
    return { ...metrics, totals: { requests: 200, errors: 4 } };
  };
  const section = () => screen.getByRole('region', { name: 'Requests in the last 24 hours' });

  it('shows the totals and the busy hours, newest first, to an administrator', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeTenant());
    vi.spyOn(platformService, 'getTenantMetrics').mockResolvedValue(busyMetrics());
    await openConsole('/platform/tenants/t-iron', ADMIN, 'Iron Works');
    await within(section()).findByText('Error rate');
    expect(platformService.getTenantMetrics).toHaveBeenCalledWith('t-iron');
    const facts = within(section()).getAllByRole('definition').map((fact) => fact.textContent);
    expect(facts).toEqual(['200', '4', '2%']);
    expect(within(section()).getByText('Hours without requests are left out.')).toBeInTheDocument();
    const rows = within(screen.getByRole('region', { name: 'Requests per hour' })).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell').slice(1, 3).map((cell) => cell.textContent))).toEqual([['160', '4'], ['40', '0']]);
    expect(rows[0].querySelector('time')).toHaveAttribute('dateTime', '2026-12-26T20:00:00.000Z');
    expect((rows[0].querySelector('.pc-bar') as HTMLElement).style.width).toBe('100%');
    expect((rows[1].querySelector('.pc-bar') as HTMLElement).style.width).toBe('25%');
  });

  it('says when there were no requests, and shows the error rate as 0%', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeTenant());
    await openConsole('/platform/tenants/t-iron', ADMIN, 'Iron Works');
    expect(await within(section()).findByText('No requests in the last 24 hours.')).toBeInTheDocument();
    expect(within(section()).getAllByRole('definition').map((fact) => fact.textContent)).toEqual(['0', '0', '0%']);
  });

  it('reports metrics that cannot be loaded, and loads them again', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeTenant());
    const load = vi.spyOn(platformService, 'getTenantMetrics')
      .mockRejectedValueOnce(new Error('Metrics are down'))
      .mockResolvedValueOnce(quietMetrics())
      .mockRejectedValueOnce(new Error('Still down'))
      .mockResolvedValueOnce(busyMetrics());
    await openConsole('/platform/tenants/t-iron', ADMIN, 'Iron Works');
    expect(await within(section()).findByRole('alert')).toHaveTextContent('The metrics could not be loadedMetrics are down');
    await userEvent.click(within(section()).getByRole('button', { name: 'Try again' }));
    await within(section()).findByText('No requests in the last 24 hours.');
    await userEvent.click(within(section()).getByRole('button', { name: 'Load again' }));
    expect(await within(section()).findByRole('alert')).toHaveTextContent('The metrics could not be loaded again. Still down');
    expect(within(section()).getByText('No requests in the last 24 hours.')).toBeInTheDocument();
    await userEvent.click(within(section()).getByRole('button', { name: 'Load again' }));
    await within(section()).findByText('Hours without requests are left out.');
    expect(within(section()).queryByRole('alert')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('is not shown to platform sales', async () => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(makeDemo());
    await openConsole('/platform/tenants/t-acme', SALES, 'Acme Fitness (demo)');
    expect(screen.queryByRole('region', { name: 'Requests in the last 24 hours' })).not.toBeInTheDocument();
    expect(platformService.getTenantMetrics).not.toHaveBeenCalled();
  });
});

describe('the plan of a tenant', () => {
  const open = async (tenant = makeTenant()) => {
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(tenant);
    await openConsole('/platform/tenants/t-iron', ADMIN, 'Iron Works');
    await screen.findByRole('combobox', { name: 'Plan' });
  };
  const choose = async (plan: string) => {
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Plan' }), plan);
    await userEvent.click(screen.getByRole('button', { name: 'Change plan' }));
  };

  it('says what a smaller plan takes away before changing it, and keeps the focus in the dialog', async () => {
    await open();
    const slow = deferred<ReturnType<typeof makeTenant>>();
    const change = vi.spyOn(platformService, 'changeTenantPlan').mockRejectedValueOnce(new Error('The plan could not be changed')).mockReturnValue(slow.promise);
    await choose('Growth');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await choose('Starter');
    expect(screen.getByRole('dialog', { name: 'Move Iron Works to Starter?' })).toHaveFocus();
    expect(within(dialog()).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Staff seats: 10 → 3', 'Locations: 3 → 1', 'Members: 5,000 → 500', 'Turned off: Facility operations',
      '4 seats in use, above the new limit of 3. They stay, but no more can be added.',
      '2 locations in use, above the new limit of 1. They stay, but no more can be added.'
    ]);

    // Tab goes round inside the dialog, in both directions, also from the dialog itself.
    const [cancel, confirm] = within(dialog()).getAllByRole('button');
    await userEvent.tab({ shift: true });
    expect(confirm).toHaveFocus();
    await userEvent.tab();
    expect(cancel).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(confirm).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(cancel).toHaveFocus();
    // Pressing beside the dialog neither closes it nor takes the focus; pressing inside works as usual.
    const backdrop = dialog().parentElement!;
    expect(fireEvent.mouseDown(backdrop)).toBe(false);
    expect(fireEvent.mouseDown(dialog())).toBe(true);
    expect(cancel).toHaveFocus();

    await saveInDialog('Change plan');
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('The plan could not be changed');
    await saveInDialog('Change plan');
    await saveInDialog('Change plan');
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith('t-iron', 'STARTER');
    await act(async () => slow.resolve(makeTenant({ planCode: 'STARTER', limits: { maxSeats: 3, maxLocations: 1, maxActiveMembers: 500 } })));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Iron Works is on the Starter plan now.')).toBeInTheDocument();
    expect(screen.getByText('4 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change plan' })).toHaveFocus();
  });

  it('says what a bigger plan adds, and changes nothing when cancelled', async () => {
    await open(makeTenant({ overrides: { maxSeats: 12, maxLocations: null, maxActiveMembers: null }, limits: { maxSeats: 12, maxLocations: 3, maxActiveMembers: 5000 } }));
    const change = vi.spyOn(platformService, 'changeTenantPlan');
    await choose('Enterprise');
    // The tenant's own seats win over the plan's, so they do not change.
    expect(within(dialog()).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Locations: 3 → 25', 'Members: 5,000 → 25,000', 'Turned on: Support portal', 'Turned off: Class booking, Facility operations'
    ]);
    await userEvent.keyboard('a{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it('saves the tenant’s own limits, and asks first when one is below what is in use', async () => {
    await open(makeTenant({ overrides: { maxSeats: 12, maxLocations: 5, maxActiveMembers: 9000 } }));
    const save = vi.spyOn(platformService, 'changeTenantLimits')
      .mockRejectedValueOnce(new Error('The limits could not be changed'))
      .mockImplementation(async (_id, overrides) => makeTenant({ overrides }));
    const seats = screen.getByLabelText('Staff seats (plan: 10)');
    expect(seats).toHaveValue(12);
    await userEvent.clear(seats);
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The limits could not be changed');
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(save).toHaveBeenLastCalledWith('t-iron', { maxSeats: null, maxLocations: 5, maxActiveMembers: 9000 });
    expect(await screen.findByText('The limits of Iron Works were saved.')).toBeInTheDocument();

    const members = screen.getByLabelText('Members (plan: 5,000)');
    await userEvent.clear(members);
    await userEvent.type(members, '100');
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(dialog()).toHaveTextContent('120 members in use, above the new limit of 100.');
    await saveInDialog('Cancel');
    expect(save).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    await saveInDialog('Save limits');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(save).toHaveBeenLastCalledWith('t-iron', { maxSeats: null, maxLocations: 5, maxActiveMembers: 100 });
  });
});
