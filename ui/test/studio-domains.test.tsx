// A studio's own addresses (#78): the app at a subdomain or a studio's domain asks which studio it serves and drops
// the /t/{slug} prefix there; admins add domains and check their DNS records.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { StudioAddressPanel } from '../src/components/admin/StudioAddressPanel';
import { Root } from '../src/Root';
import { apiService } from '../src/services/apiService';
import {
  entryArea, inviteToken, isJoinAddress, leaveInviteAddress, needsHostLookup, setHostStudio, showJoinAddress, tenantSlug
} from '../src/services/tenantAddress';
import type { StudioAddress, StudioDomain } from '../src/types';
import { deferred, fail, mockFetch, ok, requests } from './helpers';

const at = (path: string) => window.history.replaceState(null, '', path);

afterEach(() => {
  setHostStudio(null);
  vi.unstubAllEnvs();
  at('/');
});

describe('addresses at a studio\'s own host', () => {
  it('are looked up only where the deployment lists its own hosts and the address names no studio', () => {
    at('/');
    expect(needsHostLookup()).toBe(false);
    vi.stubEnv('VITE_APP_HOSTS', ' app.example.test , ');
    expect(needsHostLookup()).toBe(true);
    at('/t/lotus');
    expect(needsHostLookup()).toBe(false);
    at('/');
    vi.stubEnv('VITE_APP_HOSTS', 'app.example.test,LOCALHOST');
    expect(needsHostLookup()).toBe(false);
    vi.stubEnv('VITE_APP_HOSTS', 'app.example.test');
    setHostStudio('lotus');
    expect(needsHostLookup()).toBe(false);
  });

  it('drop the /t/{slug} prefix, while /t/{slug} addresses still work', () => {
    setHostStudio('lotus');
    at('/');
    expect([tenantSlug(), entryArea(), isJoinAddress(), inviteToken()]).toEqual(['lotus', 'studio', false, null]);
    at('/platform');
    expect(entryArea()).toBe('studio');
    showJoinAddress(true);
    expect(window.location.pathname).toBe('/join');
    expect(isJoinAddress()).toBe(true);
    showJoinAddress(false);
    expect(window.location.pathname).toBe('/');
    at('/invite/abc_DEF-1');
    expect(inviteToken()).toBe('abc_DEF-1');
    leaveInviteAddress();
    expect(window.location.pathname).toBe('/');

    at('/t/iron-works/invite/xyz');
    expect([tenantSlug(), inviteToken()]).toEqual(['iron-works', 'xyz']);
    showJoinAddress(true);
    expect(window.location.pathname).toBe('/t/iron-works/join');
    expect(isJoinAddress()).toBe(true);
  });
});

