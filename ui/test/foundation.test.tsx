import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BrandingProvider } from '../src/branding/BrandingProvider';
import { applyBranding, DEFAULT_BRANDING, formatMoney, useBranding } from '../src/branding/branding';
import { Header } from '../src/components/Header';
import { LoginScreen } from '../src/components/LoginScreen';
import { Toast } from '../src/components/Toast';
import { INITIAL_STUDIO_DETAILS } from '../src/data/mockData';
import { sampleDataEnabled, storageService } from '../src/services/storageService';
import { getMembershipTierPrice, hasStudioAccess } from '../src/utils/membership';
import { daysFromToday, makeMember, makeUser, mockFetch, ok } from './helpers';

describe('membership helpers', () => {
  it('grants studio access only to an active, paid membership covering today', () => {
    expect(hasStudioAccess(makeMember())).toBe(true);
    expect(hasStudioAccess(makeMember({}, { status: 'frozen' }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { paymentStatus: 'pending' }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { startDate: daysFromToday(1) }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { endDate: daysFromToday(-1) }))).toBe(false);
  });

  it('prices each tier and returns 0 for an unknown tier', () => {
    expect(getMembershipTierPrice('Basic')).toBe(79);
    expect(getMembershipTierPrice('VIP')).toBe(329);
    expect(getMembershipTierPrice('Diamond' as never)).toBe(0);
  });
});

describe('branding helpers', () => {
  it('formats whole and fractional amounts in the branding currency, with a plain fallback', () => {
    expect(formatMoney(49, DEFAULT_BRANDING)).toBe('$49');
    expect(formatMoney(49.5, DEFAULT_BRANDING)).toBe('$49.50');
    expect(formatMoney(10, { ...DEFAULT_BRANDING, currency: 'NOT-A-CODE' })).toBe('NOT-A-CODE 10');
  });

  it('applies color, theme, fonts, title, and a logo favicon to the document', () => {
    applyBranding({ ...DEFAULT_BRANDING, name: 'Iron Works', primaryColor: '#ff0000', theme: 'light', fontFamily: 'georgia', logo: 'data:image/png;base64,AAAA' });
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--accent-primary')).toBe('#ff0000');
    expect(root.style.getPropertyValue('--accent-primary-hover')).toBe('#cc0000');
    expect(root.style.getPropertyValue('--accent-rgb')).toBe('255, 0, 0');
    expect(root.dataset.theme).toBe('light');
    expect(root.style.getPropertyValue('--font-main')).toContain('Georgia');
    expect(document.title).toBe('Iron Works - Membership Management');
    const favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    expect(favicon?.href).toBe('data:image/png;base64,AAAA');

    // An existing favicon is reused; no logo leaves it untouched.
    applyBranding({ ...DEFAULT_BRANDING, fontFamily: 'system', logo: 'data:image/png;base64,BBBB' });
    expect(document.querySelectorAll('link[rel~="icon"]')).toHaveLength(1);
    applyBranding({ ...DEFAULT_BRANDING, fontFamily: 'arial', logo: null });
    expect(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.href).toBe('data:image/png;base64,BBBB');
    expect(root.style.getPropertyValue('--font-heading')).toContain('Arial');
    applyBranding(DEFAULT_BRANDING);
    expect(root.style.getPropertyValue('--font-heading')).toContain('Space Grotesk');
    document.querySelector('link[rel~="icon"]')?.remove();
  });

  it('offers working defaults outside a provider', () => {
    let context: ReturnType<typeof useBranding> | undefined;
    const Probe = () => { context = useBranding(); return null; };
    render(<Probe />);
    expect(context!.branding).toEqual(DEFAULT_BRANDING);
    expect(context!.money(5)).toBe('$5');
    expect(context!.setBranding(DEFAULT_BRANDING)).toBeUndefined();
  });
});

