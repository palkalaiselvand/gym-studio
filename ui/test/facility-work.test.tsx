// The facility work panel (#73): assets, preventive maintenance schedules, and cleaning rounds.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FacilityOperationsPanel } from '../src/components/admin/FacilityOperationsPanel';
import { FacilityWorkPanel } from '../src/components/admin/FacilityWorkPanel';
import { apiService } from '../src/services/apiService';
import type { FacilityAsset, HygieneAreaStatus, HygieneBoard, MaintenanceScheduleView, StudioLocation } from '../src/types';

const asset = (id: string, overrides: Partial<FacilityAsset> = {}): FacilityAsset => ({
  id, locationId: 'LOC-1', tagCode: `TAG-${id}`, category: 'Cardio', make: 'Woodway', model: 'Curve', serialNumber: 'SN', commissionDate: '2024-01-01',
  warrantyExpiration: '2030-01-01', status: 'Operational', locationZone: 'Deck', locationFloor: '1', hasIoT: false, totalRunHours: 0,
  createdAt: 'c', updatedAt: 'u', ...overrides
});
const schedule = (id: string, overrides: Partial<MaintenanceScheduleView> = {}): MaintenanceScheduleView => ({
  id, locationId: 'LOC-1', assetId: 'A1', assetTag: 'TAG-A1', title: `Check ${id}`, intervalDays: 30, checklist: ['Belt', 'Deck'],
  nextDueOn: '2027-01-01', active: true, createdAt: 'c', completions: [], overdue: false, ...overrides
});
const area = (id: string, overrides: Partial<HygieneAreaStatus> = {}): HygieneAreaStatus => ({
  id, locationId: 'LOC-1', name: `Area ${id}`, intervalMinutes: 60, active: true, createdAt: 'c', lastCleanedAt: null,
  dueAt: '2026-12-26T10:00:00.000Z', overdue: false, ...overrides
});
const site = (id: string, name: string): StudioLocation => ({
  id, name, timezone: 'UTC', address: '', cityStateZip: '', phone: '', email: '', hours: { weekdays: '', saturday: '', sunday: '' }, isMain: id === 'LOC-1', createdAt: 'c'
});

function load({ assets = [asset('A1')], schedules = [schedule('S1')], hygiene = { areas: [area('H1')], recent: [] } as HygieneBoard, locations = [site('LOC-1', 'Downtown')] } = {}) {
  vi.spyOn(apiService, 'getFacilityAssets').mockResolvedValue(assets);
  vi.spyOn(apiService, 'getMaintenanceSchedules').mockResolvedValue(schedules);
  vi.spyOn(apiService, 'getHygieneBoard').mockResolvedValue(hygiene);
  vi.spyOn(apiService, 'getLocations').mockResolvedValue(locations);
}

const section = (name: string) => within(screen.getByRole('region', { name }));

describe('FacilityWorkPanel', () => {
  const onToast = vi.fn();
  beforeEach(() => onToast.mockReset());

  it('loads, reports a failed load, retries, and goes back', async () => {
    load();
    vi.spyOn(apiService, 'getFacilityAssets').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom').mockResolvedValue([asset('A1')]);
    const onBack = vi.fn();
    render(<FacilityWorkPanel canEdit onBack={onBack} onToast={onToast} />);
    expect(screen.getByText('Loading the facility work…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The facility work could not be loaded.'));
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('cell', { name: 'TAG-A1' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(onBack).toHaveBeenCalled();
  });

  it('keeps the last data after a failed reload, and ignores loads that end after closing', async () => {
    load();
    const late = vi.spyOn(apiService, 'getHygieneBoard');
    const panel = render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    await screen.findByRole('cell', { name: 'TAG-A1' });
    vi.spyOn(apiService, 'logHygieneClean').mockResolvedValue({} as never);
    late.mockRejectedValueOnce(new Error('Board down'));
    await userEvent.click(screen.getByRole('button', { name: 'Log a clean of Area H1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This page may be out of date. Board down');
    expect(screen.getByRole('cell', { name: 'TAG-A1' })).toBeInTheDocument();

    let finish!: () => void;
    late.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ areas: [], recent: [] }); }));
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    panel.unmount();
    await act(async () => finish());
    late.mockRejectedValueOnce(new Error('late'));
    const again = render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    again.unmount();
  });

  it('shows franchise owners the lists without forms or buttons', async () => {
    load({ hygiene: { areas: [area('H1', { overdue: true })], recent: [] } });
    render(<FacilityWorkPanel canEdit={false} onBack={vi.fn()} onToast={onToast} />);
    await screen.findByRole('cell', { name: 'TAG-A1' });
    expect(screen.queryByRole('form', { name: 'New asset' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit TAG-A1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /log a clean/i })).not.toBeInTheDocument();
    expect(section('Cleaning rounds').getByText('Due now')).toBeInTheDocument();
  });

  it('shows empty lists', async () => {
    load({ assets: [], schedules: [], hygiene: { areas: [], recent: [] } });
    render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    expect(await screen.findByText('There are no assets yet.')).toBeInTheDocument();
    expect(screen.getByText('There are no maintenance schedules yet.')).toBeInTheDocument();
    expect(screen.getByText('No areas are on the cleaning rounds yet.')).toBeInTheDocument();
    expect(screen.getByText('No cleans were logged in the last day.')).toBeInTheDocument();
    // Without an asset there is nothing to schedule.
    expect(screen.queryByRole('form', { name: 'New maintenance schedule' })).not.toBeInTheDocument();
  });
});

