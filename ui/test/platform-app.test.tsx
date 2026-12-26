// The console's frame (#20): session, sign-in, forced password change, navigation by role, refused addresses.
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformApp } from '../src/components/platform/PlatformApp';
import { platformService } from '../src/services/platformService';
import { deferred } from './helpers';
import { ADMIN, makePlatformUser, makeTenant, openConsole, PLANS, SALES, TEMPLATES } from './platform-helpers';

const navigation = () => within(screen.getByRole('navigation', { name: 'Console' })).getAllByRole('link').map((link) => link.textContent);

beforeEach(() => {
  vi.spyOn(platformService, 'getTenants').mockResolvedValue([makeTenant()]);
  vi.spyOn(platformService, 'getPlans').mockResolvedValue(PLANS);
  vi.spyOn(platformService, 'getDemos').mockResolvedValue([]);
  vi.spyOn(platformService, 'getDemoTemplates').mockResolvedValue(TEMPLATES);
  window.history.replaceState(null, '', '/platform');
});

describe('the session', () => {
  it('shows that it is loading, then why it failed, and tries again', async () => {
    vi.spyOn(platformService, 'getCurrentUser').mockRejectedValueOnce(new Error('The platform could not be reached.')).mockResolvedValue(null);
    render(<PlatformApp />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the console…');
    expect(await screen.findByRole('alert')).toHaveTextContent('The console could not be loadedThe platform could not be reached.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to the console' })).toHaveFocus();
    expect(document.title).toBe('Sign in to the console – Platform console');
  });

  it('ignores answers that arrive after leaving the page', async () => {
    const [found, failed] = [deferred<null>(), deferred<null>()];
    vi.spyOn(platformService, 'getCurrentUser').mockReturnValueOnce(found.promise).mockReturnValueOnce(failed.promise);
    render(<PlatformApp />).unmount();
    render(<PlatformApp />).unmount();
    await act(async () => { found.resolve(null); failed.reject(new Error('late')); });
    expect(document.body).toHaveTextContent('');
  });

  it('signs in once per press, announces a refusal, and opens the first screen', async () => {
    vi.spyOn(platformService, 'getCurrentUser').mockResolvedValue(null);
    const slow = deferred<typeof ADMIN>();
    const signIn = vi.spyOn(platformService, 'signIn').mockRejectedValueOnce(new Error('Invalid email or password')).mockReturnValue(slow.promise);
    render(<PlatformApp />);
    await userEvent.type(await screen.findByLabelText('Email address'), 'asha@vendor.test');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(screen.getByRole('button', { name: 'Signing in…' }));
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(signIn).toHaveBeenLastCalledWith('asha@vendor.test', 'wrong');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => slow.resolve(ADMIN));
    expect(await screen.findByRole('heading', { level: 1, name: 'Tenants' })).toHaveFocus();
  });

  it('signs out to the start address, and reports when that fails', async () => {
    await openConsole('/platform/plans', ADMIN, 'Plans');
    const signOut = vi.spyOn(platformService, 'signOut').mockRejectedValueOnce(new Error('Sign-out failed')).mockResolvedValue();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-out failed');
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('You are signed out.')).toBeInTheDocument();
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/platform');
  });

  it('returns to the sign-in page when the session ends, and stops listening when it closes', async () => {
    const onSessionEnd = vi.spyOn(platformService, 'onSessionEnd');
    const view = await openConsole('/platform/plans', ADMIN, 'Plans');
    act(() => onSessionEnd.mock.lastCall![0]!());
    expect(await screen.findByText('Your session has ended. Sign in again.')).toBeInTheDocument();
    // Signing in again opens the same screen.
    expect(window.location.pathname).toBe('/platform/plans');
    view.unmount();
    expect(onSessionEnd).toHaveBeenLastCalledWith(null);
  });
});

