// Offerings (#72): the member's recovery and training tab and the staff recovery and training panel.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OfferingsPanel } from '../src/components/admin/OfferingsPanel';
import { RecoveryPanel } from '../src/components/member/RecoveryPanel';
import { apiService } from '../src/services/apiService';
import type { Instructor, MemberOfferings, OfferingPolicy, PtSessionView, RecoveryBookingView, RecoveryService } from '../src/types';
import { deferred, makeMember, mockFetch, ok, requests } from './helpers';

const OPEN = { Basic: null, Silver: null, Gold: 2, Platinum: null, VIP: 0 };
const service = (id: string, overrides: Partial<RecoveryService> = {}): RecoveryService => ({
  id, locationId: 'L1', name: `Service ${id}`, description: 'Cold plunge', slotMinutes: 30, units: 2, opensAt: '06:00', closesAt: '08:00',
  monthlyCaps: OPEN, active: true, createdAt: 'c', ...overrides
});
const booking = (id: string, overrides: Partial<RecoveryBookingView> = {}): RecoveryBookingView => ({
  id, serviceId: 'S1', locationId: 'L1', memberId: 'M1', date: '2026-12-28', startTime: '06:30', unit: 1, status: 'booked', createdAt: 'c',
  serviceName: 'Service S1', memberName: `Member ${id}`, ...overrides
});
const ptSession = (id: string, overrides: Partial<PtSessionView> = {}): PtSessionView => ({
  id, memberId: 'M1', instructorId: 'I1', locationId: 'L1', date: '2026-12-29', startTime: '09:00', durationMinutes: 60, status: 'booked',
  creditExpiresOn: null, createdAt: 'c', memberName: `Member ${id}`, instructorName: 'Coach Ana', ...overrides
});
const offerings = (overrides: Partial<MemberOfferings> = {}): MemberOfferings => ({
  memberId: 'M1', ptCredits: 5, ptCreditLots: [{ expiresOn: '2027-03-01', credits: 4 }, { expiresOn: null, credits: 1 }],
  ptSessions: [ptSession('T1'), ptSession('T2', { status: 'attended' })],
  recoveryBookings: [booking('B1'), booking('B2', { status: 'cancelled' })], strikes: 1, blockedUntil: null, ...overrides
});
const POLICY: OfferingPolicy = { cancelCutoffHours: 4, noShowLimit: 3, windowDays: 30, blockDays: 7 };
const instructor = (id: string, active = true): Instructor => ({ id, name: `Coach ${id}`, specialties: [], active, createdAt: 'c' });