describe('assets', () => {
  const onToast = vi.fn();

  it('adds an asset, and edits one with its status and location', async () => {
    load({ locations: [site('LOC-1', 'Downtown'), site('LOC-2', 'Uptown')], assets: [asset('A1'), asset('A2', { locationId: 'LOC-2' })] });
    const create = vi.spyOn(apiService, 'createFacilityAsset').mockRejectedValueOnce(new Error('Another asset has that tag')).mockResolvedValue(asset('NEW'));
    const update = vi.spyOn(apiService, 'updateFacilityAsset').mockRejectedValueOnce(new Error('Another asset has that tag')).mockRejectedValueOnce('boom')
      .mockResolvedValue(asset('A1'));
    render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    await screen.findByRole('cell', { name: 'TAG-A1' });
    const assets = section('Assets');
    expect(assets.getAllByText('Uptown')).not.toHaveLength(0);

    const form = within(screen.getByRole('form', { name: 'New asset' }));
    await userEvent.type(form.getByLabelText('Tag'), 'TRD-9');
    await userEvent.type(form.getByLabelText('Make'), 'Matrix');
    await userEvent.type(form.getByLabelText('Model'), 'T7');
    await userEvent.selectOptions(form.getByLabelText('Category'), 'Strength');
    await userEvent.type(form.getByLabelText('Serial number'), 'SN-9');
    await userEvent.type(form.getByLabelText('Zone'), 'Floor A');
    await userEvent.type(form.getByLabelText('Floor'), '2');
    await userEvent.type(form.getByLabelText('In service since'), '2025-02-03');
    await userEvent.type(form.getByLabelText('Warranty ends'), '2028-02-03');
    await userEvent.selectOptions(form.getByLabelText('Asset location'), 'LOC-2');
    await userEvent.click(form.getByLabelText('Reports its own use'));
    await userEvent.click(form.getByRole('button', { name: /add asset/i }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Facility not changed', 'Another asset has that tag', 'error'));
    expect(form.getByLabelText('Tag')).toHaveValue('TRD-9');
    await userEvent.click(form.getByRole('button', { name: /add asset/i }));
    expect(create).toHaveBeenCalledWith({
      locationId: 'LOC-2', tagCode: 'TRD-9', category: 'Strength', make: 'Matrix', model: 'T7', serialNumber: 'SN-9', commissionDate: '2025-02-03',
      warrantyExpiration: '2028-02-03', locationZone: 'Floor A', locationFloor: '2', hasIoT: true
    });
    expect(onToast).toHaveBeenCalledWith('Facility updated', 'TRD-9 was added.', 'success');
    await waitFor(() => expect(form.getByLabelText('Tag')).toHaveValue(''));

    await userEvent.click(assets.getByRole('button', { name: 'Edit TAG-A1' }));
    const editing = within(screen.getByRole('form', { name: 'Edit asset' }));
    expect(editing.getByLabelText('Tag')).toHaveValue('TAG-A1');
    await userEvent.selectOptions(editing.getByLabelText('Status'), 'Decommissioned');
    await userEvent.click(editing.getByRole('button', { name: /save asset/i }));
    expect(onToast).toHaveBeenLastCalledWith('Facility not changed', 'Another asset has that tag', 'error');
    await userEvent.click(editing.getByRole('button', { name: /save asset/i }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Facility not changed', 'The change could not be saved.', 'error'));
    await userEvent.click(editing.getByRole('button', { name: /save asset/i }));
    expect(update).toHaveBeenLastCalledWith('A1', expect.objectContaining({ tagCode: 'TAG-A1', status: 'Decommissioned', locationId: 'LOC-1' }));
    expect(await screen.findByRole('form', { name: 'New asset' })).toBeInTheDocument();

    await userEvent.click(assets.getByRole('button', { name: 'Edit TAG-A2' }));
    await userEvent.click(screen.getByRole('button', { name: /stop editing/i }));
    expect(screen.getByRole('form', { name: 'New asset' })).toBeInTheDocument();
  });
});

describe('maintenance schedules', () => {
  const onToast = vi.fn();

  it('adds a schedule with a checklist of non-empty lines, for an asset still in service', async () => {
    load({ assets: [asset('OLD', { status: 'Decommissioned' }), asset('A1')] });
    const create = vi.spyOn(apiService, 'createMaintenanceSchedule').mockResolvedValue(schedule('NEW'));
    render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    await screen.findByText('Check S1');
    const form = within(screen.getByRole('form', { name: 'New maintenance schedule' }));
    expect(form.queryByRole('option', { name: 'TAG-OLD' })).not.toBeInTheDocument();
    await userEvent.type(form.getByLabelText('Title'), 'Cable check');
    await userEvent.clear(form.getByLabelText('Every (days)'));
    await userEvent.type(form.getByLabelText('Every (days)'), '7');
    await userEvent.type(form.getByLabelText('First due'), '2027-03-01');
    await userEvent.type(form.getByLabelText('Checklist, one step per line'), 'Inspect cable{enter}{enter}  Test stop  ');
    await userEvent.click(form.getByRole('button', { name: /add schedule/i }));
    expect(create).toHaveBeenCalledWith({ assetId: 'A1', title: 'Cable check', intervalDays: 7, nextDueOn: '2027-03-01', checklist: ['Inspect cable', 'Test stop'] });
    await waitFor(() => expect(form.getByLabelText('Title')).toHaveValue(''));

    vi.spyOn(apiService, 'createMaintenanceSchedule').mockRejectedValueOnce(new Error('The asset is decommissioned'));
    await userEvent.type(form.getByLabelText('Title'), 'Again');
    await userEvent.type(form.getByLabelText('Checklist, one step per line'), 'Look');
    await userEvent.selectOptions(form.getByLabelText('Asset'), 'A1');
    await userEvent.click(form.getByRole('button', { name: /add schedule/i }));
    await waitFor(() => expect(form.getByLabelText('Title')).toHaveValue('Again'));
  });

  it('works through a checklist, pauses and resumes, and shows overdue and last done', async () => {
    load({
      schedules: [
        schedule('S1', { overdue: true, completions: [{ completedOn: '2026-11-01', at: 'a', by: 'sam@x.co', notes: '', photoUrls: [] }] }),
        schedule('S2', { active: false })
      ]
    });
    const complete = vi.spyOn(apiService, 'completeMaintenanceSchedule').mockRejectedValueOnce(new Error('Tick every step')).mockResolvedValue(schedule('S1'));
    const update = vi.spyOn(apiService, 'updateMaintenanceSchedule').mockResolvedValue(schedule('S1'));
    render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    await screen.findByText('Check S1');
    const list = section('Maintenance schedules');
    expect(list.getByText('Overdue')).toBeInTheDocument();
    expect(list.getByText(/Last done 2026-11-01 by sam@x.co/)).toBeInTheDocument();
    expect(list.getByText('Paused')).toBeInTheDocument();

    await userEvent.click(list.getByRole('button', { name: 'Work through checklist' }));
    const checklist = within(list.getByRole('group', { name: 'Checklist for Check S1' }));
    const done = checklist.getByRole('button', { name: /mark done/i });
    expect(done).toBeDisabled();
    await userEvent.click(checklist.getByLabelText('Belt'));
    await userEvent.click(checklist.getByLabelText('Belt'));
    await userEvent.click(checklist.getByLabelText('Belt'));
    await userEvent.click(checklist.getByLabelText('Deck'));
    await userEvent.type(checklist.getByLabelText('Notes'), 'Fine');
    await userEvent.click(done);
    expect(complete).toHaveBeenCalledWith('S1', { checkedItems: ['Belt', 'Deck'], notes: 'Fine' });
    expect(list.getByRole('group', { name: 'Checklist for Check S1' })).toBeInTheDocument();
    await userEvent.click(done);
    await waitFor(() => expect(list.queryByRole('group', { name: 'Checklist for Check S1' })).not.toBeInTheDocument());

    await userEvent.click(list.getByRole('button', { name: 'Work through checklist' }));
    await userEvent.click(list.getByRole('button', { name: 'Cancel' }));
    expect(list.queryByRole('group')).not.toBeInTheDocument();

    await userEvent.click(list.getByRole('button', { name: 'Pause' }));
    expect(update).toHaveBeenCalledWith('S1', { assetId: 'A1', title: 'Check S1', intervalDays: 30, checklist: ['Belt', 'Deck'], nextDueOn: '2027-01-01', active: false });
    await userEvent.click(list.getByRole('button', { name: 'Resume' }));
    expect(update).toHaveBeenLastCalledWith('S2', expect.objectContaining({ active: true }));
  });
});

describe('cleaning rounds', () => {
  const onToast = vi.fn();

  it('adds an area at a location, logs cleans, takes areas off and on the rounds, and lists recent cleans', async () => {
    load({
      locations: [site('LOC-1', 'Downtown'), site('LOC-2', 'Uptown')],
      hygiene: {
        areas: [area('H1', { lastCleanedAt: '2026-12-26T09:00:00.000Z' }), area('H2', { active: false })],
        recent: [
          { id: 'L1', locationId: 'LOC-1', areaId: 'H1', at: '2026-12-26T09:00:00.000Z', by: 'sam@x.co', notes: 'Refilled soap' },
          { id: 'L2', locationId: 'LOC-1', areaId: 'GONE', at: '2026-12-26T08:00:00.000Z', by: 'sam@x.co', notes: '' }
        ]
      }
    });
    const create = vi.spyOn(apiService, 'createHygieneArea').mockResolvedValueOnce(area('NEW')).mockRejectedValueOnce(new Error('Taken'));
    const log = vi.spyOn(apiService, 'logHygieneClean').mockResolvedValue({} as never);
    const update = vi.spyOn(apiService, 'updateHygieneArea').mockResolvedValue(area('H1'));
    render(<FacilityWorkPanel canEdit onBack={vi.fn()} onToast={onToast} />);
    await screen.findByText('Area H1');
    const rounds = section('Cleaning rounds');
    expect(rounds.getByText('Not on the rounds')).toBeInTheDocument();
    expect(rounds.getByText(/Area H1, .*by sam@x.co: Refilled soap/)).toBeInTheDocument();
    expect(rounds.getByText(/An area, .*by sam@x.co$/)).toBeInTheDocument();
    expect(rounds.getByText('Not yet')).toBeInTheDocument();

    const form = within(screen.getByRole('form', { name: 'New cleaning area' }));
    await userEvent.type(form.getByLabelText('Area'), 'Showers');
    await userEvent.clear(form.getByLabelText('Every (minutes)'));
    await userEvent.type(form.getByLabelText('Every (minutes)'), '45');
    await userEvent.selectOptions(form.getByLabelText('Area location'), 'LOC-2');
    await userEvent.click(form.getByRole('button', { name: /add area/i }));
    expect(create).toHaveBeenCalledWith({ name: 'Showers', intervalMinutes: 45, locationId: 'LOC-2' });
    await waitFor(() => expect(form.getByLabelText('Area')).toHaveValue(''));
    await userEvent.type(form.getByLabelText('Area'), 'Showers');
    await userEvent.click(form.getByRole('button', { name: /add area/i }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Facility not changed', 'Taken', 'error'));
    expect(form.getByLabelText('Area')).toHaveValue('Showers');

    await userEvent.click(rounds.getByRole('button', { name: 'Log a clean of Area H1' }));
    expect(log).toHaveBeenCalledWith({ areaId: 'H1' });
    await userEvent.click(rounds.getByRole('button', { name: 'Take Area H1 off the rounds' }));
    expect(update).toHaveBeenCalledWith('H1', { name: 'Area H1', intervalMinutes: 60, active: false });
    await userEvent.click(rounds.getByRole('button', { name: 'Put Area H2 on the rounds' }));
    expect(update).toHaveBeenLastCalledWith('H2', { name: 'Area H2', intervalMinutes: 60, active: true });
  });
});

describe('the dashboard\'s facility panel', () => {
  it('marks tickets past their response time', () => {
    const ticket = (id: string, escalated?: boolean) => ({
      id, assetId: 'A1', assetTag: `TAG-${id}`, reporterName: 'x', reporterType: 'staff' as const, severity: 'P2' as const, issueType: 'Noise',
      description: 'd', photoUrls: [], status: 'Open' as const, createdAt: 'c', updatedAt: 'u', ...(escalated !== undefined && { escalated })
    });
    render(<FacilityOperationsPanel assets={[asset('A1')]} tickets={[ticket('T1', true), ticket('T2', false), ticket('T3')]} />);
    expect(screen.getAllByText('Past its response time')).toHaveLength(1);
  });
});
