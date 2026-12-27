// Orientation times trainers offer and partner studios' waivers: staff offer and withdraw times, members book and
// cancel them, and a member accepts a partner's waiver before a first visit there.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OrientationSlotsPanel } from '../src/components/admin/OrientationSlotsPanel';
import { OrientationRequestsPanel } from '../src/components/admin/OrientationRequestsPanel';
import { NetworkCard } from '../src/components/member/NetworkCard';
import { OrientationRequestPanel } from '../src/components/member/OrientationRequestPanel';
import { OrientationTimes } from '../src/components/member/OrientationTimes';
import { apiService } from '../src/services/apiService';
import type { MemberNetwork, OrientationRequest, OrientationSlot, PartnerWaiver, StudioLocation } from '../src/types';
import { daysFromToday, deferred, mockFetch, ok, requests } from './helpers';

const later = daysFromToday(5);
const slot = (id: string, overrides: Partial<OrientationSlot> = {}): OrientationSlot => ({
  id, date: later, time: '07:30', durationMinutes: 45, trainerName: 'Asha', locationId: 'LOC-1', locationName: 'Downtown', notes: '', booking: null, ...overrides
});
const request = (id: string, overrides: Partial<OrientationRequest> = {}): OrientationRequest => ({
  id, memberId: 'MEM-1', memberName: 'Priya Sharma', memberEmail: 'p@x.co', preferredDate: later, preferredTime: '07:30', notes: '', status: 'confirmed',
  createdAt: 'c', updatedAt: 'u', slotId: 'ORS-1', trainerName: 'Asha', ...overrides
});
const location = (id: string, name: string) => ({ id, name } as StudioLocation);

describe('booking a trainer\'s time (members)', () => {
  it('lists the free times, books one, and reports a time someone else took', async () => {
    vi.spyOn(apiService, 'getOpenOrientationSlots').mockResolvedValue([slot('ORS-1', { notes: 'Bring water' }), slot('ORS-2', { time: '09:00', trainerName: 'Ravi' })]);
    const book = vi.spyOn(apiService, 'bookOrientationSlot').mockResolvedValueOnce(request('REQ-1')).mockRejectedValueOnce(new Error('Someone has just booked that time. Choose another.')).mockRejectedValueOnce('boom');
    const onBooked = vi.fn();
    const onToast = vi.fn();
    render(<OrientationTimes onBooked={onBooked} onToast={onToast} />);
    expect(await screen.findByText('Bring water')).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: /Book .* at 07:30 with Asha/ }));
    expect(book).toHaveBeenCalledWith('ORS-1', '');
    expect(onBooked).toHaveBeenCalledWith(request('REQ-1'));
    expect(onToast).toHaveBeenCalledWith('Orientation booked', expect.stringContaining('with Asha'), 'success');
    expect(screen.queryByText('Bring water')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /with Ravi/ }));
    expect(onToast).toHaveBeenLastCalledWith('Orientation not booked', 'Someone has just booked that time. Choose another.', 'error');
    await u.click(screen.getByRole('button', { name: /with Ravi/ }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Orientation not booked', 'Please try again.', 'error'));
  });

  it('shows nothing while no time is on offer or the list cannot load, even after closing', async () => {
    const late = deferred<OrientationSlot[]>();
    vi.spyOn(apiService, 'getOpenOrientationSlots').mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(late.promise);
    const { container, unmount } = render(<OrientationTimes onBooked={vi.fn()} onToast={vi.fn()} />);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    unmount();
    const second = render(<OrientationTimes onBooked={vi.fn()} onToast={vi.fn()} />);
    await act(async () => {});
    expect(second.container).toBeEmptyDOMElement();
    second.unmount();
    render(<OrientationTimes onBooked={vi.fn()} onToast={vi.fn()} />).unmount();
    await act(async () => late.resolve([slot('ORS-9')]));
  });

  it('shows a booked time in the orientation panel, lets the member cancel it, and offers the times again', async () => {
    vi.spyOn(apiService, 'getMyOrientationRequests').mockResolvedValue([
      request('REQ-1'), request('REQ-0', { status: 'cancelled', preferredDate: daysFromToday(-3) }), request('REQ-P', { status: 'declined', slotId: undefined, trainerName: undefined })
    ]);
    vi.spyOn(apiService, 'getOpenOrientationSlots').mockResolvedValue([slot('ORS-2')]);
    const cancel = vi.spyOn(apiService, 'cancelOrientationRequest').mockResolvedValue(request('REQ-1', { status: 'cancelled' }));
    const onToast = vi.fn();
    render(<OrientationRequestPanel memberId="MEM-1" onToast={onToast} />);
    expect(await screen.findByText('Your orientation is booked')).toBeInTheDocument();
    expect(screen.getByText('Your orientation is booked').parentElement).toHaveTextContent('at 07:30 with Asha');
    expect(screen.queryByRole('button', { name: /Book / })).not.toBeInTheDocument();
    const earlier = screen.getByText('Previous requests').parentElement!;
    expect(within(earlier).getAllByText(/with Asha/)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /Cancel booking/ }));
    expect(cancel).toHaveBeenCalledWith('REQ-1');
    expect(onToast).toHaveBeenCalledWith('Booking cancelled', 'You can choose another time whenever you are ready.', 'info');
    expect(await screen.findByRole('button', { name: /Book / })).toBeInTheDocument();

    // Booking from the panel shows the booking at once.
    vi.spyOn(apiService, 'bookOrientationSlot').mockResolvedValue(request('REQ-2', { slotId: 'ORS-2' }));
    await userEvent.click(screen.getByRole('button', { name: /Book / }));
    expect(await screen.findByText('Your orientation is booked')).toBeInTheDocument();
  });
});