describe('the member\'s recovery and training tab', () => {
  const onToast = vi.fn();
  beforeEach(() => onToast.mockReset());

  it('shows slots for the chosen service and day, books one, and cancels a booking', async () => {
    vi.spyOn(apiService, 'getMyOfferings').mockResolvedValue(offerings());
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([service('S1'), service('S2', { description: '' })]);
    const slots = vi.spyOn(apiService, 'getRecoverySlots').mockResolvedValue([{ startTime: '06:00', free: 0 }, { startTime: '06:30', free: 2 }]);
    const book = vi.spyOn(apiService, 'bookRecoverySlot').mockResolvedValue(booking('B3'));
    const cancel = vi.spyOn(apiService, 'cancelRecoveryBooking').mockResolvedValue(booking('B1', { status: 'cancelled' }));
    render(<RecoveryPanel onToast={onToast} />);
    expect(screen.getByText('Loading your bookings…')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Book 06:00, 0 free' })).toBeDisabled();
    expect(screen.getByText(/Cold plunge · 30 minutes/)).toBeInTheDocument();
    expect(screen.getByText('5 credits')).toBeInTheDocument();
    expect(screen.getByText(/4 to use by/)).toBeInTheDocument();
    expect(screen.getByText('1 that do not expire')).toBeInTheDocument();
    expect(screen.getByText(/with Coach Ana, 60 minutes/)).toBeInTheDocument();
    expect(screen.getByText(/You have 1\./)).toBeInTheDocument();
    const mine = within(screen.getByRole('region', { name: 'Your recovery bookings' }));
    expect(mine.getAllByRole('listitem')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Book 06:30, 2 free' }));
    expect(book).toHaveBeenCalledWith('S1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), '06:30');
    expect(onToast).toHaveBeenCalledWith('Slot booked', expect.stringContaining('Service S1'), 'success');
    await userEvent.click(mine.getByRole('button', { name: 'Cancel Service S1 at 06:30' }));
    expect(cancel).toHaveBeenCalledWith('B1');

    await userEvent.selectOptions(screen.getByRole('combobox'), 'S2');
    await waitFor(() => expect(slots).toHaveBeenLastCalledWith('S2', expect.any(String)));
    expect(screen.queryByText(/Cold plunge/)).not.toBeInTheDocument();
    slots.mockResolvedValueOnce([]);
    const day = screen.getByLabelText('Day');
    fireEvent.change(day, { target: { value: '2027-01-05' } });
    expect(await screen.findByText('No slots that day.')).toBeInTheDocument();
  });

  it('reports a refused booking and a day whose slots cannot be read', async () => {
    vi.spyOn(apiService, 'getMyOfferings').mockResolvedValue(offerings());
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([service('S1')]);
    const slots = vi.spyOn(apiService, 'getRecoverySlots').mockResolvedValue([{ startTime: '06:30', free: 1 }]);
    vi.spyOn(apiService, 'bookRecoverySlot').mockRejectedValueOnce(new Error('That slot is full')).mockRejectedValueOnce('odd');
    render(<RecoveryPanel onToast={onToast} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Book 06:30, 1 free' }));
    expect(onToast).toHaveBeenCalledWith('Nothing changed', 'That slot is full', 'error');
    await userEvent.click(screen.getByRole('button', { name: 'Book 06:30, 1 free' }));
    expect(onToast).toHaveBeenCalledWith('Nothing changed', 'The change could not be saved.', 'error');
    slots.mockRejectedValueOnce(new Error('Choose a date')).mockRejectedValueOnce('odd');
    const day = screen.getByLabelText('Day');
    fireEvent.change(day, { target: { value: '2027-01-05' } });
    expect(await screen.findByText(/Choose a date|The slots could not be loaded\./)).toBeInTheDocument();
    fireEvent.change(day, { target: { value: '2027-01-06' } });
    expect(await screen.findByText('The slots could not be loaded.')).toBeInTheDocument();
  });

  it('says when the member is blocked, and shows empty lists', async () => {
    vi.spyOn(apiService, 'getMyOfferings').mockResolvedValue(offerings({
      blockedUntil: '2027-01-03', ptCredits: 1, ptCreditLots: [], ptSessions: [], recoveryBookings: []
    }));
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([service('S1')]);
    vi.spyOn(apiService, 'getRecoverySlots').mockResolvedValue([{ startTime: '06:30', free: 1 }]);
    render(<RecoveryPanel onToast={onToast} />);
    expect(await screen.findByText(/you can book again from/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Book 06:30, 1 free' })).toBeDisabled();
    expect(screen.getByText('1 credit')).toBeInTheDocument();
    expect(screen.getByText('You have no recovery bookings.')).toBeInTheDocument();
    expect(screen.getByText(/No sessions booked/)).toBeInTheDocument();
  });

  it('says when nothing is on offer, and retries a failed load', async () => {
    vi.spyOn(apiService, 'getMyOfferings').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('odd').mockResolvedValue(offerings());
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([]);
    const slots = vi.spyOn(apiService, 'getRecoverySlots');
    render(<RecoveryPanel onToast={onToast} />);
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Your bookings could not be loaded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('No recovery services are on offer right now.')).toBeInTheDocument();
    expect(slots).not.toHaveBeenCalled();
  });

  it('ignores answers that arrive after it closes', async () => {
    const mine = deferred<MemberOfferings>();
    const failed = deferred<MemberOfferings>();
    const day = deferred<never>();
    const fine = deferred<Array<{ startTime: string; free: number }>>();
    vi.spyOn(apiService, 'getMyOfferings').mockReturnValueOnce(mine.promise).mockReturnValueOnce(failed.promise);
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([service('S1')]);
    vi.spyOn(apiService, 'getRecoverySlots').mockReturnValueOnce(day.promise).mockReturnValueOnce(fine.promise);
    const first = render(<RecoveryPanel onToast={onToast} />);
    const second = render(<RecoveryPanel onToast={onToast} />);
    first.unmount();
    second.unmount();
    await act(async () => { mine.resolve(offerings()); failed.reject(new Error('late')); });
    // The slots were never asked for, because no service was chosen yet; ask for them now with a mounted panel and close it.
    vi.spyOn(apiService, 'getMyOfferings').mockResolvedValue(offerings());
    const third = render(<RecoveryPanel onToast={onToast} />);
    await screen.findByText('5 credits');
    const fourth = render(<RecoveryPanel onToast={onToast} />);
    await waitFor(() => expect(apiService.getRecoverySlots).toHaveBeenCalledTimes(2));
    third.unmount();
    fourth.unmount();
    await act(async () => { day.reject(new Error('late')); fine.resolve([]); });
    expect(onToast).not.toHaveBeenCalled();
  });
});

describe('the staff recovery and training panel', () => {
  const onToast = vi.fn();
  const onBack = vi.fn();
  const members = [makeMember({ id: 'M1', name: 'Asha Rao' }), makeMember({ id: 'M2', name: 'Ben Ito' })];

  function stubLoad(overrides: { services?: RecoveryService[]; bookings?: RecoveryBookingView[]; sessions?: PtSessionView[]; instructors?: Instructor[]; locations?: number } = {}) {
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue(overrides.services ?? [service('S1'), service('S2', { active: false })]);
    const bookings = vi.spyOn(apiService, 'getRecoveryBookings').mockResolvedValue(overrides.bookings ?? [booking('B1'), booking('B2', { status: 'cancelled', lateCancellation: true })]);
    vi.spyOn(apiService, 'getPtSessions').mockResolvedValue(overrides.sessions ?? [ptSession('T1'), ptSession('T2', { status: 'no-show', lateCancellation: true })]);
    vi.spyOn(apiService, 'getOfferingPolicy').mockResolvedValue(POLICY);
    vi.spyOn(apiService, 'getClassPlan').mockResolvedValue({ instructors: overrides.instructors ?? [instructor('I1'), instructor('I2', false)] } as never);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue(Array.from({ length: overrides.locations ?? 2 }, (_, index) => ({ id: `L${index + 1}`, name: `Site ${index + 1}` })) as never);
    return { bookings };
  }

  beforeEach(() => { onToast.mockReset(); onBack.mockReset(); });

  it('adds, edits, pauses, and offers again a recovery service', async () => {
    stubLoad();
    const create = vi.spyOn(apiService, 'createRecoveryService').mockResolvedValue(service('S3'));
    const update = vi.spyOn(apiService, 'updateRecoveryService').mockResolvedValue(service('S1'));
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />);
    expect(screen.getByText('Loading recovery and training…')).toBeInTheDocument();
    expect(await screen.findAllByText('any / any / 2 / any / 0')).toHaveLength(2);
    const form = within(screen.getByRole('form', { name: 'New recovery service' }));
    await userEvent.type(form.getByLabelText('Name'), 'Sauna');
    await userEvent.type(form.getByLabelText('Description'), 'Dry heat');
    await userEvent.selectOptions(form.getByLabelText('Location'), 'L2');
    await userEvent.selectOptions(form.getByLabelText('Slot length'), '45');
    await userEvent.clear(form.getByLabelText('Members at once'));
    await userEvent.type(form.getByLabelText('Members at once'), '3');
    await userEvent.clear(form.getByLabelText('Opens'));
    await userEvent.type(form.getByLabelText('Opens'), '07:00');
    await userEvent.clear(form.getByLabelText('Closes'));
    await userEvent.type(form.getByLabelText('Closes'), '21:00');
    await userEvent.type(form.getByLabelText('Gold a month'), '4');
    await userEvent.type(form.getByLabelText('Basic a month'), '0');
    await userEvent.clear(form.getByLabelText('Basic a month'));
    await userEvent.click(form.getByRole('button', { name: 'Add service' }));
    expect(create).toHaveBeenCalledWith({
      name: 'Sauna', description: 'Dry heat', slotMinutes: 45, units: 3, opensAt: '07:00', closesAt: '21:00',
      monthlyCaps: { Basic: null, Silver: null, Gold: 4, Platinum: null, VIP: null }, locationId: 'L2'
    });
    expect(onToast).toHaveBeenCalledWith('Offerings updated', 'Sauna was added.', 'success');

    await userEvent.click(screen.getByRole('button', { name: 'Edit Service S1' }));
    const edit = within(screen.getByRole('form', { name: 'Edit recovery service' }));
    expect(edit.queryByLabelText('Location')).not.toBeInTheDocument();
    await userEvent.click(edit.getByRole('button', { name: 'Stop editing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit Service S1' }));
    await userEvent.click(within(screen.getByRole('form', { name: 'Edit recovery service' })).getByRole('button', { name: 'Save service' }));
    expect(update).toHaveBeenLastCalledWith('S1', expect.objectContaining({ name: 'Service S1', active: true }));
    expect(screen.getByRole('form', { name: 'New recovery service' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Pause Service S1' }));
    expect(update).toHaveBeenLastCalledWith('S1', expect.objectContaining({ active: false }));
    await userEvent.click(screen.getByRole('button', { name: 'Offer Service S2' }));
    expect(update).toHaveBeenLastCalledWith('S2', expect.objectContaining({ active: true }));
    expect(onToast).toHaveBeenCalledWith('Offerings updated', 'Service S2 was offered again.', 'success');

    create.mockRejectedValueOnce(new Error('It must be open for at least one slot'));
    await userEvent.type(within(screen.getByRole('form', { name: 'New recovery service' })).getByLabelText('Name'), 'Steam');
    await userEvent.click(screen.getByRole('button', { name: 'Add service' }));
    expect(onToast).toHaveBeenCalledWith('Nothing changed', 'It must be open for at least one slot', 'error');
    expect(within(screen.getByRole('form', { name: 'New recovery service' })).getByLabelText('Name')).toHaveValue('Steam');
    create.mockRejectedValueOnce('odd');
    await userEvent.click(screen.getByRole('button', { name: 'Add service' }));
    expect(onToast).toHaveBeenCalledWith('Nothing changed', 'The change could not be saved.', 'error');
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('marks, cancels, and changes the day of the recovery roster', async () => {
    const { bookings } = stubLoad({ locations: 1 });
    const mark = vi.spyOn(apiService, 'markRecoveryBooking').mockResolvedValue(booking('B1'));
    const cancel = vi.spyOn(apiService, 'cancelRecoveryBooking').mockResolvedValue(booking('B1'));
    render(<OfferingsPanel members={members} canEdit canSetPolicy={false} onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Cancelled, late')).toBeInTheDocument();
    expect(screen.queryByLabelText('Location')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Member B1 attended' }));
    expect(mark).toHaveBeenLastCalledWith('B1', 'attended');
    expect(onToast).toHaveBeenCalledWith('Offerings updated', 'Member B1 was marked attended.', 'success');
    await userEvent.click(screen.getByRole('button', { name: 'Member B1 missed' }));
    expect(mark).toHaveBeenLastCalledWith('B1', 'no-show');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Member B1\'s booking' }));
    expect(cancel).toHaveBeenCalledWith('B1');
    bookings.mockResolvedValue([]);
    const days = screen.getAllByLabelText('Day');
    fireEvent.change(days[0], { target: { value: '2027-01-05' } });
    expect(await screen.findByText('No bookings that day.')).toBeInTheDocument();
    expect(bookings).toHaveBeenLastCalledWith('2027-01-05');
    expect(screen.queryByRole('form', { name: 'No-show policy' })).not.toBeInTheDocument();
    expect(screen.getByText(/Cancelling less than 4 hours ahead/)).toBeInTheDocument();
  });

  it('looks up a member, adds credits, books, marks, and cancels sessions', async () => {
    stubLoad();
    const lookUp = vi.spyOn(apiService, 'getMemberOfferings')
      .mockResolvedValueOnce(offerings({ ptCredits: 1, ptCreditLots: [{ expiresOn: null, credits: 1 }], strikes: 1, blockedUntil: '2027-01-03' }))
      .mockRejectedValueOnce(new Error('Member M2 not found'))
      .mockRejectedValueOnce('odd')
      .mockResolvedValue(offerings({ ptCreditLots: [], strikes: 2 }));
    const grant = vi.spyOn(apiService, 'grantPtCredits').mockResolvedValue(offerings({ ptCredits: 11 }));
    const book = vi.spyOn(apiService, 'bookPtSession').mockResolvedValue(ptSession('T3'));
    const mark = vi.spyOn(apiService, 'markPtSession').mockResolvedValue(ptSession('T1'));
    const cancel = vi.spyOn(apiService, 'cancelPtSession').mockResolvedValue(ptSession('T1'));
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Missed, late')).toBeInTheDocument();
    const member = screen.getByRole('combobox', { name: 'Member' });
    await userEvent.selectOptions(member, 'M1');
    expect(await screen.findByText(/has 1 credit/)).toBeInTheDocument();
    expect(screen.getByText(/1 that do not expire/)).toBeInTheDocument();
    expect(screen.getByText(/1 strike for missed or late-cancelled bookings; cannot book recovery until/)).toBeInTheDocument();
    await userEvent.selectOptions(member, 'M2');
    expect(await screen.findByText('Member M2 not found')).toBeInTheDocument();
    await userEvent.selectOptions(member, 'M2');
    expect(await screen.findByText('That member\'s credits could not be loaded.')).toBeInTheDocument();
    await userEvent.selectOptions(member, '');
    expect(screen.queryByRole('form', { name: 'Add credits' })).not.toBeInTheDocument();
    await userEvent.selectOptions(member, 'M1');
    expect(await screen.findByText(/has 5 credits\./)).toBeInTheDocument();
    expect(screen.getByText(/2 strikes for missed or late-cancelled bookings\./)).toBeInTheDocument();

    const credits = within(screen.getByRole('form', { name: 'Add credits' }));
    await userEvent.clear(credits.getByLabelText('Credits'));
    await userEvent.type(credits.getByLabelText('Credits'), '12');
    await userEvent.clear(credits.getByLabelText(/Use within/));
    await userEvent.type(credits.getByLabelText('Note'), '12 pack');
    await userEvent.click(credits.getByRole('button', { name: 'Add credits' }));
    expect(grant).toHaveBeenCalledWith({ memberId: 'M1', credits: 12, expiresInDays: null, note: '12 pack' });
    expect(await screen.findByText(/has 11 credits/)).toBeInTheDocument();
    expect(credits.getByLabelText('Note')).toHaveValue('');
    await userEvent.type(credits.getByLabelText(/Use within/), '30');
    grant.mockRejectedValueOnce(new Error('Enter from 1 to 200 credits'));
    await userEvent.type(credits.getByLabelText('Note'), 'again');
    await userEvent.click(credits.getByRole('button', { name: 'Add credits' }));
    expect(grant).toHaveBeenLastCalledWith(expect.objectContaining({ expiresInDays: 30 }));
    expect(credits.getByLabelText('Note')).toHaveValue('again');

    const session = within(screen.getByRole('form', { name: 'Book a session' }));
    expect(session.getAllByRole('option')).toHaveLength(1);
    await userEvent.clear(session.getByLabelText('Time'));
    await userEvent.type(session.getByLabelText('Time'), '18:30');
    await userEvent.clear(session.getByLabelText('Minutes'));
    await userEvent.type(session.getByLabelText('Minutes'), '45');
    fireEvent.change(session.getByLabelText('Day'), { target: { value: '2027-01-04' } });
    await userEvent.click(session.getByRole('button', { name: 'Book with a credit' }));
    expect(book).toHaveBeenCalledWith({ memberId: 'M1', instructorId: 'I1', date: '2027-01-04', startTime: '18:30', durationMinutes: 45 });
    await waitFor(() => expect(lookUp).toHaveBeenCalledTimes(5));
    book.mockRejectedValueOnce(new Error('Coach I1 has another session at that time'));
    await userEvent.selectOptions(session.getByLabelText('Instructor'), 'I1');
    await userEvent.click(session.getByRole('button', { name: 'Book with a credit' }));
    expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'Coach I1 has another session at that time', 'error');
    expect(lookUp).toHaveBeenCalledTimes(5);

    await userEvent.click(screen.getByRole('button', { name: 'Member T1 attended the session' }));
    expect(mark).toHaveBeenLastCalledWith('T1', 'attended');
    await userEvent.click(screen.getByRole('button', { name: 'Member T1 missed the session' }));
    expect(mark).toHaveBeenLastCalledWith('T1', 'no-show');
    expect(onToast).toHaveBeenCalledWith('Offerings updated', 'Member T1 was marked missed.', 'success');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Member T1\'s session' }));
    expect(cancel).toHaveBeenCalledWith('T1');
  });

  it('keeps booking off without credits or instructors, and shows empty lists', async () => {
    stubLoad({ services: [], bookings: [], sessions: [], instructors: [instructor('I2', false)] });
    vi.spyOn(apiService, 'getMemberOfferings').mockResolvedValue(offerings({ ptCredits: 0, ptCreditLots: [] }));
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('There are no recovery services yet.')).toBeInTheDocument();
    expect(screen.getByText('No bookings that day.')).toBeInTheDocument();
    expect(screen.getByText('No sessions are booked.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Member' }), 'M1');
    expect(await screen.findByText(/has 0 credits\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book with a credit' })).toBeDisabled();
  });

  it('saves the no-show policy for an admin', async () => {
    stubLoad();
    const save = vi.spyOn(apiService, 'saveOfferingPolicy').mockResolvedValue({ ...POLICY, blockDays: 14 });
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />);
    const policy = within(await screen.findByRole('form', { name: 'No-show policy' }));
    await userEvent.clear(policy.getByLabelText('Block lasts (days)'));
    await userEvent.type(policy.getByLabelText('Block lasts (days)'), '14');
    await userEvent.click(policy.getByRole('button', { name: 'Save policy' }));
    expect(save).toHaveBeenCalledWith({ ...POLICY, blockDays: 14 });
    expect(onToast).toHaveBeenCalledWith('Offerings updated', 'The no-show policy was saved.', 'success');
  });

  it('only reads for a franchise owner', async () => {
    stubLoad();
    vi.spyOn(apiService, 'getMemberOfferings').mockResolvedValue(offerings());
    render(<OfferingsPanel members={members} canEdit={false} canSetPolicy={false} onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Service S1')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New recovery service' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Member B1 attended' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Member T1 attended the session' })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Member' }), 'M1');
    expect(await screen.findByText(/has 5 credits/)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add credits' })).not.toBeInTheDocument();
  });

  it('shows a load error, keeps the last data after a failed reload, and ignores answers after it closes', async () => {
    stubLoad();
    vi.spyOn(apiService, 'getRecoveryServices').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('odd').mockResolvedValue([service('S1')]);
    const view = render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    expect(screen.queryByText('Loading recovery and training…')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('The offerings could not be loaded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Service S1')).toBeInTheDocument();
    view.unmount();

    const late = deferred<RecoveryService[]>();
    const failed = deferred<RecoveryService[]>();
    vi.spyOn(apiService, 'getRecoveryServices').mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />).unmount();
    render(<OfferingsPanel members={members} canEdit canSetPolicy onBack={onBack} onToast={onToast} />).unmount();
    await act(async () => { late.resolve([]); failed.reject(new Error('late')); });
    expect(onToast).not.toHaveBeenCalled();
  });
});

describe('the offerings API calls', () => {
  it('reach their addresses', async () => {
    const echo = ({ body }: { body: unknown }) => ok(body ?? 'read');
    const fetch = mockFetch({
      'GET /offerings/me': echo, 'GET /offerings/members/M%201': echo, 'GET /offerings/policy': echo, 'PUT /offerings/policy': echo,
      'GET /offerings/recovery': echo, 'POST /offerings/recovery': echo, 'PUT /offerings/recovery/S1': echo, 'GET /offerings/recovery/S1/slots': echo,
      'POST /offerings/recovery/S1/book': echo, 'GET /offerings/recovery/bookings': echo, 'POST /offerings/recovery/bookings/B1/cancel': echo,
      'PATCH /offerings/recovery/bookings/B1': echo, 'POST /offerings/pt/credits': echo, 'GET /offerings/pt/sessions': echo,
      'POST /offerings/pt/sessions': echo, 'POST /offerings/pt/sessions/T1/cancel': echo, 'PATCH /offerings/pt/sessions/T1': echo
    });
    const details = { name: 'S' } as never;
    expect(await apiService.getMyOfferings()).toBe('read');
    expect(await apiService.getMemberOfferings('M 1')).toBe('read');
    expect(await apiService.getOfferingPolicy()).toBe('read');
    expect(await apiService.saveOfferingPolicy(POLICY)).toEqual(POLICY);
    expect(await apiService.getRecoveryServices()).toBe('read');
    expect(await apiService.createRecoveryService(details)).toEqual({ name: 'S' });
    expect(await apiService.updateRecoveryService('S1', details)).toEqual({ name: 'S' });
    expect(await apiService.getRecoverySlots('S1', '2027-01-05')).toBe('read');
    expect(await apiService.bookRecoverySlot('S1', '2027-01-05', '06:30')).toEqual({ date: '2027-01-05', startTime: '06:30' });
    expect(await apiService.getRecoveryBookings('2027-01-05')).toBe('read');
    expect(await apiService.cancelRecoveryBooking('B1')).toEqual({});
    expect(await apiService.markRecoveryBooking('B1', 'attended')).toEqual({ status: 'attended' });
    expect(await apiService.grantPtCredits({ memberId: 'M1', credits: 1, expiresInDays: null, note: 'n' })).toEqual({ memberId: 'M1', credits: 1, expiresInDays: null, note: 'n' });
    expect(await apiService.getPtSessions()).toBe('read');
    expect(await apiService.bookPtSession(details)).toEqual({ name: 'S' });
    expect(await apiService.cancelPtSession('T1')).toEqual({});
    expect(await apiService.markPtSession('T1', 'no-show')).toEqual({ status: 'no-show' });
    expect(requests(fetch)).toHaveLength(17);
    expect(String(fetch.mock.calls[7][0])).toContain('?date=2027-01-05');
  });
});
