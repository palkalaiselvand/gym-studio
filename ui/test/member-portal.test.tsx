import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberPortal } from '../src/components/member/MemberPortal';
import { apiService } from '../src/services/apiService';
import type { Member, ScheduledClass } from '../src/types';
import { makeMember, makeStudio } from './helpers';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const studio = makeStudio();
const firstClass = studio.classes.find((cls) => cls.spotsLeft > 0 && !['High', 'Extreme'].includes(cls.intensity))!;

function renderPortal(member: Member = makeMember(), { classes = studio.classes, ...overrides }: Partial<React.ComponentProps<typeof MemberPortal>> & { classes?: ScheduledClass[] } = {}) {
  const props = { member, studio, onUpdateMember: vi.fn().mockResolvedValue(undefined), onMemberChanged: vi.fn(), onToast: vi.fn(), ...overrides };
  // The class tab reads the live class list, not the studio record; each test's classes come from there.
  vi.spyOn(apiService, 'getClasses').mockResolvedValue(classes);
  return { props, ...render(<MemberPortal {...props} />) };
}

const tab = (name: RegExp) => screen.getByRole('button', { name });
const classCard = (name: string) => screen.getByText(name).closest('.class-card') as HTMLElement;

beforeEach(() => {
  vi.spyOn(apiService, 'getAccessPass').mockResolvedValue({ token: 't', expiresAt: '2027-01-01T00:00:00.000Z' });
  vi.spyOn(apiService, 'getClassBookings').mockResolvedValue([]);
  vi.spyOn(apiService, 'getMyWaitlistedClasses').mockResolvedValue([]);
  vi.spyOn(apiService, 'getMyOrientationRequests').mockResolvedValue([]);
  vi.spyOn(apiService, 'getCancelledClasses').mockResolvedValue([]);
});

describe('profile tab', () => {
  it('shows stats, plan details, contact, emergency contact, and recent visits', async () => {
    const member = makeMember({
      attendanceStreak: 6, totalCheckIns: 42, joinDate: '2026-01-15',
      emergencyContact: { name: 'Pat', phone: '555-9', relation: 'Partner' },
      recentVisits: [{ id: 'v1', date: '2026-12-01', time: '07:00', activity: 'Morning lift' }]
    }, { tier: 'Gold', notes: 'Late payer', autoRenew: true });
    renderPortal(member);
    expect(screen.getByText('6 Days 🔥')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('Gold Plan')).toBeInTheDocument();
    expect(screen.getByText('On: Razorpay renews it each month')).toBeInTheDocument();
    expect(screen.getByText('Pat (Partner)')).toBeInTheDocument();
    // Staff's admin notes are not for the member.
    expect(screen.queryByText(/Late payer/)).not.toBeInTheDocument();
    expect(screen.getByText('Morning lift')).toBeInTheDocument();
    expect(await screen.findByAltText('Short-lived studio access QR code')).toBeInTheDocument();
  });

  it('shows fallbacks for missing contact details, visits, and an unknown tier', () => {
    renderPortal(makeMember({ emergencyContact: undefined as never, recentVisits: undefined as never }, { tier: 'Diamond' as never, paymentStatus: 'overdue' }));
    expect(screen.getByText('None listed')).toBeInTheDocument();
    expect(screen.getByText('No phone provided')).toBeInTheDocument();
    expect(screen.getByText('No recent studio visits recorded yet.')).toBeInTheDocument();
    expect(screen.getByText('Off: renew it yourself')).toBeInTheDocument();
    expect(screen.getByText('Included Benefits with Diamond:')).toBeInTheDocument();
  });

  it('shows a contact without a relationship', () => {
    renderPortal(makeMember({ emergencyContact: { name: 'Sam', phone: '', relation: '' }, recentVisits: [] }));
    expect(screen.getByText('Sam')).toBeInTheDocument();
    expect(screen.getByText('No recent studio visits recorded yet.')).toBeInTheDocument();
  });

  it('saves the member\'s message choices and reports failures', async () => {
    const onUpdateMember = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Tips must be true or false')).mockRejectedValueOnce('boom');
    const { props } = renderPortal(makeMember(), { onUpdateMember });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await userEvent.click(screen.getByLabelText('Send me tips in my first month'));
      await userEvent.click(screen.getByRole('button', { name: 'Save message choices' }));
      await userEvent.click(screen.getByLabelText('Send me tips in my first month'));
    }
    expect(onUpdateMember).toHaveBeenCalledWith('MEM-T1', { contactPreferences: { reminders: true, tips: true, sms: false } });
    expect(props.onToast).toHaveBeenCalledWith('Message choices saved', 'The studio will send you only what you chose.', 'success');
    expect(props.onToast).toHaveBeenCalledWith('Message choices not saved', 'Tips must be true or false', 'error');
    expect(props.onToast).toHaveBeenCalledWith('Message choices not saved', 'Your choices could not be saved.', 'error');
  });

  it('saves profile edits and reports failures', async () => {
    const onUpdateMember = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Members may only update their phone, emergency contact, and message choices')).mockRejectedValueOnce('boom');
    const { props } = renderPortal(makeMember(), { onUpdateMember });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await userEvent.click(screen.getByRole('button', { name: /edit profile/i }));
      await userEvent.click(screen.getByRole('button', { name: /update profile/i }));
    }
    expect(onUpdateMember).toHaveBeenCalledWith('MEM-T1', expect.objectContaining({ phone: '555-0100' }));
    await waitFor(() => expect(props.onToast).toHaveBeenCalledWith('Profile Updated', expect.any(String), 'success'));
    expect(props.onToast).toHaveBeenCalledWith('Profile update failed', 'Members may only update their phone, emergency contact, and message choices', 'error');
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Profile update failed', 'Your changes could not be saved.', 'error'));
    await userEvent.click(screen.getByRole('button', { name: /edit profile/i }));
    await userEvent.click(within(document.querySelector('.modal-dialog') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Update My Contact Profile')).not.toBeInTheDocument();
  });
});

