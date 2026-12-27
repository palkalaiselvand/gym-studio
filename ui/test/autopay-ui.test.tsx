// Automatic monthly renewal through the studio's Razorpay account (Phase 7): the member's card for turning it on and
// off, Checkout set up for a subscription, and staff turning it off from the member directory.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminDashboard } from '../src/components/admin/AdminDashboard';
import { PayOnline } from '../src/components/member/PayOnline';
import { apiService } from '../src/services/apiService';
import type { AutopayCheckout, Member, MembershipAutopay } from '../src/types';
import { CHECKOUT_SCRIPT, setUpWithCheckout, type RazorpayConstructor } from '../src/utils/razorpayCheckout';
import { makeMember, mockFetch, ok, requests } from './helpers';

const SETUP: AutopayCheckout = {
  provider: 'razorpay', keyId: 'rzp_test_AbCdEf123456', subscriptionId: 'sub_1', amount: 199_900, currency: 'INR', studioName: 'Iron Works',
  description: 'Gold membership, renews monthly', firstChargeOn: '2027-01-24', prefill: { name: 'Test Member', email: 't@example.test', contact: '+91 98' }
};

const autopay = (status: MembershipAutopay['status'], firstChargeOn: string | null = '2027-01-24'): MembershipAutopay => ({
  provider: 'razorpay', subscriptionId: 'sub_1', status, amount: 1999, requestedAt: '2026-12-27T10:00:00.000Z', firstChargeOn
});

const active = (membership: Partial<Member['membership']> = {}) =>
  makeMember({}, { status: 'active', paymentStatus: 'paid', pricePerMonth: 1999, endDate: '2027-01-26', ...membership });

