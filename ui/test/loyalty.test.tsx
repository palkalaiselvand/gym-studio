// Loyalty and perks (#74): the member's points tab and the staff loyalty panel.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LoyaltyAdminPanel } from '../src/components/admin/LoyaltyAdminPanel';
import { LoyaltyPanel } from '../src/components/member/LoyaltyPanel';
import { apiService } from '../src/services/apiService';
import type { MemberLoyalty, Perk, PerkCoupon } from '../src/types';
import { makeMember, mockFetch, ok, requests } from './helpers';

const perk = (id: string, overrides: Partial<Perk> = {}): Perk => ({
  id, merchantName: `Merchant ${id}`, category: 'Coffee', offer: `Offer ${id}`, benefit: 'With any drink', pointsCost: 50, validDays: 30,
  limitPerMember: 1, active: true, createdAt: 'c', ...overrides
});
const coupon = (id: string, overrides: Partial<PerkCoupon> = {}): PerkCoupon => ({
  id, memberId: 'M1', perkId: 'P1', merchantName: 'Merchant P1', offer: 'Offer P1', pointsCost: 50, code: `CODE${id}`,
  issuedAt: '2026-12-20T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z', usedAt: null, ...overrides
});
const loyalty = (overrides: Partial<MemberLoyalty> = {}): MemberLoyalty => ({
  memberId: 'M1', points: 120, streakWeeks: 3, streakAtRisk: false, referralCode: 'REF-ABCDEF', referralsConverted: 2, referralsPending: 1,
  entries: [
    { id: 'E1', memberId: 'M1', activity: 'check-in', points: 10, at: '2026-12-20T10:00:00.000Z', note: 'Studio check-in' },
    { id: 'E2', memberId: 'M1', activity: 'redemption', points: -50, at: '2026-12-19T10:00:00.000Z', note: 'Coffee' }
  ],
  coupons: [coupon('1'), coupon('2', { usedAt: '2026-12-21T00:00:00.000Z' }), coupon('3', { expiresAt: '2020-01-01T00:00:00.000Z' })],
  ...overrides
});

