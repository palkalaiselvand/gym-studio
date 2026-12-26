// The entry areas (#20): / asks for a studio, /t/{slug} is a studio's app, and /platform is the vendor's console.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { Root } from '../src/Root';
import { fail, mockFetch, ok, requests } from './helpers';

const at = (path: string) => window.history.replaceState(null, '', path);

afterEach(() => {
  vi.doUnmock('../src/components/platform/PlatformApp');
  vi.resetModules();
});

describe('the landing page', () => {
  beforeEach(() => {
    mockFetch({
      'GET /health': ok(null),
      'GET /public/t/iron-works/branding': ok({ ...DEFAULT_BRANDING, name: 'Iron Works', theme: 'light', primaryColor: '#ff0000' }),
      'GET /auth/me': fail('Authentication required', 401)
    });
  });

  it('asks for a studio, opens it, and is neutral again when the visitor goes back', async () => {
    at('/');
    render(<Root />);
    expect(screen.getByRole('heading', { name: 'Find your studio' })).toBeInTheDocument();
    expect(document.title).toBe('Gym Studio');
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Open the platform console' })).toHaveAttribute('href', '/platform');

    await userEvent.type(screen.getByLabelText('Studio name or link'), 'Iron Works{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('It has only letters, digits, and hyphens.');
    await userEvent.clear(screen.getByLabelText('Studio name or link'));
    await userEvent.type(screen.getByLabelText('Studio name or link'), 'iron-works');
    await userEvent.click(screen.getByRole('button', { name: 'Open studio' }));
    expect(window.location.pathname).toBe('/t/iron-works');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    });
    expect(screen.getByRole('heading', { name: 'Find your studio' })).toBeInTheDocument();
    expect(document.title).toBe('Gym Studio');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('the platform console at /platform', () => {
  it('loads on its own, without any request for a studio', async () => {
    const mock = mockFetch({ 'GET /platform/auth/me': fail('Authentication required', 401) });
    at('/platform');
    render(<Root />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the platform console…');
    expect(await screen.findByRole('heading', { name: 'Sign in to the console' })).toBeInTheDocument();
    expect(requests(mock)).toEqual(['GET /platform/auth/me']);
  });

  it('says so when its code cannot be downloaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    vi.doMock('../src/components/platform/PlatformApp', () => { throw new Error('offline'); });
    const { Root: FreshRoot } = await import('../src/Root');
    at('/platform');
    render(<FreshRoot />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The console could not be loaded');
    expect(console.error).toHaveBeenCalled();
  });
});
