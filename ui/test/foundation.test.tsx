import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BrandingProvider } from '../src/branding/BrandingProvider';
import { applyBranding, DEFAULT_BRANDING, formatMoney, useBranding } from '../src/branding/branding';
import { Header } from '../src/components/Header';
import { LoginScreen } from '../src/components/LoginScreen';
import { Toast } from '../src/components/Toast';
import { storageService } from '../src/services/storageService';
import { hasStudioAccess } from '../src/utils/membership';
import { daysUntil, localToday } from '../src/utils/dates';
import { daysFromToday, makeMember, makeUser, mockFetch, ok } from './helpers';

describe('membership helpers', () => {
  it('grants studio access only to an active, paid membership covering today', () => {
    expect(hasStudioAccess(makeMember())).toBe(true);
    expect(hasStudioAccess(makeMember({}, { status: 'frozen' }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { paymentStatus: 'pending' }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { startDate: daysFromToday(1) }))).toBe(false);
    expect(hasStudioAccess(makeMember({}, { endDate: daysFromToday(-1) }))).toBe(false);
  });

  it('takes today from the browser\'s own calendar, not UTC', () => {
    const savedTz = process.env.TZ;
    try {
      // 20:00 UTC on Dec 26 is already Dec 27 in Kolkata, and still Dec 26 in New York.
      const evening = new Date('2026-12-26T20:00:00.000Z');
      process.env.TZ = 'Asia/Kolkata';
      expect(localToday(evening)).toBe('2026-12-27');
      process.env.TZ = 'America/New_York';
      expect(localToday(evening)).toBe('2026-12-26');
      process.env.TZ = 'UTC';
      expect(localToday()).toBe(new Date().toISOString().slice(0, 10));
    } finally {
      process.env.TZ = savedTz;
    }
  });
});

describe('daysUntil', () => {
  it('counts whole calendar days, the same at any hour', () => {
    expect(daysUntil('2026-12-27', '2026-12-27')).toBe(0);
    expect(daysUntil('2026-12-28', '2026-12-27')).toBe(1);
    expect(daysUntil('2027-01-26', '2026-12-27')).toBe(30);
    expect(daysUntil('2026-12-25', '2026-12-27')).toBe(-2);
    expect(daysUntil(localToday())).toBe(0);
  });
});

describe('branding helpers', () => {
  it('formats whole and fractional amounts in the branding currency, with a plain fallback', () => {
    expect(formatMoney(1499, DEFAULT_BRANDING)).toBe('₹1,499');
    expect(formatMoney(150000, DEFAULT_BRANDING)).toBe('₹1,50,000');
    expect(formatMoney(49.5, DEFAULT_BRANDING)).toBe('₹49.50');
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
    expect(context!.money(5)).toBe('₹5');
    expect(context!.setBranding(DEFAULT_BRANDING)).toBeUndefined();
  });
});

describe('BrandingProvider', () => {
  function Probe() {
    const { branding, isDemo, money, setBranding } = useBranding();
    return (
      <div>
        <span data-testid="name">{branding.name}</span>
        <span data-testid="demo">{isDemo ? 'demo' : 'studio'}</span>
        <span data-testid="price">{money(12)}</span>
        <button onClick={() => setBranding({ ...branding, name: 'Changed', currency: 'EUR', locale: 'de-DE' })}>change</button>
      </div>
    );
  }

  it('loads branding from the API, applies it, and lets children change it', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok({ ...DEFAULT_BRANDING, name: 'Loaded Studio', primaryColor: '#123456', isDemo: false }) });
    render(<BrandingProvider><Probe /></BrandingProvider>);
    expect(await screen.findByText('Loaded Studio')).toBeInTheDocument();
    expect(screen.getByTestId('demo')).toHaveTextContent('studio');
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#123456');
    await userEvent.click(screen.getByRole('button', { name: 'change' }));
    expect(screen.getByTestId('name')).toHaveTextContent('Changed');
    expect(screen.getByTestId('price').textContent).toContain('12');
    expect(screen.getByTestId('price').textContent).toContain('€');
  });

  it('knows when the studio is a sales demo (#34)', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok({ ...DEFAULT_BRANDING, name: 'Acme (demo)', isDemo: true }) });
    render(<BrandingProvider><Probe /></BrandingProvider>);
    expect(await screen.findByText('Acme (demo)')).toBeInTheDocument();
    expect(screen.getByTestId('demo')).toHaveTextContent('demo');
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

describe('storageService', () => {
  it('deletes the member and studio data that earlier versions left in the browser, and nothing else', () => {
    localStorage.setItem('apex_gym_members_v1', '[{"name":"Old Member"}]');
    localStorage.setItem('apex_gym_members_v1:studio', '[{"name":"Old Member"}]');
    localStorage.setItem('apex_gym_studio_v1:tenant-b', '{}');
    localStorage.setItem('another-app', 'kept');
    storageService.removeLegacyData();
    expect(Object.keys(localStorage)).toEqual(['another-app']);
  });

  it('carries on when the browser blocks storage', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(window, 'localStorage', 'get').mockImplementationOnce(() => { throw new Error('SecurityError'); });
    expect(() => storageService.removeLegacyData()).not.toThrow();
    expect(warn).toHaveBeenCalledWith('Browser storage is not available', expect.any(Error));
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
  const handlers = () => ({ onLogout: vi.fn(), onStartEnrollment: vi.fn() });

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

  it('gives admins enrollment and sign-out actions, and no demo reset', async () => {
    const h = handlers();
    render(<Header user={makeUser('admin')} enrollmentOpen={false} isApiOnline {...h} />);
    expect(screen.getByText('Live DB')).toBeInTheDocument();
    expect(screen.getByText('admin@example.com · admin')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /enroll member/i }));
    expect(screen.queryByRole('button', { name: /reset demo data/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /sign out/i }));
    expect(h.onStartEnrollment).toHaveBeenCalled();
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
  it('mounts the app inside the branding provider, and clears data cached by earlier versions', async () => {
    localStorage.setItem('apex_gym_members_v1:studio', '[]');
    mockFetch({
      'GET /health': { status: 200, body: { status: 'online' } },
      'GET /public/t/studio/branding': ok(DEFAULT_BRANDING),
      'GET /auth/me': { status: 401, body: { success: false, error: 'Authentication required' } }
    });
    window.history.replaceState(null, '', '/t/studio');
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import('../src/main'); });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(localStorage).toHaveLength(0);
  });
});