describe('orientation times (staff)', () => {
  it('offer a time at a chosen location, list the bookings, and withdraw times', async () => {
    vi.spyOn(apiService, 'getOrientationSlots').mockResolvedValue([slot('ORS-1', { booking: { requestId: 'REQ-1', memberId: 'MEM-1', memberName: 'Priya Sharma' } })]);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([location('LOC-1', 'Downtown'), location('LOC-2', 'North')]);
    const add = vi.spyOn(apiService, 'addOrientationSlot')
      .mockResolvedValueOnce(slot('ORS-0', { time: '06:00', locationId: 'LOC-2', locationName: 'North' }))
      .mockResolvedValueOnce(slot('ORS-3', { time: '18:00' }))
      .mockRejectedValueOnce(new Error('Choose a future date and time for the orientation'))
      .mockRejectedValueOnce('boom');
    const withdraw = vi.spyOn(apiService, 'withdrawOrientationSlot').mockResolvedValueOnce().mockResolvedValueOnce().mockRejectedValueOnce(new Error('Not found'));
    const onToast = vi.fn();
    render(<OrientationSlotsPanel onToast={onToast} />);
    expect(screen.getByText('Loading orientation times…')).toBeInTheDocument();
    expect(await screen.findByText('Booked by Priya Sharma')).toBeInTheDocument();

    const u = userEvent.setup();
    const form = within(screen.getByRole('form', { name: 'Offer an orientation time' }));
    const fill = async (locationId: string) => {
      await u.type(form.getByLabelText('Date'), later);
      await u.type(form.getByLabelText('Time'), '06:00');
      await u.type(form.getByLabelText('Trainer'), 'Asha');
      await u.type(form.getByLabelText('Note for members (optional)'), 'Wear shoes');
      await u.selectOptions(form.getByLabelText('Location'), locationId);
      await u.click(form.getByRole('button', { name: 'Add time' }));
    };
    await fill('LOC-2');
    expect(add).toHaveBeenLastCalledWith({ date: later, time: '06:00', durationMinutes: 45, trainerName: 'Asha', notes: 'Wear shoes', locationId: 'LOC-2' });
    expect(onToast).toHaveBeenLastCalledWith('Orientation time added', expect.stringContaining('at 06:00 with Asha'), 'success');
    await fill('');
    expect(add).toHaveBeenLastCalledWith({ date: later, time: '06:00', durationMinutes: 45, trainerName: 'Asha', notes: 'Wear shoes' });
    const listed = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(listed[0]).toContain('06:00');
    expect(listed[2]).toContain('18:00');
    await fill('');
    expect(onToast).toHaveBeenLastCalledWith('Orientation time not added', 'Choose a future date and time for the orientation', 'error');
    await u.click(form.getByRole('button', { name: 'Add time' }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Orientation time not added', 'Please try again.', 'error'));

    await u.click(screen.getByRole('button', { name: /Withdraw .* at 07:30/ }));
    expect(withdraw).toHaveBeenCalledWith('ORS-1');
    expect(onToast).toHaveBeenLastCalledWith('Orientation time withdrawn', 'Priya Sharma\'s booking was declined.', 'success');
    await u.click(screen.getByRole('button', { name: /Withdraw .* at 06:00/ }));
    expect(onToast).toHaveBeenLastCalledWith('Orientation time withdrawn', 'Members can no longer book it.', 'success');
    await u.click(screen.getByRole('button', { name: /Withdraw .* at 18:00/ }));
    expect(onToast).toHaveBeenLastCalledWith('Orientation time not withdrawn', 'Not found', 'error');
  });

  it('say when none are on offer or the list cannot load, hide the location for one location, and ignore late answers', async () => {
    const late = deferred<OrientationSlot[]>();
    const failing = deferred<OrientationSlot[]>();
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([location('LOC-1', 'Downtown')]);
    vi.spyOn(apiService, 'getOrientationSlots').mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom')
      .mockReturnValueOnce(late.promise).mockReturnValueOnce(failing.promise);
    const first = render(<OrientationSlotsPanel onToast={vi.fn()} />);
    expect(await screen.findByText('No orientation times are on offer.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Location')).not.toBeInTheDocument();
    first.unmount();
    const second = render(<OrientationSlotsPanel onToast={vi.fn()} />);
    expect(await screen.findByText('The orientation times could not be loaded. Offline')).toBeInTheDocument();
    second.unmount();
    const third = render(<OrientationSlotsPanel onToast={vi.fn()} />);
    expect(await screen.findByText('The orientation times could not be loaded. Please try again.')).toBeInTheDocument();
    third.unmount();
    render(<OrientationSlotsPanel onToast={vi.fn()} />).unmount();
    render(<OrientationSlotsPanel onToast={vi.fn()} />).unmount();
    await act(async () => { late.resolve([]); failing.reject(new Error('late')); });
  });

  it('name the trainer of a booked time among the requests', async () => {
    vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([request('REQ-1')]);
    vi.spyOn(apiService, 'getOrientationSlots').mockResolvedValue([]);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([]);
    render(<OrientationRequestsPanel onToast={vi.fn()} />);
    expect(await screen.findByText('Booked time with Asha')).toBeInTheDocument();
  });
});

describe('a partner studio\'s waiver (members)', () => {
  const network = (waiverAccepted: boolean): MemberNetwork => ({
    homeLocationId: 'LOC-1', homeLocationName: 'Downtown',
    places: [{ id: 'AGR-1', name: 'Iron Works', kind: 'partner', allowed: true, freeVisitsLeft: null, overQuotaFeeCents: null, waiverAccepted }]
  });
  const waiver: PartnerWaiver = { partnerName: 'Iron Works', version: 'studio-v2', text: 'I take part at my own risk.', acceptedAt: null };

  it('is read and signed before a first visit, then shows as accepted', async () => {
    vi.spyOn(apiService, 'getMyNetwork').mockResolvedValueOnce(network(false)).mockResolvedValueOnce(network(true));
    vi.spyOn(apiService, 'getPartnerWaiver').mockResolvedValue(waiver);
    const accept = vi.spyOn(apiService, 'acceptPartnerWaiver')
      .mockRejectedValueOnce(new Error('Type your full name as it is on your membership: Priya Sharma'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValueOnce({ ...waiver, acceptedAt: 'now' });
    render(<NetworkCard />);
    expect(await screen.findByText(/Accept their waiver before your first visit/)).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'Read Iron Works\'s waiver' }));
    expect(await screen.findByText('I take part at my own risk.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('I take part at my own risk.')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Read Iron Works\'s waiver' }));
    await u.type(await screen.findByLabelText('Type your full name to accept it'), 'Priya');
    await u.click(screen.getByRole('button', { name: 'Accept waiver' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Type your full name as it is on your membership: Priya Sharma');
    await u.click(screen.getByRole('button', { name: 'Accept waiver' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Please try again.'));
    await u.clear(screen.getByLabelText('Type your full name to accept it'));
    await u.type(screen.getByLabelText('Type your full name to accept it'), 'Priya Sharma');
    await u.click(screen.getByRole('button', { name: 'Accept waiver' }));
    expect(accept).toHaveBeenLastCalledWith('AGR-1', { signerName: 'Priya Sharma', version: 'studio-v2' });
    expect(await screen.findByText(/Waiver accepted\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Read Iron Works/ })).not.toBeInTheDocument();
  });

  it('says when it cannot be loaded, and ignores answers after closing', async () => {
    vi.spyOn(apiService, 'getMyNetwork').mockResolvedValue(network(false));
    const late = deferred<PartnerWaiver>();
    const failing = deferred<PartnerWaiver>();
    vi.spyOn(apiService, 'getPartnerWaiver').mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(late.promise).mockReturnValueOnce(failing.promise);
    render(<NetworkCard />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Read Iron Works\'s waiver' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The waiver could not be loaded. Offline');
    for (let open = 0; open < 2; open += 1) {
      await u.click(screen.getByRole('button', { name: 'Not now' }));
      await u.click(screen.getByRole('button', { name: 'Read Iron Works\'s waiver' }));
      expect(screen.getByRole('status')).toHaveTextContent('Loading the waiver…');
    }
    await u.click(screen.getByRole('button', { name: 'Not now' }));
    await act(async () => { late.resolve(waiver); failing.reject(new Error('late')); });
    expect(screen.queryByText('I take part at my own risk.')).not.toBeInTheDocument();
  });

  it('sends each request to its address', async () => {
    const mock = mockFetch({
      'GET /network/partners/AGR-1/waiver': ok(waiver),
      'POST /network/partners/AGR-1/waiver': ok(waiver),
      'GET /orientations/slots': ok([]),
      'POST /orientations/slots': ok(slot('ORS-1'), 201),
      'DELETE /orientations/slots/ORS-1': ok(null),
      'GET /orientations/slots/open': ok([]),
      'POST /orientations/slots/ORS-1/book': ok(request('REQ-1'), 201)
    });
    await apiService.getPartnerWaiver('AGR-1');
    await apiService.acceptPartnerWaiver('AGR-1', { signerName: 'P', version: 'v' });
    await apiService.getOrientationSlots();
    await apiService.addOrientationSlot({ date: later, time: '07:30', durationMinutes: 45, trainerName: 'A' });
    await apiService.withdrawOrientationSlot('ORS-1');
    await apiService.getOpenOrientationSlots();
    await apiService.bookOrientationSlot('ORS-1', '');
    expect(requests(mock)).toEqual([
      'GET /network/partners/AGR-1/waiver', 'POST /network/partners/AGR-1/waiver', 'GET /orientations/slots', 'POST /orientations/slots',
      'DELETE /orientations/slots/ORS-1', 'GET /orientations/slots/open', 'POST /orientations/slots/ORS-1/book'
    ]);
  });
});
