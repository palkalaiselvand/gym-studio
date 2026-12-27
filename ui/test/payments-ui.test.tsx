// Online payments through the studio's own Razorpay account (Phase 7): the admin's connection form, the member's
// Pay online card, and loading and driving Razorpay Checkout. Razorpay itself is replaced by a fake.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentSettings } from '../src/components/admin/PaymentSettings';
import { PayOnline } from '../src/components/member/PayOnline';
import { apiService } from '../src/services/apiService';
import type { PaymentCheckout, PaymentGatewayStatus } from '../src/types';
import { CHECKOUT_SCRIPT, loadCheckout, payWithCheckout, type RazorpayConstructor } from '../src/utils/razorpayCheckout';
import { deferred, makeMember, mockFetch, ok, requests } from './helpers';

const STATUS: PaymentGatewayStatus = {
  provider: 'razorpay', connected: false, available: true, keyId: null, mode: null, connectedAt: null,
  webhookPath: '/api/public/t/studio/payments/razorpay/webhook'
};
const CONNECTED: PaymentGatewayStatus = { ...STATUS, connected: true, keyId: 'rzp_test_AbCdEf123456', mode: 'test', connectedAt: '2026-12-26T10:00:00.000Z' };
const CHECKOUT: PaymentCheckout = {
  paymentId: 'PAY-1', provider: 'razorpay', keyId: 'rzp_test_AbCdEf123456', orderId: 'order_1', amount: 199_900, currency: 'INR',
  studioName: 'Iron Works', description: 'Gold membership, first month', prefill: { name: 'Test Member', email: 't@example.test', contact: '+91 98' }
};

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
  pay() { this.options.handler({ razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'abc123' }); }
  close() { this.options.modal.ondismiss(); }
}

afterEach(() => {
  FakeRazorpay.last = undefined as never;
  delete window.Razorpay;
  document.head.querySelectorAll(`script[src="${CHECKOUT_SCRIPT}"]`).forEach((script) => script.remove());
});