describe('the member\'s points tab', () => {
  const onToast = vi.fn();
  beforeEach(() => onToast.mockReset());

  it('shows points, streak, referral code, coupons still to use, and history', async () => {
    vi.spyOn(apiService, 'getMyLoyalty').mockResolvedValue(loyalty());
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([perk('P1'), perk('P2', { pointsCost: 500 })]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<LoyaltyPanel onToast={onToast} />);
    expect(screen.getByText('Loading your points…')).toBeInTheDocument();
    expect(await screen.findByText('120 points')).toBeInTheDocument();
    expect(screen.getByText(/3-week check-in streak\./)).toBeInTheDocument();
    expect(screen.getByText(/2 joined, 1 waiting/)).toBeInTheDocument();
    expect(screen.getByText('CODE1')).toBeInTheDocument();
    expect(screen.queryByText('CODE2')).not.toBeInTheDocument();
    expect(screen.queryByText('CODE3')).not.toBeInTheDocument();
    expect(screen.getByText(/\+10, Studio check-in/)).toBeInTheDocument();
    expect(screen.getByText(/-50, Coffee/)).toBeInTheDocument();
    const perks = within(screen.getByRole('region', { name: 'Perks' }));
    expect(perks.getAllByRole('button', { name: /get coupon/i })[1]).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Copy your referral code' }));
    expect(writeText).toHaveBeenCalledWith('REF-ABCDEF');
    expect(onToast).toHaveBeenCalledWith('Referral code copied', expect.any(String), 'success');
  });

  it('says how to keep or start a streak, and shows empty lists', async () => {
    vi.spyOn(apiService, 'getMyLoyalty').mockResolvedValueOnce(loyalty({ streakAtRisk: true })).mockResolvedValue(loyalty({ streakWeeks: 0, entries: [], coupons: [] }));
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const first = render(<LoyaltyPanel onToast={onToast} />);
    expect(await screen.findByText(/Check in this week to keep it\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy your referral code' }));
    first.unmount();
    render(<LoyaltyPanel onToast={onToast} />);
    expect(await screen.findByText(/Check in this week to start a streak\./)).toBeInTheDocument();
    expect(screen.getByText('No perks are on offer right now.')).toBeInTheDocument();
    expect(screen.getByText('You have no coupons to use.')).toBeInTheDocument();
    expect(screen.getByText('No points yet.')).toBeInTheDocument();
  });

  it('buys a coupon and reloads, and reports a refusal', async () => {
    const mine = vi.spyOn(apiService, 'getMyLoyalty').mockResolvedValue(loyalty());
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([perk('P1')]);
    vi.spyOn(apiService, 'redeemPerk').mockResolvedValueOnce(coupon('9')).mockRejectedValueOnce(new Error('Limit reached')).mockRejectedValueOnce('boom');
    render(<LoyaltyPanel onToast={onToast} />);
    await screen.findByText('120 points');
    const get = screen.getByRole('button', { name: /get coupon/i });
    await userEvent.click(get);
    expect(onToast).toHaveBeenCalledWith('Coupon ready', 'Show code CODE9 at Merchant P1.', 'success');
    expect(mine).toHaveBeenCalledTimes(2);
    await userEvent.click(get);
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('No coupon issued', 'Limit reached', 'error'));
    await userEvent.click(get);
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('No coupon issued', 'The coupon could not be issued.', 'error'));
  });

  it('reports a failed load, retries, and ignores a load that ends after closing', async () => {
    const mine = vi.spyOn(apiService, 'getMyLoyalty').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom').mockResolvedValue(loyalty());
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    render(<LoyaltyPanel onToast={onToast} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Your points could not be loaded.'));
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('120 points')).toBeInTheDocument();

    let finish!: () => void;
    mine.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve(loyalty()); }));
    const late = render(<LoyaltyPanel onToast={onToast} />);
    late.unmount();
    await act(async () => finish());
    mine.mockRejectedValueOnce(new Error('late'));
    render(<LoyaltyPanel onToast={onToast} />).unmount();
  });
});