describe('other tabs', () => {
  it('shows studio details, orientation, and rules', async () => {
    renderPortal();
    await userEvent.click(tab(/studio info/i));
    expect(screen.getByRole('heading', { name: studio.name })).toBeInTheDocument();
    await userEvent.click(tab(/orientation/i));
    expect(await screen.findByRole('button', { name: 'Request orientation' })).toBeInTheDocument();
    await userEvent.click(tab(/rules & etiquette/i));
    expect(screen.getByText(studio.rules[0])).toBeInTheDocument();
    await userEvent.click(tab(/my membership/i));
    expect(screen.getByText('Workout Streak')).toBeInTheDocument();
  });
});

describe('class schedule tab', () => {
  it('loads existing bookings and waitlists, books, cancels, joins, and leaves', async () => {
    const full = studio.classes.find((cls) => cls.id !== firstClass.id && !['High', 'Extreme'].includes(cls.intensity)) ?? studio.classes[1];
    const classes = studio.classes.map((cls): ScheduledClass => cls.id === full.id ? { ...cls, spotsLeft: 0, intensity: 'Low' } : cls);
    vi.spyOn(apiService, 'getMyWaitlistedClasses').mockResolvedValue([]);
    vi.spyOn(apiService, 'bookClass').mockResolvedValue(undefined);
    vi.spyOn(apiService, 'cancelClass').mockResolvedValue(undefined);
    vi.spyOn(apiService, 'joinWaitlist').mockResolvedValue({ classId: full.id, position: 1 });
    vi.spyOn(apiService, 'leaveWaitlist').mockResolvedValue(undefined);
    const { props } = renderPortal(makeMember(), { classes });
    await userEvent.click(tab(/class schedule/i));
    expect(screen.queryByText(/class booking is unavailable/i)).not.toBeInTheDocument();

    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Book Spot' }));
    expect(await within(classCard(firstClass.name)).findByRole('button', { name: 'Booked' })).toBeInTheDocument();
    expect(props.onToast).toHaveBeenCalledWith('Class Booked!', expect.stringContaining(firstClass.name), 'success');
    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Booked' }));
    expect(await within(classCard(firstClass.name)).findByRole('button', { name: 'Book Spot' })).toBeInTheDocument();
    expect(props.onToast).toHaveBeenCalledWith('Booking Cancelled', expect.any(String), 'info');

    await userEvent.click(within(classCard(full.name)).getByRole('button', { name: 'Join Waitlist' }));
    expect(await within(classCard(full.name)).findByRole('button', { name: 'On Waitlist' })).toBeInTheDocument();
    await userEvent.click(within(classCard(full.name)).getByRole('button', { name: 'On Waitlist' }));
    expect(await within(classCard(full.name)).findByRole('button', { name: 'Join Waitlist' })).toBeInTheDocument();
    expect(props.onToast).toHaveBeenCalledWith('Waitlist Updated', expect.any(String), 'info');
  });

  it('keeps one entry when a booking or waitlist list loads while the request is in flight', async () => {
    const full = studio.classes.find((cls) => cls.id !== firstClass.id)!;
    const classes = studio.classes.map((cls): ScheduledClass => cls.id === full.id ? { ...cls, spotsLeft: 0, intensity: 'Low' } : cls);
    const bookings = deferred<string[]>();
    const waitlist = deferred<string[]>();
    vi.spyOn(apiService, 'getClassBookings').mockReturnValue(bookings.promise);
    vi.spyOn(apiService, 'getMyWaitlistedClasses').mockReturnValue(waitlist.promise);
    const book = deferred<void>();
    const join = deferred<{ classId: string; position: number }>();
    vi.spyOn(apiService, 'bookClass').mockReturnValue(book.promise);
    vi.spyOn(apiService, 'joinWaitlist').mockReturnValue(join.promise);
    renderPortal(makeMember(), { classes });
    await userEvent.click(tab(/class schedule/i));
    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Book Spot' }));
    await userEvent.click(within(classCard(full.name)).getByRole('button', { name: 'Join Waitlist' }));
    await act(async () => { bookings.resolve([firstClass.id]); waitlist.resolve([full.id]); });
    await act(async () => { book.resolve(); join.resolve({ classId: full.id, position: 1 }); });
    expect(within(classCard(firstClass.name)).getAllByRole('button', { name: 'Booked' })).toHaveLength(1);
    expect(within(classCard(full.name)).getAllByRole('button', { name: 'On Waitlist' })).toHaveLength(1);
  });

  it('reports booking, cancellation, and waitlist failures', async () => {
    const full = studio.classes.find((cls) => cls.id !== firstClass.id)!;
    const classes = studio.classes.map((cls): ScheduledClass => cls.id === full.id ? { ...cls, spotsLeft: 0, intensity: 'Low' } : cls);
    vi.spyOn(apiService, 'getClassBookings').mockResolvedValue([firstClass.id]);
    vi.spyOn(apiService, 'getMyWaitlistedClasses').mockResolvedValue([]);
    vi.spyOn(apiService, 'cancelClass').mockRejectedValueOnce(new Error('Class reservation was not found')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'joinWaitlist').mockRejectedValueOnce(new Error('This class still has open spots')).mockRejectedValueOnce('boom');
    const { props } = renderPortal(makeMember(), { classes });
    await userEvent.click(tab(/class schedule/i));
    const booked = await within(classCard(firstClass.name)).findByRole('button', { name: 'Booked' });
    await userEvent.click(booked);
    await waitFor(() => expect(props.onToast).toHaveBeenCalledWith('Cancellation failed', 'Class reservation was not found', 'error'));
    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Booked' }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Cancellation failed', 'The reservation could not be cancelled.', 'error'));
    await userEvent.click(within(classCard(full.name)).getByRole('button', { name: 'Join Waitlist' }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Waitlist update failed', 'This class still has open spots', 'error'));
    await userEvent.click(within(classCard(full.name)).getByRole('button', { name: 'Join Waitlist' }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Waitlist update failed', 'The waitlist could not be updated.', 'error'));
  });

  it('reports book and leave-waitlist failures', async () => {
    vi.spyOn(apiService, 'getMyWaitlistedClasses').mockResolvedValue([studio.classes[1].id]);
    vi.spyOn(apiService, 'bookClass').mockRejectedValueOnce(new Error('Class is completely booked')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'leaveWaitlist').mockRejectedValueOnce(new Error('You are not on the waitlist for this class')).mockRejectedValueOnce('boom');
    const { props } = renderPortal();
    await userEvent.click(tab(/class schedule/i));
    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Book Spot' }));
    await waitFor(() => expect(props.onToast).toHaveBeenCalledWith('Class booking failed', 'Class is completely booked', 'error'));
    await userEvent.click(within(classCard(firstClass.name)).getByRole('button', { name: 'Book Spot' }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Class booking failed', 'The class could not be booked.', 'error'));
    const waiting = await within(classCard(studio.classes[1].name)).findByRole('button', { name: 'On Waitlist' });
    await userEvent.click(waiting);
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Waitlist update failed', 'You are not on the waitlist for this class', 'error'));
    await userEvent.click(within(classCard(studio.classes[1].name)).getByRole('button', { name: 'On Waitlist' }));
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Waitlist update failed', 'The waitlist could not be updated.', 'error'));
  });

  it('shows the open spots of the live class list, not of the studio record, and reads them again after each action', async () => {
    vi.spyOn(apiService, 'bookClass').mockResolvedValue(undefined);
    renderPortal(makeMember(), { classes: [{ ...firstClass, spotsLeft: 7 }] });
    vi.mocked(apiService.getClasses).mockResolvedValueOnce([{ ...firstClass, spotsLeft: 7 }]).mockResolvedValueOnce([{ ...firstClass, spotsLeft: 6 }]);
    await userEvent.click(tab(/class schedule/i));
    expect(await screen.findByText('7 spots available')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Book Spot' }));
    expect(await screen.findByText('6 spots available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Booked' })).toBeInTheDocument();
  });

  it('offers the waitlist when the last spot went to someone else', async () => {
    vi.spyOn(apiService, 'bookClass').mockRejectedValueOnce(new Error('Class is completely booked'));
    renderPortal(makeMember(), { classes: [{ ...firstClass, spotsLeft: 0 }] });
    vi.mocked(apiService.getClasses).mockResolvedValueOnce([{ ...firstClass, spotsLeft: 1 }]);
    await userEvent.click(tab(/class schedule/i));
    await userEvent.click(await screen.findByRole('button', { name: 'Book Spot' }));
    expect(await screen.findByRole('button', { name: 'Join Waitlist' })).toBeInTheDocument();
  });

  it('blocks booking for an inactive membership and flags classes that need clearance', async () => {
    renderPortal(makeMember({ healthScreening: { flagged: true, physicianClearanceRequired: true } }, { status: 'pending', paymentStatus: 'pending' }));
    await userEvent.click(tab(/class schedule/i));
    expect(screen.getByText(/class booking is unavailable until your membership is activated/i)).toBeInTheDocument();
    expect(screen.getByText(/recommends physician clearance/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Activation Required' }).length).toBeGreaterThan(0);
  });

  it('reports a failure to load reservations, and ignores late results after unmounting', async () => {
    vi.spyOn(apiService, 'getClassBookings').mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    const first = renderPortal();
    await waitFor(() => expect(first.props.onToast).toHaveBeenCalledWith('Class schedule unavailable', 'Forbidden', 'error'));
    await userEvent.click(tab(/class schedule/i));
    expect(screen.getByRole('alert')).toHaveTextContent(/your reservations could not be loaded/i);
    first.unmount();
    const second = renderPortal();
    await waitFor(() => expect(second.props.onToast).toHaveBeenCalledWith('Class schedule unavailable', 'Could not load reservations.', 'error'));
    second.unmount();

    const ok = deferred<string[]>();
    const failed = deferred<string[]>();
    vi.spyOn(apiService, 'getClassBookings').mockReturnValueOnce(ok.promise).mockReturnValueOnce(failed.promise);
    const third = renderPortal();
    third.unmount();
    const fourth = renderPortal();
    fourth.unmount();
    await act(async () => { ok.resolve(['x']); failed.reject(new Error('late')); });
    expect(third.props.onToast).not.toHaveBeenCalled();
    expect(fourth.props.onToast).not.toHaveBeenCalled();
  });
});

describe('points tab', () => {
  it('shows the member\'s points and perks', async () => {
    vi.spyOn(apiService, 'getMyLoyalty').mockResolvedValue({
      memberId: 'M', points: 40, streakWeeks: 0, streakAtRisk: false, referralCode: 'REF-AAAAAA', referralsConverted: 0, referralsPending: 0, entries: [], coupons: []
    });
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    renderPortal();
    await userEvent.click(tab(/points & perks/i));
    expect(await screen.findByText('40 points')).toBeInTheDocument();
  });
});

describe('recovery and training tab', () => {
  it('shows the member\'s bookings and credits', async () => {
    vi.spyOn(apiService, 'getMyOfferings').mockResolvedValue({
      memberId: 'M', ptCredits: 3, ptCreditLots: [{ expiresOn: null, credits: 3 }], ptSessions: [], recoveryBookings: [], strikes: 0, blockedUntil: null
    });
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([]);
    renderPortal();
    await userEvent.click(tab(/recovery & training/i));
    expect(await screen.findByText('3 credits')).toBeInTheDocument();
  });
});
