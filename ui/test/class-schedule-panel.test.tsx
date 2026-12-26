import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassSchedulePanel } from '../src/components/admin/ClassSchedulePanel';
import { comingDates } from '../src/components/admin/schedule/plan';
import { apiService } from '../src/services/apiService';
import type { ClassPlan, ClassSubstitution, Instructor, Room, StudioClass } from '../src/types';
import { daysFromToday } from './helpers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const cls = (id: string, overrides: Partial<StudioClass> = {}): StudioClass => ({
  id, locationId: 'LOC-1', name: `Class ${id}`, category: 'Yoga', trainer: 'Asha Rao', time: '07:00 AM - 07:50 AM', duration: '50 mins', days: ['Mon', 'Wed'],
  room: 'Loft', capacity: 10, spotsLeft: 6, intensity: 'Low', startTime: '07:00', durationMinutes: 50, instructorId: 'INS-1', roomId: 'ROOM-1', ...overrides
});
const room = (id: string, name: string, overrides: Partial<Room> = {}): Room => ({ id, name, locationId: 'LOC-1', active: true, createdAt: '2026-12-01T10:00:00.000Z', ...overrides });
const instructor = (id: string, name: string, overrides: Partial<Instructor> = {}): Instructor =>
  ({ id, name, specialties: ['Yoga'], active: true, createdAt: '2026-12-01T10:00:00.000Z', ...overrides });
const request = (id: string, date: string, overrides: Partial<ClassSubstitution> = {}): ClassSubstitution => ({
  id, classId: 'A', date, instructorId: 'INS-1', substituteId: null, status: 'open', createdAt: '2026-12-01T10:00:00.000Z',
  history: [{ at: '2026-12-01T10:00:00.000Z', action: 'requested', by: 'staff@example.test' }], ...overrides
});

const PLAN: ClassPlan = {
  classes: [cls('A')],
  rooms: [room('ROOM-1', 'Loft'), room('ROOM-2', 'Annex')],
  instructors: [instructor('INS-1', 'Asha Rao'), instructor('INS-2', 'Jordan Cruz', { specialties: [] }), instructor('INS-3', 'Noor Khan')],
  substitutions: [],
  locations: [{ id: 'LOC-1', name: 'Main location' }]
};
const TWO_LOCATIONS = [...PLAN.locations, { id: 'LOC-2', name: 'Harbour' }];

async function open(plan: Partial<ClassPlan> = {}, canEdit = true) {
  vi.mocked(apiService.getClassPlan).mockResolvedValue({ ...PLAN, ...plan });
  const props = { canEdit, onBack: vi.fn(), onToast: vi.fn() };
  const view = render(<ClassSchedulePanel {...props} />);
  await screen.findByRole('region', { name: 'Classes' });
  return { props, ...view };
}

const section = (name: string) => within(screen.getByRole('region', { name }));
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((option) => option.textContent);

beforeEach(() => {
  vi.spyOn(apiService, 'getClassPlan').mockResolvedValue(PLAN);
});