describe('BrandingProvider', () => {
  function Probe() {
    const { branding, money, setBranding } = useBranding();
    return (
      <div>
        <span data-testid="name">{branding.name}</span>
        <span data-testid="price">{money(12)}</span>
        <button onClick={() => setBranding({ ...branding, name: 'Changed', currency: 'EUR', locale: 'de-DE' })}>change</button>
      </div>
    );
  }

  it('loads branding from the API, applies it, and lets children change it', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok({ ...DEFAULT_BRANDING, name: 'Loaded Studio', primaryColor: '#123456' }) });
    render(<BrandingProvider><Probe /></BrandingProvider>);
    expect(await screen.findByText('Loaded Studio')).toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#123456');
    await userEvent.click(screen.getByRole('button', { name: 'change' }));
    expect(screen.getByTestId('name')).toHaveTextContent('Changed');
    expect(screen.getByTestId('price').textContent).toContain('12');
    expect(screen.getByTestId('price').textContent).toContain('€');
  });

  it('keeps the defaults when the API has no branding', async () => {
    const fetch = mockFetch({ 'GET /public/t/studio/branding': { networkError: true } });
    render(<BrandingProvider><Probe /></BrandingProvider>);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByTestId('name')).toHaveTextContent('Gym Studio');
  });

  it('ignores a branding response that arrives after unmounting', async () => {
    let respond!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { respond = resolve; })));
    const { unmount } = render(<BrandingProvider><Probe /></BrandingProvider>);
    unmount();
    await act(async () => {
      respond(new Response(JSON.stringify({ success: true, data: { ...DEFAULT_BRANDING, primaryColor: '#abcdef' } })));
    });
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('');
  });
});