/** A stand-in for Razorpay Checkout: records its options and what the test makes the member do. */
class FakeRazorpay {
  static last: FakeRazorpay;
  options: ConstructorParameters<RazorpayConstructor>[0];
  failed: ((response: { error?: { description?: string } }) => void) | null = null;
  opened = false;
  constructor(options: ConstructorParameters<RazorpayConstructor>[0]) {
    this.options = options;
    FakeRazorpay.last = this;
  }
  open() { this.opened = true; }
  on(_event: 'payment.failed', listener: (response: { error?: { description?: string } }) => void) { this.failed = listener; }
  setUp() { this.options.handler({ razorpay_subscription_id: 'sub_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'abc123' }); }
  close() { this.options.modal.ondismiss(); }
}

const props = (member: Member) => ({ member, onMemberChanged: vi.fn(), onToast: vi.fn() });
const section = () => screen.findByRole('heading', { name: 'Automatic renewal' });

beforeEach(() => {
  window.Razorpay = FakeRazorpay as unknown as RazorpayConstructor;
  vi.spyOn(apiService, 'getPaymentOptions').mockResolvedValue({ online: true, mode: 'test' });
});

afterEach(() => {
  FakeRazorpay.last = undefined as never;
  delete window.Razorpay;
  document.head.querySelectorAll(`script[src="${CHECKOUT_SCRIPT}"]`).forEach((script) => script.remove());
});

describe('turning on automatic renewal', () => {
  it('sets up the subscription in Checkout, confirms it, and hands back the member', async () => {
    const start = vi.spyOn(apiService, 'startAutopay').mockResolvedValue(SETUP);
    const turnedOn = active({ autoRenew: true, autopay: autopay('authenticated') });
    const confirm = vi.spyOn(apiService, 'confirmAutopay').mockResolvedValue(turnedOn);
    const given = props(active());
    render(<PayOnline {...given} />);
    await section();
    expect(screen.getByText(/^Renew each month for ₹1,999 with UPI AutoPay or a card/)).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'Turn on automatic renewal' }));
    expect(start).toHaveBeenCalled();
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    expect(FakeRazorpay.last.options).toMatchObject({ key: SETUP.keyId, subscription_id: 'sub_1', name: 'Iron Works', description: SETUP.description, prefill: SETUP.prefill });
    expect(FakeRazorpay.last.options.order_id).toBeUndefined();
    expect(FakeRazorpay.last.options.amount).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Waiting for Razorpay…' })).toBeDisabled();
    await act(async () => FakeRazorpay.last.setUp());
    expect(confirm).toHaveBeenCalledWith({ razorpayPaymentId: 'pay_1', razorpaySubscriptionId: 'sub_1', razorpaySignature: 'abc123' });
    await waitFor(() => expect(given.onMemberChanged).toHaveBeenCalledWith(turnedOn));
    expect(given.onToast).toHaveBeenCalledWith('Automatic renewal is on', 'Razorpay will renew your membership each month for ₹1,999.', 'success');
  });

  it('says why the setup did not go through or could not start, and changes nothing when Checkout is closed', async () => {
    vi.spyOn(apiService, 'startAutopay').mockResolvedValueOnce(SETUP).mockResolvedValueOnce(SETUP)
      .mockRejectedValueOnce(new Error('Pay for your first month before turning on automatic renewal')).mockRejectedValueOnce('boom');
    const given = props(active());
    render(<PayOnline {...given} />);
    await section();
    const u = userEvent.setup();
    const turnOn = async () => u.click(await screen.findByRole('button', { name: 'Turn on automatic renewal' }));
    await turnOn();
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    await act(async () => FakeRazorpay.last.close());
    await screen.findByRole('button', { name: 'Turn on automatic renewal' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await turnOn();
    await waitFor(() => expect(FakeRazorpay.last.failed).not.toBeNull());
    act(() => FakeRazorpay.last.failed!({ error: { description: 'Your bank declined the mandate.' } }));
    await act(async () => FakeRazorpay.last.close());
    expect(await screen.findByRole('alert')).toHaveTextContent('Automatic renewal was not set up. Your bank declined the mandate.');
    await turnOn();
    expect(await screen.findByRole('alert')).toHaveTextContent('Pay for your first month before turning on automatic renewal');
    await turnOn();
    expect(await screen.findByRole('alert')).toHaveTextContent('Automatic renewal could not be set up.');
    expect(given.onMemberChanged).not.toHaveBeenCalled();
  });

  it('offers to set it up again after Razorpay stopped, and is not offered once the member has asked to cancel', async () => {
    const halted = render(<PayOnline {...props(active({ autopay: autopay('halted') }))} />);
    await section();
    expect(screen.getByText('Automatic renewal stopped because Razorpay could not take the payment.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on automatic renewal' })).toBeInTheDocument();
    halted.unmount();
    render(<PayOnline {...props(active({ cancellation: { status: 'requested', effectiveDate: '2027-01-26' } }))} />);
    await screen.findByRole('heading', { name: 'Renew online' });
    expect(screen.queryByRole('heading', { name: 'Automatic renewal' })).not.toBeInTheDocument();
  });

  it('is not offered before the first month is paid', async () => {
    render(<PayOnline {...props(makeMember({}, { status: 'pending', paymentStatus: 'pending', pricePerMonth: 1999 }))} />);
    await screen.findByRole('heading', { name: 'Pay for your first month' });
    expect(screen.queryByRole('heading', { name: 'Automatic renewal' })).not.toBeInTheDocument();
  });
});

describe('automatic renewal that is on', () => {
  it('shows the monthly amount, the first charge, and a retry, and turns off after the member confirms', async () => {
    const stop = vi.spyOn(apiService, 'stopAutopay').mockRejectedValueOnce(new Error('Razorpay could not be reached')).mockRejectedValueOnce('boom')
      .mockResolvedValue(active({ autopay: autopay('cancelled') }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const given = props(active({ autoRenew: true, autopay: autopay('authenticated') }));
    render(<PayOnline {...given} />);
    await section();
    expect(screen.getByText('On: ₹1,999 each month through Razorpay.')).toBeInTheDocument();
    expect(screen.getByText('The first charge is on 2027-01-24.')).toBeInTheDocument();
    const u = userEvent.setup();
    const turnOff = () => u.click(screen.getByRole('button', { name: 'Turn off automatic renewal' }));
    await turnOff();
    expect(confirm).toHaveBeenCalledWith('Turn off automatic renewal? Razorpay stops charging you, and your membership runs to 2027-01-26.');
    expect(stop).not.toHaveBeenCalled();
    await turnOff();
    expect(await screen.findByRole('alert')).toHaveTextContent('Razorpay could not be reached');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn off automatic renewal' })).toBeEnabled());
    await turnOff();
    expect(await screen.findByRole('alert')).toHaveTextContent('Automatic renewal could not be turned off.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn off automatic renewal' })).toBeEnabled());
    await turnOff();
    await waitFor(() => expect(given.onMemberChanged).toHaveBeenCalled());
    expect(stop).toHaveBeenLastCalledWith();
    expect(given.onToast).toHaveBeenCalledWith('Automatic renewal is off', 'Your membership runs to 2027-01-26.', 'info');
  });

  it('says when Razorpay is retrying a charge, and leaves out the first charge once charging has started', async () => {
    const retrying = render(<PayOnline {...props(active({ autoRenew: true, autopay: autopay('pending') }))} />);
    await section();
    expect(screen.getByText('Razorpay could not take this month\'s payment and is trying again.')).toBeInTheDocument();
    retrying.unmount();
    render(<PayOnline {...props(active({ autoRenew: true, autopay: autopay('authenticated', null) }))} />);
    await section();
    expect(screen.queryByText(/The first charge is on/)).not.toBeInTheDocument();
  });
});

