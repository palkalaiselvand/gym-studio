// Wallet passes (#84): members add their membership to Apple Wallet or Google Wallet where the server can issue
// passes; staff withdraw a member's passes.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WithdrawWalletPasses } from '../src/components/admin/WithdrawWalletPasses';
import { WalletButtons } from '../src/components/member/WalletButtons';
import { apiService } from '../src/services/apiService';
import type { WalletOptions } from '../src/types';
import { deferred, mockFetch, ok, requests } from './helpers';

describe('adding the membership to a wallet', () => {
  it('offers the wallets the server can issue passes for, and opens Google Wallet\'s page', async () => {
    vi.spyOn(apiService, 'getWalletOptions').mockResolvedValue({ apple: true, google: true });
    const link = vi.spyOn(apiService, 'getGoogleWalletLink').mockResolvedValueOnce({ saveUrl: 'https://pay.google.com/gp/v/save/abc' })
      .mockRejectedValueOnce(new Error('Google Wallet passes are not set up on this server')).mockRejectedValueOnce('boom');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<WalletButtons />);
    expect(await screen.findByRole('link', { name: /Add to Apple Wallet/ })).toHaveAttribute('href', apiService.appleWalletUrl);
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: /Add to Google Wallet/ }));
    expect(open).toHaveBeenCalledWith('https://pay.google.com/gp/v/save/abc', '_blank', 'noopener');
    await u.click(screen.getByRole('button', { name: /Add to Google Wallet/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Google Wallet passes are not set up on this server');
    await u.click(screen.getByRole('button', { name: /Add to Google Wallet/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The Google Wallet pass could not be made.'));
    expect(link).toHaveBeenCalledTimes(3);
  });

  it('shows only the wallets that are set up, and nothing when none is or the options cannot load', async () => {
    const late = deferred<WalletOptions>();
    vi.spyOn(apiService, 'getWalletOptions').mockResolvedValueOnce({ apple: false, google: true }).mockResolvedValueOnce({ apple: false, google: false })
      .mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(late.promise);
    const first = render(<WalletButtons />);
    expect(await screen.findByRole('button', { name: /Add to Google Wallet/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Apple/ })).not.toBeInTheDocument();
    first.unmount();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { container, unmount } = render(<WalletButtons />);
      await act(async () => {});
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    render(<WalletButtons />).unmount();
    await act(async () => late.resolve({ apple: true, google: true }));
  });
});

describe('withdrawing a member\'s wallet passes (staff)', () => {
  it('says how many were withdrawn, and what failed', async () => {
    vi.spyOn(apiService, 'withdrawWalletPasses').mockResolvedValueOnce({ withdrawn: 2 }).mockResolvedValueOnce({ withdrawn: 1 }).mockResolvedValueOnce({ withdrawn: 0 })
      .mockRejectedValueOnce(new Error('Member not found')).mockRejectedValueOnce('boom');
    render(<WithdrawWalletPasses memberId="MEM-1" />);
    const u = userEvent.setup();
    const press = () => u.click(screen.getByRole('button', { name: 'Withdraw wallet passes' }));
    await press();
    expect(await screen.findByText('Withdrew 2 wallet passes. They can add a new one from their page.')).toBeInTheDocument();
    await press();
    expect(await screen.findByText('Withdrew 1 wallet pass. They can add a new one from their page.')).toBeInTheDocument();
    await press();
    expect(await screen.findByText('They had no wallet pass.')).toBeInTheDocument();
    await press();
    expect(await screen.findByText('Member not found')).toBeInTheDocument();
    await press();
    expect(await screen.findByText('The wallet passes could not be withdrawn.')).toBeInTheDocument();
  });

  it('sends each request to its address', async () => {
    const mock = mockFetch({
      'GET /wallet/options': ok({ apple: true, google: false }),
      'POST /wallet/google': ok({ saveUrl: 'https://pay.google.com/gp/v/save/x' }),
      'DELETE /wallet/members/MEM-1': ok({ withdrawn: 1 })
    });
    await apiService.getWalletOptions();
    await apiService.getGoogleWalletLink();
    await apiService.withdrawWalletPasses('MEM-1');
    expect(requests(mock)).toEqual(['GET /wallet/options', 'POST /wallet/google', 'DELETE /wallet/members/MEM-1']);
    expect(apiService.appleWalletUrl).toMatch(/\/wallet\/apple$/);
  });
});
