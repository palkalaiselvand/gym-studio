// What a studio's administrator sees of the plan: seats used (#23), and locations up to the limit (#24).
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationsPanel } from '../src/components/admin/LocationsPanel';
import { SeatUsage } from '../src/components/admin/SeatUsage';
import { apiService } from '../src/services/apiService';
import type { StudioLocation, TenantPlanSummary } from '../src/types';
import { timeZones } from '../src/utils/timeZones';
import { deferred, fail, makePlanSummary, mockFetch, ok, requests } from './helpers';

const main: StudioLocation = {
  id: 'LOC-1', name: 'Indiranagar', timezone: 'Asia/Kolkata', address: '12 Main Road', cityStateZip: 'Bengaluru 560038', phone: '', email: '',
  hours: { weekdays: '6-22', saturday: '', sunday: '' }, isMain: true, createdAt: 'c'
};

describe('SeatUsage', () => {
  it('shows the seats used, counts again when the accounts change, and says what to do when they are full', async () => {
    const getPlan = vi.spyOn(apiService, 'getPlanSummary').mockResolvedValueOnce(makePlanSummary()).mockResolvedValue(makePlanSummary({ seats: 3 }));
    const { rerender } = render(<SeatUsage activeAccounts={0} />);
    expect(screen.getByRole('status')).toHaveTextContent('Counting seats…');
    expect(await screen.findByText('1 of 3 seats used.')).toBeInTheDocument();
    expect(screen.queryByText(/contact your provider/)).not.toBeInTheDocument();
    rerender(<SeatUsage activeAccounts={2} />);
    expect(await screen.findByText('3 of 3 seats used.')).toBeInTheDocument();
    expect(screen.getByText(/contact your provider to add seats/)).toBeInTheDocument();
    expect(getPlan).toHaveBeenCalledTimes(2);
  });

  it('says when it could not be loaded, and ignores answers after unmounting', async () => {
    vi.spyOn(apiService, 'getPlanSummary').mockRejectedValueOnce(new Error('down'));
    const failed = render(<SeatUsage activeAccounts={0} />);
    expect(await screen.findByText('Seat usage could not be loaded.')).toBeInTheDocument();
    failed.unmount();
    const [late, lateFailure] = [deferred<TenantPlanSummary>(), deferred<TenantPlanSummary>()];
    vi.spyOn(apiService, 'getPlanSummary').mockReturnValueOnce(late.promise).mockReturnValueOnce(lateFailure.promise);
    render(<SeatUsage activeAccounts={0} />).unmount();
    render(<SeatUsage activeAccounts={0} />).unmount();
    await act(async () => { late.resolve(makePlanSummary()); lateFailure.reject(new Error('late')); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('LocationsPanel', () => {
  beforeEach(() => {
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([main]);
    vi.spyOn(apiService, 'getPlanSummary').mockResolvedValue(makePlanSummary({}, { maxLocations: 2 }));
  });

  it('adds a location up to the limit', async () => {
    const create = vi.spyOn(apiService, 'createLocation')
      .mockRejectedValueOnce(new Error('Location limit reached (2 of 2).'))
      .mockRejectedValueOnce('boom')
      .mockImplementation(async (input) => ({ ...main, ...input, id: 'LOC-2', isMain: false, address: '', cityStateZip: '' }) as StudioLocation);
    render(<LocationsPanel onBack={vi.fn()} />);
    expect(await screen.findByText('1 of 2 locations used.')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Indiranagar Main 12 Main Road, Bengaluru 560038 Not set/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add a location' }));
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(screen.getByLabelText('Time zone')).toHaveValue('Asia/Kolkata');
    expect(screen.queryByText(/This is your main location/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Name'), 'Whitefield');
    await userEvent.type(screen.getByLabelText('Email'), 'white@x.co');
    await userEvent.type(screen.getByLabelText('Sunday hours'), 'Closed');
    await userEvent.selectOptions(screen.getByLabelText('Time zone'), 'Asia/Dubai');
    const add = screen.getByRole('button', { name: 'Add location' });
    await userEvent.click(add);
    expect(await screen.findByRole('alert')).toHaveTextContent('Location limit reached (2 of 2).');
    await userEvent.click(add);
    expect(await screen.findByText('The location could not be saved.')).toBeInTheDocument();
    await userEvent.click(add);
    expect(await screen.findByText('Whitefield was added.')).toBeInTheDocument();
    expect(create).toHaveBeenLastCalledWith({
      name: 'Whitefield', timezone: 'Asia/Dubai', address: '', cityStateZip: '', phone: '', email: 'white@x.co',
      hours: { weekdays: '', saturday: '', sunday: 'Closed' }
    });
    expect(screen.getByRole('row', { name: /Whitefield Not set white@x\.co Asia\/Dubai/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Locations' })).toHaveFocus();
    // The plan's limit is reached now.
    expect(screen.getByText('2 of 2 locations used.')).toBeInTheDocument();
    expect(screen.getByText('Contact your provider to add more.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a location' })).not.toBeInTheDocument();
  });

  it('edits a location, and changes nothing when cancelled', async () => {
    const other = { ...main, id: 'LOC-2', name: 'Whitefield', isMain: false };
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([main, other]);
    const update = vi.spyOn(apiService, 'updateLocation').mockImplementation(async (_id, changes) => ({ ...main, ...changes }) as StudioLocation);
    render(<LocationsPanel onBack={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Indiranagar' }));
    expect(screen.getByText(/This is your main location/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Indiranagar' }));
    await userEvent.type(screen.getByLabelText('Phone'), '080 5550 100');
    await userEvent.click(screen.getByRole('button', { name: 'Save location' }));
    expect(await screen.findByText('Indiranagar was saved.')).toBeInTheDocument();
    const { id, isMain, createdAt, ...fields } = main;
    expect(update).toHaveBeenCalledWith(id, { ...fields, phone: '080 5550 100' });
    expect([isMain, createdAt]).toEqual([true, 'c']);
    expect(screen.getByRole('button', { name: 'Edit Whitefield' })).toBeInTheDocument();
  });

  it('reports a failed load, tries again, and goes back to the directory', async () => {
    vi.spyOn(apiService, 'getLocations').mockRejectedValueOnce(new Error('Locations are down')).mockRejectedValueOnce('boom').mockResolvedValue([main]);
    const onBack = vi.fn();
    render(<LocationsPanel onBack={onBack} />);
    expect(screen.getByText('Loading locations…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Locations are down');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Please try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('1 of 2 locations used.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('ignores answers after unmounting', async () => {
    const [late, lateFailure] = [deferred<StudioLocation[]>(), deferred<StudioLocation[]>()];
    vi.spyOn(apiService, 'getLocations').mockReturnValueOnce(late.promise).mockReturnValueOnce(lateFailure.promise);
    render(<LocationsPanel onBack={vi.fn()} />).unmount();
    render(<LocationsPanel onBack={vi.fn()} />).unmount();
    await act(async () => { late.resolve([main]); lateFailure.reject(new Error('late')); });
    expect(screen.queryByText(/locations used/)).not.toBeInTheDocument();
  });
});

describe('the requests', () => {
  it('ask for the plan and the locations of the session’s studio, and send changes', async () => {
    const mock = mockFetch({
      'GET /plan': ok(makePlanSummary()), 'GET /locations': ok([main]), 'POST /locations': ok(main, 201),
      'PATCH /locations/LOC-1': fail('Enter a valid email address')
    });
    expect((await apiService.getPlanSummary()).usage.seats).toBe(1);
    expect(await apiService.getLocations()).toEqual([main]);
    expect(await apiService.createLocation({ name: 'New' })).toEqual(main);
    await expect(apiService.updateLocation('LOC-1', { email: 'x' })).rejects.toThrow('Enter a valid email address');
    expect(requests(mock)).toEqual(['GET /plan', 'GET /locations', 'POST /locations', 'PATCH /locations/LOC-1']);
    expect(JSON.parse((mock.mock.calls[2][1] as RequestInit).body as string)).toEqual({ name: 'New' });
  });
});

describe('timeZones', () => {
  it('offers India by its current name, and keeps a zone the browser does not list', () => {
    const zones = timeZones('Etc/GMT-5');
    expect(zones).toEqual(expect.arrayContaining(['Asia/Kolkata', 'UTC', 'Etc/GMT-5', 'Europe/London']));
    expect(zones).not.toContain('Asia/Calcutta');
    expect(new Set(zones).size).toBe(zones.length);
  });
});