describe('connecting Razorpay', () => {
  const field = (name: string) => screen.getByLabelText(name);

  it('connects with the keys typed once, and shows the webhook address to enter at Razorpay', async () => {
    vi.spyOn(apiService, 'getPaymentSettings').mockResolvedValue(STATUS);
    const connect = vi.spyOn(apiService, 'connectPayments').mockRejectedValueOnce(new Error('Razorpay did not accept that key id and key secret')).mockResolvedValue(CONNECTED);
    render(<PaymentSettings />);
    expect(screen.getByText('Loading payment settings…')).toBeInTheDocument();
    const apiOrigin = new URL(apiService.baseUrl, window.location.href).origin;
    expect(await screen.findByText(`${apiOrigin}/api/public/t/studio/payments/razorpay/webhook`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn off online payments' })).not.toBeInTheDocument();
    const u = userEvent.setup();
    await u.type(field('Key id'), 'rzp_test_AbCdEf123456');
    await u.type(field('Key secret'), 'key-secret-from-razorpay');
    await u.type(field('Webhook secret'), 'webhook-secret-from-studio');
    expect(field('Key secret')).toHaveAttribute('type', 'password');
    await u.click(screen.getByRole('button', { name: 'Connect Razorpay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Razorpay did not accept that key id and key secret');
    expect(field('Key id')).toHaveValue('rzp_test_AbCdEf123456');
    await u.click(screen.getByRole('button', { name: 'Connect Razorpay' }));
    expect(await screen.findByText('Razorpay accepted the keys. Members can now pay online.')).toBeInTheDocument();
    expect(connect).toHaveBeenLastCalledWith({ keyId: 'rzp_test_AbCdEf123456', keySecret: 'key-secret-from-razorpay', webhookSecret: 'webhook-secret-from-studio' });
    expect(field('Key secret')).toHaveValue('');
    expect(screen.getByText(/^Connected with key/)).toHaveTextContent('(test: no real money) since');
    expect(screen.getByRole('button', { name: 'Replace keys' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('turns online payments off, and says so when that fails', async () => {
    vi.spyOn(apiService, 'getPaymentSettings').mockResolvedValue({ ...CONNECTED, mode: 'live' });
    vi.spyOn(apiService, 'disconnectPayments').mockRejectedValueOnce('boom').mockResolvedValue(STATUS);
    render(<PaymentSettings />);
    expect(await screen.findByText(/^Connected with key/)).toHaveTextContent('(live: real payments)');
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'Turn off online payments' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The Razorpay account could not be disconnected.');
    await u.click(screen.getByRole('button', { name: 'Turn off online payments' }));
    expect(await screen.findByText('Online payments are off. Payments already made stay recorded.')).toBeInTheDocument();
    expect(screen.queryByText(/^Connected with key/)).not.toBeInTheDocument();
  });

  it('says when this server has no payments, and when the settings cannot be loaded', async () => {
    vi.spyOn(apiService, 'getPaymentSettings').mockResolvedValueOnce({ ...STATUS, available: false }).mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom');
    const { unmount } = render(<PaymentSettings />);
    expect(await screen.findByText(/Online payments are not set up on this server yet/)).toBeInTheDocument();
    unmount();
    const second = render(<PaymentSettings />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The payment settings could not be loaded. Offline');
    second.unmount();
    render(<PaymentSettings />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The payment settings could not be loaded. Please try again.');
  });

  it('reports a failed connection plainly, and ignores settings that arrive after closing', async () => {
    const late = deferred<PaymentGatewayStatus>();
    vi.spyOn(apiService, 'getPaymentSettings').mockReturnValueOnce(late.promise).mockResolvedValue(STATUS);
    const first = render(<PaymentSettings />);
    first.unmount();
    await act(async () => late.resolve(CONNECTED));
    vi.spyOn(apiService, 'connectPayments').mockRejectedValue('boom');
    render(<PaymentSettings />);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText('Key id'), 'rzp_test_AbCdEf123456');
    await u.type(field('Key secret'), 'key-secret');
    await u.type(field('Webhook secret'), 'hook-secret');
    await u.click(screen.getByRole('button', { name: 'Connect Razorpay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The Razorpay account could not be connected.');
  });

  it('ignores a failed load that arrives after closing', async () => {
    const late = deferred<PaymentGatewayStatus>();
    vi.spyOn(apiService, 'getPaymentSettings').mockReturnValueOnce(late.promise);
    const { unmount } = render(<PaymentSettings />);
    unmount();
    await act(async () => late.reject(new Error('late')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('paying online', () => {
  const pending = makeMember({}, { status: 'pending', paymentStatus: 'pending', pricePerMonth: 1999, endDate: '2027-01-26' });
  const active = makeMember({}, { status: 'active', paymentStatus: 'paid', pricePerMonth: 1999, endDate: '2027-01-26' });
  const props = (member = pending) => ({ member, onMemberChanged: vi.fn(), onToast: vi.fn() });

  beforeEach(() => {
    window.Razorpay = FakeRazorpay as unknown as RazorpayConstructor;
  });

  it('pays the first month through Checkout, confirms it, and hands back the activated member', async () => {
    vi.spyOn(apiService, 'getPaymentOptions').mockResolvedValue({ online: true, mode: 'test' });
    const start = vi.spyOn(apiService, 'startPaymentCheckout').mockResolvedValue(CHECKOUT);
    const activated = { ...pending, membership: { ...pending.membership, status: 'active' as const, endDate: '2027-02-26' } };
    const confirm = vi.spyOn(apiService, 'confirmPayment').mockResolvedValue({ payment: {} as never, member: activated });
    const given = props();
    render(<PayOnline {...given} />);
    expect(await screen.findByRole('heading', { name: 'Pay for your first month' })).toBeInTheDocument();
    expect(screen.getByText('The studio is testing online payments: no real money is taken.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Renew for')).not.toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: 'Pay ₹1,999' }));
    expect(start).toHaveBeenCalledWith({ purpose: 'activation' });
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    expect(FakeRazorpay.last.options).toMatchObject({
      key: 'rzp_test_AbCdEf123456', amount: 199_900, currency: 'INR', order_id: 'order_1', name: 'Iron Works', description: 'Gold membership, first month',
      prefill: CHECKOUT.prefill
    });
    expect(screen.getByRole('button', { name: 'Waiting for Razorpay…' })).toBeDisabled();
    await act(async () => FakeRazorpay.last.pay());
    expect(confirm).toHaveBeenCalledWith({ razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', razorpaySignature: 'abc123' });
    await waitFor(() => expect(given.onMemberChanged).toHaveBeenCalledWith(activated));
    expect(given.onToast).toHaveBeenCalledWith('Payment received', 'Your membership runs until 2027-02-26.', 'success');
  });

  it('renews for the months chosen, at the plan price for each', async () => {
    vi.spyOn(apiService, 'getPaymentOptions').mockResolvedValue({ online: true, mode: 'live' });
    const start = vi.spyOn(apiService, 'startPaymentCheckout').mockResolvedValue(CHECKOUT);
    render(<PayOnline {...props(active)} />);
    expect(await screen.findByRole('heading', { name: 'Renew online' })).toBeInTheDocument();
    expect(screen.queryByText(/no real money is taken/)).not.toBeInTheDocument();
    const choice = screen.getByLabelText('Renew for');
    expect(within(choice).getAllByRole('option').map((option) => option.textContent)).toEqual([
      '1 month (₹1,999)', '3 months (₹5,997)', '6 months (₹11,994)', '12 months (₹23,988)'
    ]);
    const u = userEvent.setup();
    await u.selectOptions(choice, '3');
    await u.click(screen.getByRole('button', { name: 'Pay ₹5,997' }));
    expect(start).toHaveBeenCalledWith({ purpose: 'renewal', months: 3 });
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    await act(async () => FakeRazorpay.last.close());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pay ₹5,997' })).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says why a payment did not go through, or could not start', async () => {
    vi.spyOn(apiService, 'getPaymentOptions').mockResolvedValue({ online: true, mode: 'test' });
    vi.spyOn(apiService, 'startPaymentCheckout').mockResolvedValueOnce(CHECKOUT).mockResolvedValueOnce(CHECKOUT)
      .mockRejectedValueOnce(new Error('Razorpay could not be reached. Try again in a moment')).mockRejectedValueOnce('boom');
    render(<PayOnline {...props()} />);
    const u = userEvent.setup();
    const pay = async () => u.click(await screen.findByRole('button', { name: 'Pay ₹1,999' }));
    await pay();
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    act(() => FakeRazorpay.last.failed!({ error: { description: 'Your bank declined the payment.' } }));
    await act(async () => FakeRazorpay.last.close());
    expect(await screen.findByRole('alert')).toHaveTextContent('The payment did not go through. Your bank declined the payment.');
    await pay();
    await waitFor(() => expect(FakeRazorpay.last.failed).not.toBeNull());
    act(() => FakeRazorpay.last.failed!({}));
    await act(async () => FakeRazorpay.last.close());
    expect(await screen.findByRole('alert')).toHaveTextContent('The payment did not go through. The payment did not go through.');
    await pay();
    expect(await screen.findByRole('alert')).toHaveTextContent('Razorpay could not be reached. Try again in a moment');
    await pay();
    expect(await screen.findByRole('alert')).toHaveTextContent('The payment could not be completed.');
  });

  it('shows nothing when the studio takes no online payments, the options cannot load, or the membership is suspended', async () => {
    const options = vi.spyOn(apiService, 'getPaymentOptions').mockResolvedValueOnce({ online: false, mode: null }).mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue({ online: true, mode: 'test' });
    const first = render(<PayOnline {...props()} />);
    await waitFor(() => expect(options).toHaveBeenCalledTimes(1));
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    const second = render(<PayOnline {...props()} />);
    await waitFor(() => expect(options).toHaveBeenCalledTimes(2));
    expect(second.container).toBeEmptyDOMElement();
    second.unmount();
    const suspended = render(<PayOnline {...props(makeMember({}, { status: 'suspended' }))} />);
    await waitFor(() => expect(options).toHaveBeenCalledTimes(3));
    expect(suspended.container).toBeEmptyDOMElement();
  });

  it('ignores options that arrive after closing', async () => {
    const late = deferred<{ online: boolean; mode: 'test' }>();
    vi.spyOn(apiService, 'getPaymentOptions').mockReturnValueOnce(late.promise);
    const { unmount, container } = render(<PayOnline {...props()} />);
    unmount();
    await act(async () => late.resolve({ online: true, mode: 'test' }));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Razorpay Checkout\'s script', () => {
  const script = () => document.head.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SCRIPT}"]`)!;

  it('loads once from Razorpay, and uses what is already there', async () => {
    const loading = loadCheckout();
    const again = loadCheckout();
    expect(document.head.querySelectorAll(`script[src="${CHECKOUT_SCRIPT}"]`)).toHaveLength(1);
    expect(script().async).toBe(true);
    window.Razorpay = FakeRazorpay as unknown as RazorpayConstructor;
    script().onload!(new Event('load'));
    await expect(loading).resolves.toBe(FakeRazorpay);
    await expect(again).resolves.toBe(FakeRazorpay);
    await expect(loadCheckout()).resolves.toBe(FakeRazorpay);
  });

  it('reports a script that fails or loads nothing, and can try again', async () => {
    const failing = loadCheckout();
    script().onerror!(new Event('error'));
    await expect(failing).rejects.toThrow('Razorpay Checkout could not be loaded. Check your connection and try again.');
    expect(document.head.querySelector(`script[src="${CHECKOUT_SCRIPT}"]`)).toBeNull();
    const empty = loadCheckout();
    script().onload!(new Event('load'));
    await expect(empty).rejects.toThrow('Razorpay Checkout did not load.');
  });

  it('opens Checkout once the script is there', async () => {
    const paying = payWithCheckout(CHECKOUT);
    window.Razorpay = FakeRazorpay as unknown as RazorpayConstructor;
    script().onload!(new Event('load'));
    await waitFor(() => expect(FakeRazorpay.last?.opened).toBe(true));
    FakeRazorpay.last.close();
    await expect(paying).resolves.toEqual({ kind: 'closed' });
  });
});

describe('the payment requests', () => {
  it('sends each to its address', async () => {
    const mock = mockFetch({
      'GET /payments/settings': ok(STATUS), 'PUT /payments/settings': ok(CONNECTED), 'DELETE /payments/settings': ok(STATUS),
      'GET /payments/options': ok({ online: true, mode: 'test' }), 'POST /payments/checkout': ok(CHECKOUT, 201), 'POST /payments/confirm': ok({ payment: {}, member: {} })
    });
    await apiService.getPaymentSettings();
    await apiService.connectPayments({ keyId: 'rzp_test_A', keySecret: 's', webhookSecret: 'w' });
    await apiService.disconnectPayments();
    await apiService.getPaymentOptions();
    await apiService.startPaymentCheckout({ purpose: 'renewal', months: 3 });
    await apiService.confirmPayment({ razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', razorpaySignature: 'abc' });
    expect(requests(mock)).toEqual([
      'GET /payments/settings', 'PUT /payments/settings', 'DELETE /payments/settings', 'GET /payments/options', 'POST /payments/checkout', 'POST /payments/confirm'
    ]);
    expect(JSON.parse(mock.mock.calls[4][1]!.body as string)).toEqual({ purpose: 'renewal', months: 3 });
  });
});
