// The Plans & pricing panel: the studio's tiers, rupee prices with GST included, GSTIN, and waiver.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlansPanel } from '../src/components/admin/PlansPanel';
import { apiService } from '../src/services/apiService';
import type { MembershipPricing, StudioWaiver } from '../src/types';
import { deferred, makePricing, mockFetch, ok, requests } from './helpers';

const SAMPLE: StudioWaiver = { version: 'demo-v1', text: 'The sample waiver text, long enough to be a waiver for this test.', legalReviewRequired: true, updatedAt: null };
const OWN: StudioWaiver = { version: 'studio-v1', text: 'Our own waiver text, long enough to be a waiver for this test here.', legalReviewRequired: false, updatedAt: '2026-12-26T10:00:00.000Z' };

function load(pricing: MembershipPricing = makePricing(), waiver: StudioWaiver = SAMPLE) {
  vi.spyOn(apiService, 'getMembershipPricing').mockResolvedValue(pricing);
  vi.spyOn(apiService, 'getStudioWaiver').mockResolvedValue(waiver);
}

// The online payments section loads on its own; payments-ui.test.tsx covers it.
beforeEach(() => {
  vi.spyOn(apiService, 'getPaymentSettings').mockResolvedValue({
    provider: 'razorpay', connected: false, available: false, keyId: null, mode: null, connectedAt: null, webhookPath: '/api/public/t/studio/payments/razorpay/webhook'
  });
});