describe('changing the password', () => {
  const fill = async (current: string, next: string, repeated: string) => {
    for (const [label, value] of [[/^(temporary|current) password$/i, current], [/^new password \(/i, next], [/^new password again/i, repeated]] as const) {
      await userEvent.clear(screen.getByLabelText(label));
      await userEvent.type(screen.getByLabelText(label), value);
    }
    await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Change password' }));
  };

  it('is all an account with a temporary password can do, besides signing out', async () => {
    const temporary = { ...SALES, mustChangePassword: true };
    await openConsole('/platform/tenants', temporary, 'Choose your own password');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    const change = vi.spyOn(platformService, 'changePassword').mockRejectedValueOnce(new Error('Your current password is not correct')).mockResolvedValue(SALES);

    await fill('temporary-1', 'my-own-password', 'my-own-passwort');
    expect(screen.getByRole('alert')).toHaveTextContent('The two new passwords are not the same.');
    expect(change).not.toHaveBeenCalled();
    await fill('temporary-2', 'my-own-password', 'my-own-password');
    expect(await screen.findByText('Your current password is not correct')).toBeInTheDocument();
    await fill('temporary-1', 'my-own-password', 'my-own-password');
    expect(change).toHaveBeenLastCalledWith('temporary-1', 'my-own-password');
    expect(await screen.findByRole('heading', { name: 'Demo tenants' })).toBeInTheDocument();
    expect(screen.getByText(/^Your password was changed/)).toBeInTheDocument();
  });

  it('lets such an account sign out instead', async () => {
    await openConsole('/platform', { ...SALES, mustChangePassword: true }, 'Choose your own password');
    vi.spyOn(platformService, 'signOut').mockResolvedValue();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('You are signed out.')).toBeInTheDocument();
  });

  it('is open to everyone, and returns to the start page', async () => {
    await openConsole('/platform/plans', ADMIN, 'Plans');
    vi.spyOn(platformService, 'changePassword').mockResolvedValue(ADMIN);
    await userEvent.click(screen.getByRole('link', { name: 'Change password' }));
    expect(screen.getByRole('heading', { name: 'Change password' })).toBeInTheDocument();
    await fill('old-password-1', 'my-own-password', 'my-own-password');
    expect(await screen.findByRole('heading', { name: 'Tenants' })).toBeInTheDocument();
    expect(screen.getByText(/^Your password was changed/)).toBeInTheDocument();
  });
});

describe('navigation', () => {
  it('offers administrators every screen, marks the open one, and follows back and forward', async () => {
    await openConsole('/platform', ADMIN, 'Tenants');
    expect(navigation()).toEqual(['Tenants', 'Demos', 'Plans', 'Platform users', 'Audit log', 'Diagnostics']);
    expect(screen.getByRole('link', { name: 'Tenants' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('link', { name: 'Plans' }));
    expect(window.location.pathname).toBe('/platform/plans');
    expect(screen.getByRole('heading', { level: 1, name: 'Plans' })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Plans' })).toHaveAttribute('aria-current', 'page');
    window.history.back();
    expect(await screen.findByRole('heading', { level: 1, name: 'Tenants' })).toBeInTheDocument();
  });

  it('leaves a click with a modifier key to the browser', async () => {
    await openConsole('/platform', ADMIN, 'Tenants');
    const link = screen.getByRole('link', { name: 'Plans' });
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) {
      const click = createEvent.click(link, { [key]: true });
      // jsdom cannot open tabs; this only sees whether the console left the click alone.
      const prevented = vi.spyOn(click, 'preventDefault');
      fireEvent(link, click);
      expect(prevented).not.toHaveBeenCalled();
    }
    expect(screen.getByRole('heading', { level: 1, name: 'Tenants' })).toBeInTheDocument();
  });

  it('offers platform sales the demos only, and explains a refused address without asking the API', async () => {
    const getUsers = vi.spyOn(platformService, 'getUsers');
    await openConsole('/platform/users', SALES, 'You cannot open this page');
    expect(navigation()).toEqual(['Demos']);
    expect(screen.getByText(/“Platform users” is not available to your role, Platform sales/)).toBeInTheDocument();
    expect(getUsers).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('link', { name: 'Go to the start page' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Demos' })).toBeInTheDocument();
  });

  it('says when there is no such page', async () => {
    await openConsole('/platform/nothing', makePlatformUser('asha', 'platform-admin'), 'Page not found');
    await userEvent.click(screen.getByRole('link', { name: 'Go to the start page' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Tenants' })).toBeInTheDocument());
  });
});