describe('the app at a host of its own', () => {
  const studioRoutes = {
    'GET /health': ok(null),
    'GET /public/t/iron-works/branding': ok({ ...DEFAULT_BRANDING, name: 'Iron Works' }),
    'GET /auth/me': fail('Authentication required', 401)
  };

  it('opens the studio the API names for the host', async () => {
    vi.stubEnv('VITE_APP_HOSTS', 'app.example.test');
    const mock = mockFetch({ ...studioRoutes, 'GET /public/hosts/localhost': ok({ slug: 'iron-works' }) });
    at('/');
    render(<Root />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(requests(mock)[0]).toBe('GET /public/hosts/localhost');
    expect(requests(mock)).toContain('GET /public/t/iron-works/branding');
  });

  it('shows the landing page when no studio uses the host, and says so when the lookup fails', async () => {
    vi.stubEnv('VITE_APP_HOSTS', 'app.example.test');
    mockFetch({ 'GET /public/hosts/localhost': fail('No studio uses this address', 404) });
    const landing = render(<Root />);
    expect(await screen.findByRole('heading', { name: 'Find your studio' })).toBeInTheDocument();
    landing.unmount();

    mockFetch({ 'GET /public/hosts/localhost': { networkError: true } });
    render(<Root />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The studio could not be loaded');
  });

  it('asks the API by host, and treats any answer but a studio or 404 as a failure', async () => {
    const mock = mockFetch({
      'GET /public/hosts/members.lotus.example': ok({ slug: 'lotus' }),
      'GET /public/hosts/unknown.example': fail('No studio uses this address', 404),
      'GET /public/hosts/broken.example': fail('The address could not be looked up', 500)
    });
    expect(await apiService.findHostStudio('members.lotus.example')).toBe('lotus');
    expect(await apiService.findHostStudio('unknown.example')).toBeNull();
    await expect(apiService.findHostStudio('broken.example')).rejects.toThrow('The address could not be looked up');
    expect(requests(mock)).toHaveLength(3);
  });
});

const domain = (overrides: Partial<StudioDomain> = {}): StudioDomain => ({
  domain: 'members.lotus.example', status: 'pending', verificationName: '_gym-studio.members.lotus.example', verificationValue: 'gym-studio-verify=TOKEN',
  createdAt: '2026-12-27T05:00:00.000Z', verifiedAt: null, lastCheckedAt: null, lastError: null, ...overrides
});
const address = (overrides: Partial<StudioAddress> = {}): StudioAddress => ({
  path: '/t/lotus', subdomain: 'https://lotus.gym.example.test', customDomainTarget: 'studios.gym.example.test', domains: [], ...overrides
});

describe('the studio\'s web address (admins)', () => {
  it('shows the path alone when nothing else is set up', async () => {
    vi.spyOn(apiService, 'getStudioAddress').mockResolvedValue(address({ subdomain: null, customDomainTarget: null }));
    render(<StudioAddressPanel />);
    expect(screen.getByText('Loading addresses…')).toBeInTheDocument();
    expect(await screen.findByText(`${window.location.origin}/t/lotus`)).toBeInTheDocument();
    expect(screen.queryByText('https://lotus.gym.example.test')).not.toBeInTheDocument();
    expect(screen.getByText(/is not available on this server yet/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Domain')).not.toBeInTheDocument();
  });

  it('adds a domain, checks its records, and removes it, saying what happened', async () => {
    vi.spyOn(apiService, 'getStudioAddress').mockResolvedValue(address({
      domains: [domain({ domain: 'done.lotus.example', status: 'verified', verifiedAt: '2026-12-27T05:30:00.000Z' })]
    }));
    const add = vi.spyOn(apiService, 'addStudioDomain').mockResolvedValueOnce(domain()).mockRejectedValueOnce(new Error('Another studio already uses that domain')).mockRejectedValueOnce('boom');
    const verify = vi.spyOn(apiService, 'verifyStudioDomain')
      .mockResolvedValueOnce(domain({ lastCheckedAt: '2026-12-27T06:00:00.000Z', lastError: 'No TXT record was found at _gym-studio.members.lotus.example yet' }))
      .mockResolvedValueOnce(domain({ status: 'verified', verifiedAt: '2026-12-27T06:05:00.000Z', lastCheckedAt: '2026-12-27T06:05:00.000Z' }));
    const remove = vi.spyOn(apiService, 'removeStudioDomain').mockResolvedValue();
    render(<StudioAddressPanel />);
    expect(await screen.findByText('https://lotus.gym.example.test')).toBeInTheDocument();
    expect(screen.getByText('studios.gym.example.test')).toBeInTheDocument();
    expect(screen.getByText('done.lotus.example')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Check done.lotus.example/ })).not.toBeInTheDocument();

    const u = userEvent.setup();
    await u.type(screen.getByLabelText('Domain'), 'members.lotus.example');
    await u.click(screen.getByRole('button', { name: /Add domain/ }));
    expect(add).toHaveBeenCalledWith('members.lotus.example');
    expect(await screen.findByText('Added members.lotus.example. Create its DNS records, then check it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Domain')).toHaveValue('');
    expect(screen.getByText('_gym-studio.members.lotus.example')).toBeInTheDocument();
    expect(screen.getByText('gym-studio-verify=TOKEN')).toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: /Check members.lotus.example/ }));
    expect(await screen.findByText('members.lotus.example is not verified yet.')).toBeInTheDocument();
    expect(screen.getByText(/No TXT record was found at _gym-studio.members.lotus.example yet/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /Check members.lotus.example/ }));
    expect(await screen.findByText(/members.lotus.example is verified/)).toBeInTheDocument();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('gym-studio-verify=TOKEN')).not.toBeInTheDocument();

    await u.type(screen.getByLabelText('Domain'), 'taken.example');
    await u.click(screen.getByRole('button', { name: /Add domain/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another studio already uses that domain');
    await u.click(screen.getByRole('button', { name: /Add domain/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The domain could not be added.'));

    await u.click(screen.getByRole('button', { name: /Remove done.lotus.example/ }));
    expect(remove).toHaveBeenCalledWith('done.lotus.example');
    expect(await screen.findByText('Removed done.lotus.example.')).toBeInTheDocument();
    expect(within(screen.getByRole('list')).queryByText('done.lotus.example')).not.toBeInTheDocument();
  });

  it('says when the addresses cannot be loaded, and ignores answers that come after closing', async () => {
    const late = deferred<StudioAddress>();
    const failing = deferred<StudioAddress>();
    vi.spyOn(apiService, 'getStudioAddress').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom')
      .mockReturnValueOnce(late.promise).mockReturnValueOnce(failing.promise);
    const first = render(<StudioAddressPanel />);
    expect(await screen.findByText('The addresses could not be loaded. Offline')).toBeInTheDocument();
    first.unmount();
    const second = render(<StudioAddressPanel />);
    expect(await screen.findByText('The addresses could not be loaded. Please try again.')).toBeInTheDocument();
    second.unmount();
    render(<StudioAddressPanel />).unmount();
    render(<StudioAddressPanel />).unmount();
    await act(async () => { late.resolve(address()); failing.reject(new Error('late')); });
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  it('sends each request to its address', async () => {
    const mock = mockFetch({
      'GET /studio/domains': ok(address()),
      'POST /studio/domains': ok(domain(), 201),
      'POST /studio/domains/members.lotus.example/verify': ok(domain()),
      'DELETE /studio/domains/members.lotus.example': ok(null)
    });
    await apiService.getStudioAddress();
    await apiService.addStudioDomain('members.lotus.example');
    await apiService.verifyStudioDomain('members.lotus.example');
    await apiService.removeStudioDomain('members.lotus.example');
    expect(requests(mock)).toEqual(['GET /studio/domains', 'POST /studio/domains', 'POST /studio/domains/members.lotus.example/verify', 'DELETE /studio/domains/members.lotus.example']);
  });
});