describe('PlansPanel', () => {
  it('shows each tier with its rupee price, and saves the edits in the API\'s shape', async () => {
    load();
    const save = vi.spyOn(apiService, 'saveMembershipPricing')
      .mockImplementation(async ({ plans, gstin }) => ({ plans, gstin, gstRate: 18 }));
    const onBack = vi.fn();
    render(<PlansPanel onBack={onBack} />);
    expect(screen.getByText('Loading plans…')).toBeInTheDocument();
    expect(await screen.findByLabelText('Silver monthly price (₹, GST included)')).toHaveValue(1499);
    expect(screen.getByText('Shown as ₹1,499 a month.')).toBeInTheDocument();
    expect(screen.getByText('Without a GSTIN, the join page shows no GST.')).toBeInTheDocument();

    const u = userEvent.setup();
    await u.click(screen.getByLabelText('Offer Basic to new members'));
    await u.clear(screen.getByLabelText('Silver name'));
    await u.type(screen.getByLabelText('Silver name'), 'Silver Plus');
    await u.clear(screen.getByLabelText('Silver monthly price (₹, GST included)'));
    await u.type(screen.getByLabelText('Silver monthly price (₹, GST included)'), '1180');
    await u.clear(screen.getByLabelText('Silver description'));
    await u.type(screen.getByLabelText('Silver description'), 'Weekends');
    await u.clear(screen.getByLabelText('Silver perks, one a line'));
    await u.type(screen.getByLabelText('Silver perks, one a line'), ' Yoga {Enter}{Enter}Steam');
    await u.type(screen.getByLabelText(/^GSTIN/), ' 29abcde1234f1z5 ');
    expect(screen.getByText('Prices include 18% GST. The join page and each member\'s contract show the GST part and your GSTIN.')).toBeInTheDocument();
    expect(screen.getByText('Shown as ₹1,180 a month, including ₹180 GST.')).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: 'Save plans' }));
    const [sent] = save.mock.calls[0];
    expect(sent.gstin).toBe('29abcde1234f1z5');
    expect(sent.plans[0]).toMatchObject({ id: 'Basic', offered: false });
    expect(sent.plans[1]).toEqual({ id: 'Silver', name: 'Silver Plus', monthlyPrice: 1180, description: 'Weekends', perks: ['Yoga', 'Steam'], offered: true });
    expect(await screen.findByText('The plans were saved. New members see them on the join page.')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Gold name'), '!');
    expect(screen.queryByText(/The plans were saved/)).not.toBeInTheDocument();
    await u.clear(screen.getByLabelText(/^GSTIN/));
    await u.click(screen.getByRole('button', { name: 'Save plans' }));
    expect(save.mock.calls[1][0].gstin).toBeNull();
    await u.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(onBack).toHaveBeenCalled();
  });

  it('fills the GSTIN the studio already has', async () => {
    load(makePricing(() => ({}), '29ABCDE1234F1Z5'));
    render(<PlansPanel onBack={vi.fn()} />);
    expect(await screen.findByLabelText(/^GSTIN/)).toHaveValue('29ABCDE1234F1Z5');
    expect(screen.getByText('Shown as ₹999 a month, including ₹152.39 GST.')).toBeInTheDocument();
  });

  it('reports a refused save in the API\'s words, or a plain one', async () => {
    load();
    vi.spyOn(apiService, 'saveMembershipPricing').mockRejectedValueOnce(new Error('Offer at least one plan')).mockRejectedValueOnce('boom');
    render(<PlansPanel onBack={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save plans' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Offer at least one plan');
    await userEvent.click(screen.getByRole('button', { name: 'Save plans' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The plans could not be saved.'));
  });

  it('says when the plans cannot be loaded, and tries again', async () => {
    vi.spyOn(apiService, 'getMembershipPricing')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValue(makePricing());
    vi.spyOn(apiService, 'getStudioWaiver').mockResolvedValue(SAMPLE);
    render(<PlansPanel onBack={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The plans could not be loaded. Offline');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The plans could not be loaded. Please try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Gold name')).toHaveValue('Gold');
  });

  it('ignores answers that arrive after it closes', async () => {
    const late = deferred<MembershipPricing>();
    const failed = deferred<MembershipPricing>();
    vi.spyOn(apiService, 'getMembershipPricing').mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    vi.spyOn(apiService, 'getStudioWaiver').mockResolvedValue(SAMPLE);
    render(<PlansPanel onBack={vi.fn()} />).unmount();
    render(<PlansPanel onBack={vi.fn()} />).unmount();
    await act(async () => { late.resolve(makePricing()); failed.reject(new Error('late')); });
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });
});

describe('the waiver form', () => {
  it('says the sample text is a sample, and gives saved text its new version', async () => {
    load();
    const save = vi.spyOn(apiService, 'saveStudioWaiver').mockResolvedValueOnce(OWN).mockResolvedValueOnce(OWN);
    render(<PlansPanel onBack={vi.fn()} />);
    const text = await screen.findByLabelText('Waiver text');
    expect(screen.getByText(/Version demo-v1 is the sample text\./)).toBeInTheDocument();
    await userEvent.clear(text);
    await userEvent.type(text, OWN.text);
    await userEvent.click(screen.getByRole('button', { name: 'Save waiver' }));
    expect(save).toHaveBeenCalledWith(OWN.text);
    expect(await screen.findByText('The waiver was saved as studio-v1. New members accept this version.')).toBeInTheDocument();
    expect(screen.getByText(/Version studio-v1\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save waiver' }));
    expect(await screen.findByText('The waiver has not changed.')).toBeInTheDocument();
  });

  it('reports a refused waiver in the API\'s words, or a plain one', async () => {
    load(makePricing(), OWN);
    vi.spyOn(apiService, 'saveStudioWaiver').mockRejectedValueOnce(new Error('Write the waiver in 50 to 10,000 characters')).mockRejectedValueOnce('boom');
    render(<PlansPanel onBack={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Save waiver' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Write the waiver in 50 to 10,000 characters');
    await userEvent.click(screen.getByRole('button', { name: 'Save waiver' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The waiver could not be saved.'));
  });
});

describe('the pricing API calls', () => {
  it('reach their addresses', async () => {
    const echo = ({ body }: { body: unknown }) => ok(body ?? 'read');
    const fetch = mockFetch({ 'GET /membership-plans': echo, 'PUT /membership-plans': echo, 'GET /waiver': echo, 'PUT /waiver': echo });
    expect(await apiService.getMembershipPricing()).toBe('read');
    expect(await apiService.saveMembershipPricing({ plans: [], gstin: null })).toEqual({ plans: [], gstin: null });
    expect(await apiService.getStudioWaiver()).toBe('read');
    expect(await apiService.saveStudioWaiver('Text')).toEqual({ text: 'Text' });
    expect(requests(fetch)).toHaveLength(4);
  });
});