describe('loading the plan', () => {
  it('shows a failure with a way to try again', async () => {
    vi.mocked(apiService.getClassPlan).mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    render(<ClassSchedulePanel canEdit onBack={vi.fn()} onToast={vi.fn()} />);
    expect(screen.getByText('Loading the class schedule…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The class schedule could not be loaded.'));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Class A')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('ignores answers that arrive after it closed', async () => {
    const [late, failed] = [deferred<ClassPlan>(), deferred<ClassPlan>()];
    vi.mocked(apiService.getClassPlan).mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    for (let count = 0; count < 2; count += 1) render(<ClassSchedulePanel canEdit onBack={vi.fn()} onToast={vi.fn()} />).unmount();
    await act(async () => { late.resolve(PLAN); failed.reject(new Error('late')); });
    expect(screen.queryByText('Class A')).not.toBeInTheDocument();
  });

  it('goes back to the directory', async () => {
    const { props } = await open();
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(props.onBack).toHaveBeenCalled();
  });

  it('says what is still empty', async () => {
    await open({ classes: [], rooms: [], instructors: [], locations: [] });
    for (const what of ['classes yet', 'rooms yet', 'instructors yet', 'substitute requests']) {
      expect(screen.getByText(`There are no ${what}.`)).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Add a class' }));
    expect(screen.getByRole('form', { name: 'New class' })).toBeInTheDocument();
  });

  it('is read-only for franchise owners', async () => {
    await open({ substitutions: [request('S', daysFromToday(3))], locations: TWO_LOCATIONS }, false);
    expect(screen.getAllByRole('button').map((button) => button.textContent?.trim())).toEqual(['Back to directory']);
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(section('Rooms').getByText('Annex')).toBeInTheDocument();
    expect(section('Classes').getByText(/Loft/)).toHaveTextContent('Loft (Main location)');
  });
});

describe('classes', () => {
  it('lists each class with its spots and status, and flags one without a time or a room', async () => {
    await open({ classes: [cls('A'), cls('B', { cancelledAt: '2026-12-02T10:00:00.000Z' }), cls('C', { startTime: undefined, roomId: undefined, time: 'Mornings' })] });
    const row = (name: string) => screen.getByText(name, { selector: 'td' }).closest('tr')!;
    expect(row('Class A')).toHaveTextContent('Mon, Wed07:00 AM - 07:50 AMAsha RaoLoft4 of 10 takenActive');
    expect(row('Class B')).toHaveTextContent('Cancelled');
    expect(row('Class C')).toHaveTextContent('Set its start time to check for clashes');
    expect(row('Class C')).toHaveTextContent('No room reserved');
  });

  it('creates a class by keyboard alone, and shows the reloaded plan', async () => {
    vi.spyOn(apiService, 'createClass').mockResolvedValue(cls('NEW'));
    const { props } = await open();
    screen.getByRole('button', { name: 'Add a class' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByLabelText('Class name')).toHaveFocus();
    await userEvent.keyboard('Evening Flow');
    const save = screen.getByRole('button', { name: 'Save class' });
    expect(save).toBeDisabled();
    for (const day of ['Fri', 'Mon', 'Fri', 'Wed']) {
      screen.getByRole('checkbox', { name: day }).focus();
      await userEvent.keyboard(' ');
    }
    await userEvent.type(screen.getByLabelText('Start time'), '18:30');
    await userEvent.clear(screen.getByLabelText('Duration in minutes'));
    await userEvent.type(screen.getByLabelText('Duration in minutes'), '45');
    await userEvent.clear(screen.getByLabelText('Capacity'));
    await userEvent.type(screen.getByLabelText('Capacity'), '15');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Pilates');
    await userEvent.selectOptions(screen.getByLabelText('Intensity'), 'High');
    vi.mocked(apiService.getClassPlan).mockResolvedValue({ ...PLAN, classes: [cls('NEW', { name: 'Evening Flow' })] });
    await userEvent.type(screen.getByLabelText('Class name'), '{Enter}');
    expect(apiService.createClass).toHaveBeenCalledWith({
      locationId: 'LOC-1', name: 'Evening Flow', category: 'Pilates', intensity: 'High', days: ['Mon', 'Wed'], startTime: '18:30',
      durationMinutes: 45, capacity: 15, roomId: null, instructorId: null
    });
    expect(await screen.findByText('Evening Flow')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('form', { name: 'New class' })).not.toBeInTheDocument());
    expect(props.onToast).toHaveBeenCalledWith('Class schedule updated', '"Evening Flow" was saved.', 'success');
  });

  it('edits a class, keeping the form open while the change is refused', async () => {
    vi.spyOn(apiService, 'updateClass').mockRejectedValueOnce(new Error('Annex is taken at that time')).mockRejectedValueOnce('boom').mockResolvedValueOnce(cls('A'));
    const { props } = await open({
      classes: [cls('A', { roomId: 'ROOM-1', instructorId: 'INS-1' })],
      rooms: [room('ROOM-1', 'Loft', { active: false }), room('ROOM-2', 'Annex'), room('ROOM-3', 'Closed', { active: false }), room('ROOM-4', 'Pier', { locationId: 'LOC-2' })],
      instructors: [instructor('INS-1', 'Asha Rao', { active: false }), instructor('INS-2', 'Jordan Cruz'), instructor('INS-3', 'Away', { active: false })]
    });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Class A' }));
    // Its own room and instructor stay on offer; others that are not in use do not.
    expect(options(screen.getByLabelText('Room'))).toEqual(['No room reserved', 'Annex', 'Loft']);
    expect(options(screen.getByLabelText('Instructor'))).toEqual(['Nobody yet', 'Asha Rao', 'Jordan Cruz']);
    expect(screen.getByLabelText('Capacity (4 taken)')).toHaveAttribute('min', '4');
    await userEvent.selectOptions(screen.getByLabelText('Room'), 'Annex');
    await userEvent.selectOptions(screen.getByLabelText('Instructor'), 'Jordan Cruz');
    await userEvent.click(screen.getByRole('button', { name: 'Save class' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Annex is taken at that time');
    expect(props.onToast).toHaveBeenCalledWith('Class schedule not changed', 'Annex is taken at that time', 'error');
    await userEvent.click(screen.getByRole('button', { name: 'Save class' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The change could not be saved.'));
    await userEvent.click(screen.getByRole('button', { name: 'Save class' }));
    expect(apiService.updateClass).toHaveBeenLastCalledWith('A', expect.objectContaining({ roomId: 'ROOM-2', instructorId: 'INS-2', days: ['Mon', 'Wed'], startTime: '07:00' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit Class A' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers the rooms of the chosen location, and closes without saving', async () => {
    await open({ rooms: [room('ROOM-1', 'Loft'), room('ROOM-4', 'Pier', { locationId: 'LOC-2' })], locations: TWO_LOCATIONS });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Class A' }));
    await userEvent.selectOptions(screen.getByLabelText('Location'), 'Harbour');
    expect(options(screen.getByLabelText('Room'))).toEqual(['No room reserved', 'Pier']);
    expect(screen.getByLabelText('Room')).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: 'Close form' }));
    expect(screen.queryByRole('form', { name: 'Edit Class A' })).not.toBeInTheDocument();
  });

  it('opens an old class whose time and links are missing with defaults', async () => {
    await open({ classes: [cls('OLD', { startTime: undefined, durationMinutes: undefined, roomId: undefined, instructorId: undefined, capacity: 6, spotsLeft: 6 })] });
    await userEvent.click(screen.getByRole('button', { name: 'Edit Class OLD' }));
    expect(screen.getByLabelText('Start time')).toHaveValue('');
    expect(screen.getByLabelText('Duration in minutes')).toHaveValue(60);
    expect(screen.getByLabelText('Capacity')).toHaveAttribute('min', '1');
  });

  it('cancels a class after a confirmation, and restores it', async () => {
    const setStatus = vi.spyOn(apiService, 'setClassStatus').mockResolvedValue(cls('A'));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await open({ classes: [cls('A'), cls('B', { cancelledAt: '2026-12-02T10:00:00.000Z' })] });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Class A' }));
    expect(confirm.mock.calls[0][0]).toMatch(/4 spots taken\) and waitlist are kept/);
    expect(setStatus).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Class A' }));
    expect(setStatus).toHaveBeenCalledWith('A', 'cancelled');
    await userEvent.click(screen.getByRole('button', { name: 'Restore Class B' }));
    expect(setStatus).toHaveBeenLastCalledWith('B', 'active');
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('keeps the plan it has when the reload after a change fails', async () => {
    vi.spyOn(apiService, 'setClassStatus').mockResolvedValue(cls('B'));
    await open({ classes: [cls('B', { cancelledAt: '2026-12-02T10:00:00.000Z' })] });
    vi.mocked(apiService.getClassPlan).mockRejectedValueOnce(new Error('Offline.'));
    await userEvent.click(screen.getByRole('button', { name: 'Restore Class B' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This schedule may be out of date. Offline.');
    expect(screen.getByText('Class B')).toBeInTheDocument();
  });
});

describe('rooms', () => {
  it('adds, renames, and retires rooms', async () => {
    const create = vi.spyOn(apiService, 'createRoom').mockRejectedValueOnce(new Error('already has a room with that name')).mockResolvedValue(room('ROOM-9', 'Deck'));
    const update = vi.spyOn(apiService, 'updateRoom').mockResolvedValue(room('ROOM-1', 'Attic'));
    await open({ rooms: [room('ROOM-1', 'Loft'), room('ROOM-2', 'Annex', { active: false })] });
    const field = screen.getByLabelText('New room name');
    await userEvent.type(field, 'Deck{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('already has a room with that name');
    expect(field).toHaveValue('Deck');
    await userEvent.click(screen.getByRole('button', { name: 'Add room' }));
    expect(create).toHaveBeenLastCalledWith({ name: 'Deck', locationId: 'LOC-1' });
    await waitFor(() => expect(field).toHaveValue(''));

    expect(screen.getByRole('button', { name: 'Rename Loft' })).toBeDisabled();
    await userEvent.clear(screen.getByLabelText('Name of Loft'));
    expect(screen.getByRole('button', { name: 'Rename Loft' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Name of Loft'), 'Attic');
    await userEvent.click(screen.getByRole('button', { name: 'Rename Loft' }));
    expect(update).toHaveBeenLastCalledWith('ROOM-1', { name: 'Attic', active: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Use Annex' }));
    expect(update).toHaveBeenLastCalledWith('ROOM-2', { name: 'Annex', active: true });
    await userEvent.click(screen.getByRole('button', { name: 'Stop using Loft' }));
    expect(update).toHaveBeenLastCalledWith('ROOM-1', { name: 'Attic', active: false });
  });

  it('go to one of several locations', async () => {
    const create = vi.spyOn(apiService, 'createRoom').mockResolvedValue(room('ROOM-9', 'Pier'));
    await open({ locations: TWO_LOCATIONS });
    await userEvent.type(screen.getByLabelText('New room name'), 'Pier');
    await userEvent.selectOptions(screen.getByLabelText('Room location'), 'Harbour');
    await userEvent.click(screen.getByRole('button', { name: 'Add room' }));
    expect(create).toHaveBeenCalledWith({ name: 'Pier', locationId: 'LOC-2' });
    expect(section('Rooms').getAllByText('Main location', { selector: 'td' })).toHaveLength(2);
  });
});

describe('instructors', () => {
  it('adds one with what they teach', async () => {
    const create = vi.spyOn(apiService, 'createInstructor').mockRejectedValueOnce(new Error('Enter the instructor\'s name')).mockResolvedValue(instructor('INS-9', 'Sam Okafor'));
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Add an instructor' }));
    await userEvent.type(screen.getByLabelText(/Instructor name/), 'Sam Okafor');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Boxing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save instructor' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the instructor');
    await userEvent.click(screen.getByRole('button', { name: 'Save instructor' }));
    expect(create).toHaveBeenLastCalledWith({ name: 'Sam Okafor', specialties: ['Boxing'] });
    await waitFor(() => expect(screen.queryByRole('form', { name: 'New instructor' })).not.toBeInTheDocument());
  });

  it('edits one, and takes them off the roster and back', async () => {
    const update = vi.spyOn(apiService, 'updateInstructor').mockResolvedValue(instructor('INS-1', 'Asha R'));
    await open({ instructors: [instructor('INS-1', 'Asha Rao'), instructor('INS-2', 'Jordan Cruz', { specialties: [], active: false })] });
    expect(section('Instructors').getByText('Nothing listed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Asha Rao' }));
    await userEvent.type(screen.getByLabelText(/Instructor name/), ' Iyer');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Yoga' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save instructor' }));
    expect(update).toHaveBeenLastCalledWith('INS-1', { name: 'Asha Rao Iyer', specialties: [], active: true });
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Asha Rao' }));
    expect(update).toHaveBeenLastCalledWith('INS-1', { name: 'Asha Rao', specialties: ['Yoga'], active: false });
    await userEvent.click(screen.getByRole('button', { name: 'Activate Jordan Cruz' }));
    expect(update).toHaveBeenLastCalledWith('INS-2', { name: 'Jordan Cruz', specialties: [], active: true });
  });
});

describe('substitutes', () => {
  const [first, second] = comingDates(cls('A'), 2);

  it('lists the class\'s coming dates', () => {
    const dates = comingDates(cls('A'), 4);
    expect(dates.map(({ day }) => day).sort()).toEqual(['Mon', 'Mon', 'Wed', 'Wed']);
    expect(dates[0].date >= daysFromToday(0)).toBe(true);
    // A class that meets today can be covered today.
    const everyDay = cls('A', { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] });
    expect(comingDates(everyDay, 2).map(({ date }) => date)).toEqual([daysFromToday(0), daysFromToday(1)]);
  });

  it('asks for one on a coming date, offering those who teach the category first', async () => {
    const ask = vi.spyOn(apiService, 'requestSubstitute').mockRejectedValueOnce(new Error('already a substitute request')).mockResolvedValue(request('S', first.date));
    await open({ classes: [cls('A'), cls('B', { cancelledAt: '2026-12-02T10:00:00.000Z' }), cls('C', { instructorId: undefined })] });
    const form = within(screen.getByRole('form', { name: 'New substitute request' }));
    expect(options(form.getByLabelText('Class to cover'))).toEqual(['Choose…', 'Class A (Asha Rao)']);
    expect(form.getByLabelText('Date')).toBeDisabled();
    await userEvent.selectOptions(form.getByLabelText('Class to cover'), 'A');
    expect(options(form.getByLabelText('Substitute (optional)'))).toEqual(['Decide later', 'Noor Khan (teaches Yoga)', 'Jordan Cruz']);
    await userEvent.selectOptions(form.getByLabelText('Date'), first.date);
    await userEvent.click(form.getByRole('button', { name: 'Request substitute' }));
    expect(ask).toHaveBeenLastCalledWith({ classId: 'A', date: first.date, substituteId: undefined });
    expect(await screen.findByRole('alert')).toHaveTextContent('already a substitute request');
    await userEvent.selectOptions(form.getByLabelText('Date'), second.date);
    await userEvent.selectOptions(form.getByLabelText('Substitute (optional)'), 'INS-3');
    await userEvent.click(form.getByRole('button', { name: 'Request substitute' }));
    expect(ask).toHaveBeenLastCalledWith({ classId: 'A', date: second.date, substituteId: 'INS-3' });
    await waitFor(() => expect(form.getByLabelText('Class to cover')).toHaveValue(''));
  });

  it('assigns, reopens, and cancels requests, and shows their history', async () => {
    const update = vi.spyOn(apiService, 'updateSubstitution').mockResolvedValue(request('S', first.date));
    const past = daysFromToday(-7);
    await open({
      substitutions: [
        request('PAST', past),
        request('OPEN', first.date),
        request('ASSIGNED', second.date, {
          status: 'assigned', substituteId: 'INS-3',
          history: [
            { at: '2026-12-01T10:00:00.000Z', action: 'requested', by: 'staff@example.test' },
            { at: '2026-12-02T11:30:00.000Z', action: 'assigned', by: 'admin@example.test', substituteId: 'INS-3' }
          ]
        }),
        request('ENDED', second.date, { status: 'cancelled' })
      ]
    });
    const list = section('Substitutes');
    expect(list.getAllByRole('row').slice(1).map((row) => row.querySelector('td')!.textContent)).toEqual([second.date, second.date, first.date, past]);
    expect(list.getByText('Covered by Noor Khan')).toBeInTheDocument();
    expect(list.getByText('Cancelled')).toBeInTheDocument();
    expect(list.getByText('2 steps')).toBeInTheDocument();
    expect(list.getByText('2026-12-02 11:30 UTC: assigned (Noor Khan) by admin@example.test')).toBeInTheDocument();
    // What is past or cancelled cannot change.
    expect(list.getAllByRole('button', { name: /Cancel the request/ })).toHaveLength(2);

    const assign = screen.getByRole('button', { name: `Assign Class A on ${first.date}` });
    expect(assign).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText(`Substitute for Class A on ${first.date}`), 'INS-2');
    await userEvent.click(assign);
    expect(update).toHaveBeenLastCalledWith('OPEN', { status: 'assigned', substituteId: 'INS-2' });
    await userEvent.click(screen.getByRole('button', { name: `Reopen Class A on ${second.date}` }));
    expect(update).toHaveBeenLastCalledWith('ASSIGNED', { status: 'open', substituteId: undefined });
    await userEvent.click(screen.getByRole('button', { name: `Cancel the request for Class A on ${first.date}` }));
    expect(update).toHaveBeenLastCalledWith('OPEN', { status: 'cancelled', substituteId: undefined });
  });
});
