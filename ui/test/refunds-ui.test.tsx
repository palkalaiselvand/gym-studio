// Refunds of online payments (Phase 7): a member's online payments as staff see them, an admin's refund of all or part
// of one, and taking back the months a full refund paid for.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AdminDashboard } from '../src/components/admin/AdminDashboard';
import { MemberPaymentsModal } from '../src/components/admin/MemberPaymentsModal';
import { apiService } from '../src/services/apiService';
import type { Member, MemberPayment } from '../src/types';
import { deferred, makeMember, mockFetch, ok, requests } from './helpers';

const member = makeMember({ id: 'M-1', name: 'Asha Member' });

const payment = (overrides: Partial<MemberPayment> = {}): MemberPayment => ({
  id: 'PAY-1', memberId: 'M-1', purpose: 'renewal', months: 3, amount: 5997, currency: 'INR', provider: 'razorpay', status: 'paid',
  providerOrderId: 'order_1', providerPaymentId: 'pay_1', createdAt: '2026-12-20T10:00:00.000Z', paidAt: '2026-12-20T10:01:00.000Z', ...overrides
});

const props = (overrides: Partial<React.ComponentProps<typeof MemberPaymentsModal>> = {}) => ({
  member, canRefund: true, onClose: vi.fn(), onMemberChanged: vi.fn(), onToast: vi.fn(), ...overrides
});