describe('the staff loyalty panel', () => {
  const onToast = vi.fn();
  const members = [makeMember({ id: 'M1', name: 'Avery Stone' }), makeMember({ id: 'M2', name: 'Blake Ray' })];
  beforeEach(() => onToast.mockReset());

  it('checks a coupon once, and reports a refused one', async () => {
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    const check = vi.spyOn(apiService, 'checkCoupon').mockResolvedValueOnce({ coupon: coupon('1'), memberName: 'Avery Stone' })
      .mockRejectedValueOnce(new Error('This coupon was used on 2026-12-21'));
    render(<LoyaltyAdminPanel members={members} canEdit canAdjust onBack={vi.fn()} onToast={onToast} />);
    expect(await screen.findByText('There are no perks yet.')).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Check a coupon' }));
    await userEvent.type(form.getByLabelText('Coupon code'), 'CODE1');
    await userEvent.click(form.getByRole('button', { name: /check and use/i }));
    expect(check).toHaveBeenCalledWith('CODE1');
    expect(await screen.findByRole('status')).toHaveTextContent('Good: Merchant P1, Offer P1, for Avery Stone.');
    expect(form.getByLabelText('Coupon code')).toHaveValue('');
    await userEvent.type(form.getByLabelText('Coupon code'), 'CODE1');
    await userEvent.click(form.getByRole('button', { name: /check and use/i }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'This coupon was used on 2026-12-21', 'error'));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('adds, edits, withdraws, and offers perks again', async () => {
    const list = vi.spyOn(apiService, 'getPerks').mockResolvedValue([perk('P1'), perk('P2', { active: false, limitPerMember: null })]);
    const create = vi.spyOn(apiService, 'createPerk').mockRejectedValueOnce('boom').mockResolvedValue(perk('NEW'));
    const update = vi.spyOn(apiService, 'updatePerk').mockResolvedValue(perk('P1'));
    render(<LoyaltyAdminPanel members={members} canEdit canAdjust onBack={vi.fn()} onToast={onToast} />);
    await screen.findByText('Merchant P1');
    const form = within(screen.getByRole('form', { name: 'New perk' }));
    await userEvent.type(form.getByLabelText('Merchant'), 'Zest Juice');
    await userEvent.selectOptions(form.getByLabelText('Category'), 'Nutrition');
    await userEvent.type(form.getByLabelText('Offer'), '10% off');
    await userEvent.type(form.getByLabelText('Details'), 'Smoothies');
    await userEvent.clear(form.getByLabelText('Points'));
    await userEvent.type(form.getByLabelText('Points'), '75');
    await userEvent.clear(form.getByLabelText('Coupon good for (days)'));
    await userEvent.type(form.getByLabelText('Coupon good for (days)'), '14');
    await userEvent.clear(form.getByLabelText(/per member/i));
    await userEvent.click(form.getByRole('button', { name: /add perk/i }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'The change could not be saved.', 'error'));
    await userEvent.click(form.getByRole('button', { name: /add perk/i }));
    expect(create).toHaveBeenLastCalledWith({
      merchantName: 'Zest Juice', category: 'Nutrition', offer: '10% off', benefit: 'Smoothies', pointsCost: 75, validDays: 14, limitPerMember: null
    });
    await waitFor(() => expect(form.getByLabelText('Merchant')).toHaveValue(''));
    expect(list).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole('button', { name: 'Edit Merchant P1' }));
    const editing = within(screen.getByRole('form', { name: 'Edit perk' }));
    expect(editing.getByLabelText(/per member/i)).toHaveValue(1);
    await userEvent.type(editing.getByLabelText(/per member/i), '0');
    await userEvent.click(editing.getByRole('button', { name: /save perk/i }));
    expect(update).toHaveBeenCalledWith('P1', expect.objectContaining({ merchantName: 'Merchant P1', limitPerMember: 10 }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit Merchant P2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop editing' }));
    expect(screen.getByRole('form', { name: 'New perk' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Withdraw Merchant P1' }));
    expect(update).toHaveBeenLastCalledWith('P1', expect.objectContaining({ active: false }));
    await userEvent.click(screen.getByRole('button', { name: 'Offer Merchant P2' }));
    expect(update).toHaveBeenLastCalledWith('P2', expect.objectContaining({ active: true }));
    update.mockRejectedValueOnce(new Error('Not on your plan'));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw Merchant P1' }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'Not on your plan', 'error'));
  });

  it('looks up a member\'s points, and lets an admin adjust them', async () => {
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    vi.spyOn(apiService, 'getMemberLoyalty').mockResolvedValueOnce(loyalty()).mockRejectedValueOnce(new Error('Member not found')).mockRejectedValueOnce('boom')
      .mockResolvedValue(loyalty({ entries: [] }));
    const adjust = vi.spyOn(apiService, 'adjustPoints').mockResolvedValue(loyalty({ points: 130 }));
    render(<LoyaltyAdminPanel members={members} canEdit canAdjust onBack={vi.fn()} onToast={onToast} />);
    await screen.findByText('There are no perks yet.');
    const choose = screen.getByLabelText('Member');
    await userEvent.selectOptions(choose, 'M1');
    expect(await screen.findByText('120 points')).toBeInTheDocument();
    expect(screen.getByText(/\+10, Studio check-in/)).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Adjust points' }));
    expect(form.getByRole('button', { name: 'Adjust' })).toBeDisabled();
    await userEvent.clear(form.getByLabelText(/points to add/i));
    await userEvent.type(form.getByLabelText(/points to add/i), '10');
    await userEvent.type(form.getByLabelText('Reason'), 'Birthday');
    await userEvent.click(form.getByRole('button', { name: 'Adjust' }));
    expect(adjust).toHaveBeenCalledWith('M1', { points: 10, note: 'Birthday' });
    expect(await screen.findByText('130 points')).toBeInTheDocument();
    await waitFor(() => expect(form.getByLabelText('Reason')).toHaveValue(''));
    adjust.mockRejectedValueOnce(new Error('Too many'));
    await userEvent.type(form.getByLabelText(/points to add/i), '-500');
    await userEvent.type(form.getByLabelText('Reason'), 'Oops');
    await userEvent.click(form.getByRole('button', { name: 'Adjust' }));
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'Too many', 'error'));
    expect(form.getByLabelText('Reason')).toHaveValue('Oops');

    await userEvent.selectOptions(choose, 'M2');
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Points not loaded', 'Member not found', 'error'));
    await userEvent.selectOptions(choose, 'M1');
    await waitFor(() => expect(onToast).toHaveBeenLastCalledWith('Points not loaded', 'The member\'s points could not be loaded.', 'error'));
    await userEvent.selectOptions(choose, '');
    expect(screen.queryByText(/points,/)).not.toBeInTheDocument();
    await userEvent.selectOptions(choose, 'M2');
    expect(await screen.findByText('No points yet.')).toBeInTheDocument();
  });

  it('shows franchise owners the catalog and points without forms, and reports a failed load', async () => {
    vi.spyOn(apiService, 'getPerks').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom').mockResolvedValue([perk('P1')]);
    vi.spyOn(apiService, 'getMemberLoyalty').mockResolvedValue(loyalty());
    const onBack = vi.fn();
    const panel = render(<LoyaltyAdminPanel members={members} canEdit={false} canAdjust={false} onBack={onBack} onToast={onToast} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The perks could not be loaded.'));
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Merchant P1')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Check a coupon' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New perk' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Merchant P1' })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Member'), 'M1');
    expect(await screen.findByText('120 points')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Adjust points' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(onBack).toHaveBeenCalled();
    panel.unmount();

    let finish!: () => void;
    vi.spyOn(apiService, 'getPerks').mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve([]); }));
    render(<LoyaltyAdminPanel members={members} canEdit={false} canAdjust={false} onBack={onBack} onToast={onToast} />).unmount();
    await act(async () => finish());
    vi.spyOn(apiService, 'getPerks').mockRejectedValueOnce(new Error('late'));
    render(<LoyaltyAdminPanel members={members} canEdit={false} canAdjust={false} onBack={onBack} onToast={onToast} />).unmount();
  });
});

describe('the loyalty API calls', () => {
  it('reach their addresses', async () => {
    const echo = ({ body }: { body: unknown }) => ok(body ?? 'read');
    const fetch = mockFetch({
      'GET /loyalty/me': echo, 'GET /loyalty/perks': echo, 'POST /loyalty/perks': echo, 'PUT /loyalty/perks/P%201': echo, 'POST /loyalty/perks/P1/redeem': echo,
      'POST /loyalty/coupons/check': echo, 'GET /loyalty/members/M1': echo, 'POST /loyalty/members/M1/adjust': echo
    });
    const details = { merchantName: 'M' } as never;
    expect(await apiService.getMyLoyalty()).toBe('read');
    expect(await apiService.getPerks()).toBe('read');
    expect(await apiService.createPerk(details)).toEqual({ merchantName: 'M' });
    expect(await apiService.updatePerk('P 1', details)).toEqual({ merchantName: 'M' });
    expect(await apiService.redeemPerk('P1')).toEqual({});
    expect(await apiService.checkCoupon('C')).toEqual({ code: 'C' });
    expect(await apiService.getMemberLoyalty('M1')).toBe('read');
    expect(await apiService.adjustPoints('M1', { points: 5, note: 'n' })).toEqual({ points: 5, note: 'n' });
    expect(requests(fetch)).toHaveLength(8);
  });
});