describe('Checkout for a subscription', () => {
  it('loads the script and settles as closed when the member closes it', async () => {
    delete window.Razorpay;
    const setting = setUpWithCheckout(SETUP);
    window.Razorpay = FakeRazorpay as unknown as RazorpayConstructor;
    document.head.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SCRIPT}"]`)!.onload!(new Event('load'));
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    FakeRazorpay.last.close();
    await expect(setting).resolves.toEqual({ kind: 'closed' });
  });
});

describe('staff turning it off', () => {
  const dashboard = (members: Member[], onStopAutopay?: (member: Member) => void) => render(
    <AdminDashboard
      members={members} canManageMembers canDeleteMembers={false} canRenewMemberships canActivateMembers canManageTeam={false}
      onStartEnrollment={vi.fn()} onUpdateMember={vi.fn()} onDeleteMember={vi.fn()} onQuickRenew={vi.fn()} onActivateMember={vi.fn()}
      onStopAutopay={onStopAutopay} onReviewIdentity={vi.fn()} onToast={vi.fn()}
    />
  );

  it('asks first, and offers it only for a member whose renewal is on', async () => {
    const onStop = vi.fn();
    const renewing = makeMember({ id: 'M-ON', name: 'Asha Renewing' }, { autoRenew: true, endDate: '2027-01-26' });
    const manual = makeMember({ id: 'M-OFF', name: 'Ravi Manual' }, { autoRenew: false });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const view = dashboard([renewing, manual], onStop);
    const buttons = screen.getAllByRole('button', { name: 'Turn off' });
    expect(buttons).toHaveLength(1);
    await userEvent.click(buttons[0]);
    expect(confirm).toHaveBeenCalledWith('Turn off automatic renewal for Asha Renewing? Razorpay stops charging them, and their membership runs to 2027-01-26.');
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(buttons[0]);
    expect(onStop).toHaveBeenCalledWith(renewing);
    view.unmount();
    dashboard([renewing]);
    expect(screen.queryByRole('button', { name: 'Turn off' })).not.toBeInTheDocument();
  });
});

describe('the automatic renewal requests', () => {
  it('sends each to its address, naming the member only when staff turn it off', async () => {
    const mock = mockFetch({
      'POST /payments/autopay': ok(SETUP, 201), 'POST /payments/autopay/confirm': ok(active()), 'DELETE /payments/autopay': ok(active())
    });
    await apiService.startAutopay();
    await apiService.confirmAutopay({ razorpayPaymentId: 'pay_1', razorpaySubscriptionId: 'sub_1', razorpaySignature: 'abc' });
    await apiService.stopAutopay();
    await apiService.stopAutopay('MEM 1');
    expect(requests(mock)).toEqual(['POST /payments/autopay', 'POST /payments/autopay/confirm', 'DELETE /payments/autopay', 'DELETE /payments/autopay']);
    expect(JSON.parse(mock.mock.calls[1][1]!.body as string)).toEqual({ razorpayPaymentId: 'pay_1', razorpaySubscriptionId: 'sub_1', razorpaySignature: 'abc' });
    expect(String(mock.mock.calls[2][0])).not.toContain('memberId');
    expect(String(mock.mock.calls[3][0])).toContain('/payments/autopay?memberId=MEM%201');
  });
});