describe('a member\'s online payments', () => {
  it('lists each payment with its refunds, newest first as the API sends them', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValue([
      payment({ id: 'PAY-3', providerSubscriptionId: 'sub_1', months: 1, amount: 1999 }),
      payment({
        id: 'PAY-2', refunds: [
          { id: 'REF-1', providerRefundId: 'rfnd_1', amount: 500, status: 'processed', reason: 'Missed a week', createdAt: '2026-12-21T00:00:00.000Z' },
          { id: 'REF-2', providerRefundId: 'rfnd_2', amount: 5497, status: 'pending', reason: 'Moved away', createdAt: '2026-12-22T00:00:00.000Z', monthsTakenBack: 3 },
          { id: 'REF-3', providerRefundId: null, amount: 100, status: 'failed', reason: 'Old', createdAt: '2026-12-22T00:00:00.000Z', monthsTakenBack: 1 }
        ]
      }),
      payment({ id: 'PAY-1', purpose: 'activation', months: 1, amount: 1999, status: 'created', providerPaymentId: null, paidAt: null })
    ]);
    render(<MemberPaymentsModal {...props()} />);
    expect(screen.getByText('Loading payments…')).toBeInTheDocument();
    const items = await screen.findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('₹1,999 for 1 month (automatic renewal)');
    expect(items[0]).toHaveTextContent(/^.*Paid ·/);
    expect(items[1]).toHaveTextContent('₹5,997 for 3 months');
    expect(items[1]).toHaveTextContent('Refund of ₹500 returned: Missed a week');
    expect(items[1]).toHaveTextContent('Refund of ₹5,497 on its way: Moved away (3 months taken back)');
    expect(items[1]).toHaveTextContent('Refund of ₹100 failed: Old (1 month taken back)');
    // Refunded in full, not counting the one that failed.
    expect(within(items[1]).queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    expect(within(items[0]).getByRole('button', { name: 'Refund' })).toBeInTheDocument();
    expect(items[2]).toHaveTextContent('₹1,999 for 1 month (first month)');
    expect(items[2]).toHaveTextContent('Not paid');
    expect(within(items[2]).queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    expect(apiService.getMemberPayments).toHaveBeenCalledWith('M-1');
  });

  it('offers no refund to staff or for a payment refunded in full, and says when there are no payments or they cannot load', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValueOnce([payment()]).mockResolvedValueOnce([
      payment({ refunds: [{ id: 'REF-1', providerRefundId: 'rfnd_1', amount: 5997, status: 'processed', reason: 'All', createdAt: '2026-12-21T00:00:00.000Z' }] })
    ]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom');
    const staffView = render(<MemberPaymentsModal {...props({ canRefund: false })} />);
    await screen.findByRole('listitem');
    expect(screen.queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    staffView.unmount();
    const full = render(<MemberPaymentsModal {...props()} />);
    await screen.findByRole('listitem');
    expect(screen.queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    full.unmount();
    const empty = render(<MemberPaymentsModal {...props()} />);
    expect(await screen.findByText(/^No online payments yet/)).toBeInTheDocument();
    empty.unmount();
    const offline = render(<MemberPaymentsModal {...props()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The payments could not be loaded. Offline');
    offline.unmount();
    render(<MemberPaymentsModal {...props()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The payments could not be loaded. Please try again.');
  });

  it('ignores payments that arrive after closing, and closes from its button or the backdrop', async () => {
    const late = deferred<MemberPayment[]>();
    vi.spyOn(apiService, 'getMemberPayments').mockReturnValueOnce(late.promise).mockResolvedValue([]);
    const first = render(<MemberPaymentsModal {...props()} />);
    first.unmount();
    await act(async () => late.resolve([payment()]));
    const given = props();
    render(<MemberPaymentsModal {...given} />);
    await screen.findByText(/^No online payments yet/);
    await userEvent.click(screen.getByRole('dialog'));
    expect(given.onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('dialog').parentElement!);
    expect(given.onClose).toHaveBeenCalledTimes(2);
  });

  it('ignores a failed load that arrives after closing', async () => {
    const late = deferred<MemberPayment[]>();
    vi.spyOn(apiService, 'getMemberPayments').mockReturnValueOnce(late.promise);
    const { unmount } = render(<MemberPaymentsModal {...props()} />);
    unmount();
    await act(async () => late.reject(new Error('late')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('refunding a payment', () => {
  it('refunds the whole payment and takes back its months when asked, then shows the refund', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValue([payment(), payment({ id: 'PAY-0', status: 'created', providerPaymentId: null })]);
    const changed = { ...member, membership: { ...member.membership, endDate: '2027-01-01' } };
    const refunded = payment({ refunds: [{ id: 'REF-1', providerRefundId: 'rfnd_1', amount: 5997, status: 'pending', reason: 'Moved away', createdAt: 'x', monthsTakenBack: 3 }] });
    const refund = vi.spyOn(apiService, 'refundPayment').mockResolvedValue({ payment: refunded, member: changed });
    const given = props();
    render(<MemberPaymentsModal {...given} />);
    const u = userEvent.setup();
    await u.click((await screen.findAllByRole('button', { name: 'Refund' }))[0]);
    expect(screen.getByLabelText('Amount to refund (up to ₹5,997)')).toHaveValue(5997);
    await u.type(screen.getByLabelText('Reason'), 'Moved away');
    await u.click(screen.getByLabelText('Also take back the 3 months this payment paid for'));
    await u.click(screen.getByRole('button', { name: 'Refund ₹5,997' }));
    expect(refund).toHaveBeenCalledWith('PAY-1', { amount: 5997, reason: 'Moved away', takeBackMonths: true });
    expect(await screen.findByText('Refund of ₹5,997 on its way: Moved away (3 months taken back)')).toBeInTheDocument();
    expect(given.onMemberChanged).toHaveBeenCalledWith(changed);
    expect(given.onToast).toHaveBeenCalledWith('Refund started', 'Razorpay is returning ₹5,997 to Asha Member. Normal refunds take 5 to 7 working days.', 'success');
    expect(screen.queryByRole('form', { name: 'Refund' })).not.toBeInTheDocument();
  });

  it('refunds part of a payment without taking months back, and says why a refund failed', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValue([payment({ months: 1, amount: 1999 })]);
    const refund = vi.spyOn(apiService, 'refundPayment')
      .mockRejectedValueOnce(new Error('Razorpay refused the refund. Check the payment and your account balance in the Razorpay dashboard'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValue({ payment: payment({ months: 1, amount: 1999 }), member: null });
    const given = props();
    render(<MemberPaymentsModal {...given} />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Refund' }));
    expect(screen.getByLabelText('Also take back the month this payment paid for')).toBeInTheDocument();
    const amount = screen.getByLabelText('Amount to refund (up to ₹1,999)');
    await u.clear(amount);
    expect(screen.getByRole('button', { name: 'Refund ₹0' })).toBeInTheDocument();
    await u.type(amount, '500');
    expect(screen.queryByLabelText(/Also take back/)).not.toBeInTheDocument();
    await u.type(screen.getByLabelText('Reason'), 'Goodwill');
    await u.click(screen.getByRole('button', { name: 'Refund ₹500' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Razorpay refused the refund.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refund ₹500' })).toBeEnabled());
    await u.click(screen.getByRole('button', { name: 'Refund ₹500' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The refund could not be made.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refund ₹500' })).toBeEnabled());
    await u.click(screen.getByRole('button', { name: 'Refund ₹500' }));
    await waitFor(() => expect(given.onToast).toHaveBeenCalled());
    expect(refund).toHaveBeenLastCalledWith('PAY-1', { amount: 500, reason: 'Goodwill' });
    expect(given.onMemberChanged).not.toHaveBeenCalled();
  });

  it('can be put away without refunding', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValue([payment()]);
    render(<MemberPaymentsModal {...props()} />);
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Refund' }));
    await u.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Reason')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refund' })).toBeInTheDocument();
  });
});

describe('the payments button in the member directory', () => {
  const dashboard = (members: Member[], extra: Partial<React.ComponentProps<typeof AdminDashboard>> = {}) => render(
    <AdminDashboard
      members={members} canManageMembers canDeleteMembers canRenewMemberships canActivateMembers canManageTeam={false}
      onStartEnrollment={vi.fn()} onUpdateMember={vi.fn()} onDeleteMember={vi.fn()} onQuickRenew={vi.fn()} onActivateMember={vi.fn()}
      onReviewIdentity={vi.fn()} onToast={vi.fn()} {...extra}
    />
  );

  it('opens the member\'s payments, and is not shown without a way to update the member', async () => {
    vi.spyOn(apiService, 'getMemberPayments').mockResolvedValue([payment()]);
    const view = dashboard([member], { onMemberChanged: vi.fn() });
    await userEvent.click(screen.getByTitle('Online payments and refunds'));
    expect(await screen.findByRole('heading', { name: 'Online payments: Asha Member' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Refund' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('heading', { name: 'Online payments: Asha Member' })).not.toBeInTheDocument();
    view.unmount();
    dashboard([member]);
    expect(screen.queryByTitle('Online payments and refunds')).not.toBeInTheDocument();
  });
});

describe('the refund requests', () => {
  it('sends each to its address', async () => {
    const mock = mockFetch({ 'GET /payments': ok([]), 'POST /payments/PAY-1/refund': ok({ payment: payment(), member: null }, 201) });
    await apiService.getMemberPayments('M 1');
    await apiService.refundPayment('PAY-1', { amount: 500, reason: 'Goodwill' });
    expect(requests(mock)).toEqual(['GET /payments', 'POST /payments/PAY-1/refund']);
    expect(String(mock.mock.calls[0][0])).toContain('memberId=M%201');
    expect(JSON.parse(mock.mock.calls[1][1]!.body as string)).toEqual({ amount: 500, reason: 'Goodwill' });
  });
});