describe('storageService (read-only studio copy)', () => {
  it('has no studio copy until one is saved, then returns it for this studio only', () => {
    expect(storageService.getCachedStudioDetails()).toBeNull();
    storageService.saveStudioDetails({ ...INITIAL_STUDIO_DETAILS, name: 'Live Studio' });
    expect(storageService.getCachedStudioDetails()?.name).toBe('Live Studio');
    expect(localStorage.getItem('apex_gym_studio_v1:studio')).toContain('Live Studio');
  });

  it('keeps no member data in the browser', () => {
    expect(Object.keys(storageService).sort()).toEqual(['getCachedStudioDetails', 'getSampleStudioDetails', 'saveStudioDetails']);
  });

  it('treats an unreadable copy as none', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('apex_gym_studio_v1:studio', '{not json');
    expect(storageService.getCachedStudioDetails()).toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('logs instead of throwing when storage is full', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceeded'); });
    storageService.saveStudioDetails(INITIAL_STUDIO_DETAILS);
    expect(error).toHaveBeenCalledWith('Failed to save studio details', expect.any(Error));
  });

  it('offers the sample studio only when VITE_ENABLE_SAMPLE_DATA is "true" outside a production build', () => {
    expect(sampleDataEnabled()).toBe(false);
    expect(storageService.getSampleStudioDetails()).toBeNull();
    vi.stubEnv('VITE_ENABLE_SAMPLE_DATA', 'true');
    expect(storageService.getSampleStudioDetails()).toEqual(INITIAL_STUDIO_DETAILS);
    vi.stubEnv('PROD', true);
    expect(sampleDataEnabled()).toBe(false);
    expect(storageService.getSampleStudioDetails()).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe('Toast', () => {
  it('renders nothing without messages', () => {
    const { container } = render(<Toast toasts={[]} onDismiss={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each message type and dismisses on click', async () => {
    const onDismiss = vi.fn();
    render(<Toast onDismiss={onDismiss} toasts={['success', 'error', 'warning', 'info'].map((type, index) => ({ id: `t${index}`, title: `Title ${type}`, message: `Body ${type}`, type: type as 'info' }))} />);
    for (const type of ['success', 'error', 'warning', 'info']) {
      expect(screen.getByText(`Title ${type}`).closest('.toast-item')).toHaveClass(type);
    }
    await userEvent.click(screen.getAllByRole('button')[2]);
    expect(onDismiss).toHaveBeenCalledWith('t2');
  });
});

describe('Header', () => {
  const handlers = () => ({ onLogout: vi.fn(), onResetData: vi.fn(), onStartEnrollment: vi.fn() });

  it('invites visitors to join and shows the API as offline by default', async () => {
    const h = handlers();
    render(<Header user={null} enrollmentOpen={false} {...h} />);
    expect(screen.getByText('API Offline')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /join the studio/i }));
    expect(h.onStartEnrollment).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /sign out/i })).not.toBeInTheDocument();
  });

  it('hides the join button while enrollment is open', () => {
    render(<Header user={null} enrollmentOpen {...handlers()} />);
    expect(screen.queryByRole('button', { name: /join the studio/i })).not.toBeInTheDocument();
  });

  it('gives admins enrollment, reset, and sign-out actions', async () => {
    const h = handlers();
    render(<Header user={makeUser('admin')} enrollmentOpen={false} isApiOnline {...h} />);
    expect(screen.getByText('Live DB')).toBeInTheDocument();
    expect(screen.getByText('admin@example.com · admin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /enroll member/i }));
    await userEvent.click(screen.getByRole('button', { name: /reset demo data/i }));
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(h.onStartEnrollment).toHaveBeenCalled();
    expect(h.onResetData).toHaveBeenCalled();
    expect(h.onLogout).toHaveBeenCalled();
  });

  it('gives staff enrollment but not reset, and members only sign-out', () => {
    const { rerender } = render(<Header user={makeUser('staff')} enrollmentOpen={false} {...handlers()} />);
    expect(screen.getByRole('button', { name: /enroll member/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reset demo data/i })).not.toBeInTheDocument();
    rerender(<Header user={makeUser('staff')} enrollmentOpen {...handlers()} />);
    expect(screen.queryByRole('button', { name: /enroll member/i })).not.toBeInTheDocument();
    rerender(<Header user={makeUser('member')} enrollmentOpen={false} {...handlers()} />);
    expect(screen.queryByRole('button', { name: /enroll member/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument();
  });

  it('shows the studio logo when branding has one', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok({ ...DEFAULT_BRANDING, name: 'Logo Gym', logo: 'data:image/png;base64,AAAA' }) });
    render(<BrandingProvider><Header user={null} enrollmentOpen={false} {...handlers()} /></BrandingProvider>);
    expect(await screen.findByAltText('Logo Gym logo')).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    document.querySelector('link[rel~="icon"]')?.remove();
  });
});

describe('LoginScreen', () => {
  async function fillAndSubmit() {
    await userEvent.type(screen.getByLabelText('Email address'), 'a@b.co');
    await userEvent.type(screen.getByLabelText('Password'), 'secret-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  }

  it('signs in with the entered credentials', async () => {
    const onLogin = vi.fn().mockResolvedValue(undefined);
    render(<LoginScreen onLogin={onLogin} onJoin={() => {}} />);
    await fillAndSubmit();
    expect(onLogin).toHaveBeenCalledWith('a@b.co', 'secret-password');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a progress label while signing in', async () => {
    let finish!: () => void;
    const onLogin = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<LoginScreen onLogin={onLogin} onJoin={() => {}} />);
    await fillAndSubmit();
    expect(screen.getByRole('button', { name: /signing in/i })).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('shows the error from a failed sign-in, or a generic one', async () => {
    const onLogin = vi.fn().mockRejectedValueOnce(new Error('Invalid email or password')).mockRejectedValueOnce('boom');
    render(<LoginScreen onLogin={onLogin} onJoin={() => {}} />);
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed. Try again.');
  });

  it('offers enrollment to new visitors', async () => {
    const onJoin = vi.fn();
    render(<LoginScreen onLogin={vi.fn()} onJoin={onJoin} />);
    await userEvent.click(screen.getByRole('button', { name: 'Join the studio' }));
    expect(onJoin).toHaveBeenCalled();
  });
});

describe('entry point', () => {
  it('mounts the app inside the branding provider', async () => {
    mockFetch({
      'GET /health': { status: 200, body: { status: 'online' } },
      'GET /public/t/studio/branding': ok(DEFAULT_BRANDING),
      'GET /auth/me': { status: 401, body: { success: false, error: 'Authentication required' } },
      'GET /public/t/studio/studio': ok(INITIAL_STUDIO_DETAILS)
    });
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import('../src/main'); });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
