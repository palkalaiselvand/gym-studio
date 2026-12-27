// The studio's messages (#77): a member's message choices, the admin's list of messages, the note that an
// invitation went by email, and the choices offered when joining.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StaffInvites } from '../src/components/admin/StaffInvites';
import { StudioMessagesPanel } from '../src/components/admin/StudioMessagesPanel';
import { ContactPreferencesCard } from '../src/components/member/ContactPreferencesCard';
import { apiService } from '../src/services/apiService';
import type { StudioMessages, StudioNotification } from '../src/types';
import { deferred, makeMember, mockFetch, ok, requests } from './helpers';

const note = (overrides: Partial<StudioNotification> = {}): StudioNotification => ({
  id: 'MSG-1', channel: 'email', to: 'priya@example.test', template: 'renewal-due', subject: 'Ends soon', status: 'sent', attempts: 1,
  memberId: 'M-1', createdAt: '2026-12-27T04:00:00.000Z', sendAfter: '2026-12-27T04:00:00.000Z', sentAt: '2026-12-27T04:01:00.000Z', error: null, ...overrides
});

describe('a member\'s message choices', () => {
  it('start from what the member chose, or reminders only, and save only what changed', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const fresh = render(<ContactPreferencesCard member={makeMember()} onSave={onSave} />);
    expect(screen.getByLabelText('Remind me before my pause or membership ends')).toBeChecked();
    expect(screen.getByLabelText('Send me tips in my first month')).not.toBeChecked();
    expect(screen.getByLabelText('Text me as well as emailing')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save message choices' })).toBeDisabled();
    fresh.unmount();

    const pending = deferred<void>();
    onSave.mockReturnValueOnce(pending.promise);
    render(<ContactPreferencesCard member={makeMember({ contactPreferences: { reminders: false, tips: true, sms: false, updatedAt: 'x' } })} onSave={onSave} />);
    expect(screen.getByLabelText('Remind me before my pause or membership ends')).not.toBeChecked();
    const u = userEvent.setup();
    await u.click(screen.getByLabelText('Text me as well as emailing'));
    await u.click(screen.getByLabelText('Remind me before my pause or membership ends'));
    await u.click(screen.getByLabelText('Send me tips in my first month'));
    await u.click(screen.getByRole('button', { name: 'Save message choices' }));
    expect(onSave).toHaveBeenCalledWith({ reminders: true, tips: false, sms: true });
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => pending.resolve());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save message choices' })).toBeEnabled());
  });
});

describe('the admin\'s list of messages', () => {
  it('says what is set up and lists the latest messages with their state', async () => {
    vi.spyOn(apiService, 'getStudioMessages').mockResolvedValue({
      email: true, sms: false, messages: [
        note(),
        note({ id: 'MSG-2', channel: 'sms', to: '+91 98765 43210', template: 'welcome-day-1', status: 'failed', error: 'Gateway said no', sentAt: null }),
        note({ id: 'MSG-3', template: 'staff-invite', status: 'queued', sentAt: null }),
        note({ id: 'MSG-4', template: 'freeze-ending', status: 'skipped', error: 'Email turned off before it went', sentAt: null }),
        note({ id: 'MSG-5', template: 'welcome-day-7' }), note({ id: 'MSG-6', template: 'welcome-day-30' })
      ]
    });
    render(<StudioMessagesPanel />);
    expect(screen.getByText('Loading messages…')).toBeInTheDocument();
    expect(await screen.findByText(/Email is on and text messages are off on this server\./)).toBeInTheDocument();
    expect(screen.queryByText(/Ask the Gym Studio team/)).not.toBeInTheDocument();
    const rows = screen.getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(rows[0]).toContain('Membership ending (email)');
    expect(rows[0]).toContain('Sent');
    expect(rows[1]).toContain('Welcome, day 1 (text)');
    expect(rows[1]).toContain('Failed: Gateway said no');
    expect(rows[2]).toContain('Staff invitation (email)');
    expect(rows[2]).toContain('Waiting to go');
    expect(rows[3]).toContain('Not sent: Email turned off before it went');
    expect(rows[4]).toContain('Welcome, day 7');
    expect(rows[5]).toContain('Welcome, day 30');
    expect(rows[3]).toContain('Pause ending');
  });

  it('says when nothing is set up or sent, and when the list cannot load', async () => {
    const empty: StudioMessages = { email: false, sms: false, messages: [] };
    vi.spyOn(apiService, 'getStudioMessages').mockResolvedValueOnce({ ...empty, sms: true }).mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom');
    const textsOnly = render(<StudioMessagesPanel />);
    expect(await screen.findByText(/Email is off and text messages are on/)).toBeInTheDocument();
    expect(screen.queryByText(/Ask the Gym Studio team/)).not.toBeInTheDocument();
    textsOnly.unmount();
    const first = render(<StudioMessagesPanel />);
    expect(await screen.findByText(/Ask the Gym Studio team to set up an email or SMS provider/)).toBeInTheDocument();
    expect(screen.getByText('No messages yet.')).toBeInTheDocument();
    first.unmount();
    const second = render(<StudioMessagesPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The messages could not be loaded. Offline');
    second.unmount();
    render(<StudioMessagesPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The messages could not be loaded. Please try again.');
  });

  it('ignores a list or a failure that arrives after closing', async () => {
    const late = deferred<StudioMessages>();
    const failing = deferred<StudioMessages>();
    vi.spyOn(apiService, 'getStudioMessages').mockReturnValueOnce(late.promise).mockReturnValueOnce(failing.promise);
    render(<StudioMessagesPanel />).unmount();
    render(<StudioMessagesPanel />).unmount();
    await act(async () => { late.resolve({ email: true, sms: true, messages: [] }); failing.reject(new Error('late')); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads from its address', async () => {
    const mock = mockFetch({ 'GET /notifications': ok({ email: false, sms: false, messages: [] }) });
    await apiService.getStudioMessages();
    expect(requests(mock)).toEqual(['GET /notifications']);
  });
});

describe('an invitation that went by email', () => {
  it('says so beside the link', async () => {
    vi.spyOn(apiService, 'getInvites').mockResolvedValue([]);
    vi.spyOn(apiService, 'inviteStaff').mockResolvedValue({
      id: 'INV-1', email: 'coach@lotus.test', role: 'staff', expiresAt: '2026-12-29T10:00:00.000Z', url: '/t/lotus/invite/abc', emailed: true
    });
    render(<StaffInvites onCountChange={vi.fn()} />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('Email'), 'coach@lotus.test');
    await u.click(screen.getByRole('button', { name: /create invitation link/i }));
    expect(await screen.findByText('We emailed this link to coach@lotus.test.')).toBeInTheDocument();
  });
});
