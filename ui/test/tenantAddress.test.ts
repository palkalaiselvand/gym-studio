// The studio comes from the address (milestone 6.3, #15): /t/{slug} and /t/{slug}/join. Other addresses
// lead to the platform console or the landing page (#20).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_SLUG, entryArea, isJoinAddress, readStudioAddress, showJoinAddress, skipLandingPage, tenantSlug } from '../src/services/tenantAddress';

const at = (path: string) => window.history.replaceState(null, '', path);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the studio address', () => {
  it('names the studio in /t/{slug}, and the default studio elsewhere', () => {
    expect(DEFAULT_TENANT_SLUG).toBe('studio');
    at('/');
    expect(tenantSlug()).toBe('studio');
    at('/t/tenant-b');
    expect(tenantSlug()).toBe('tenant-b');
    at('/t/tenant-b/join');
    expect(tenantSlug()).toBe('tenant-b');
    at('/t/Not_A_Slug');
    expect(tenantSlug()).toBe('studio');
  });

  it('recognises the join address', () => {
    at('/t/tenant-b/join');
    expect(isJoinAddress()).toBe(true);
    at('/t/tenant-b');
    expect(isJoinAddress()).toBe(false);
  });

  it('tells the three entry areas apart', () => {
    for (const path of ['/t/tenant-b', '/t/tenant-b/join']) {
      at(path);
      expect(entryArea()).toBe('studio');
    }
    for (const path of ['/platform', '/platform/', '/platform/tenants/1']) {
      at(path);
      expect(entryArea()).toBe('platform');
    }
    for (const path of ['/', '/platforms', '/t', '/t/Not_A_Slug']) {
      at(path);
      expect(entryArea()).toBe('landing');
    }
  });

  it('keeps the landing page unless the deployment names its one studio', async () => {
    at('/');
    skipLandingPage();
    expect(window.location.pathname).toBe('/');

    vi.stubEnv('VITE_DEFAULT_TENANT_SLUG', 'studio');
    skipLandingPage();
    expect(window.location.pathname).toBe('/t/studio');
    for (const path of ['/t/tenant-b/join', '/platform/users']) {
      at(path);
      skipLandingPage();
      expect(window.location.pathname).toBe(path);
    }
  });

  it('reads a slug, or a studio link, as a visitor types it', () => {
    expect(readStudioAddress(' Iron-Works ')).toBe('iron-works');
    expect(readStudioAddress('https://app.example.com/t/iron-works/join?from=mail')).toBe('iron-works');
    expect(readStudioAddress('/t/iron-works')).toBe('iron-works');
    for (const typed of ['Iron Works', 'iron-works/join', 'https://app.example.com/', '/t/', '-']) {
      expect(readStudioAddress(typed)).toBeNull();
    }
  });

  it('shows the join address while enrollment is open', () => {
    at('/t/tenant-b');
    showJoinAddress(true);
    expect(window.location.pathname).toBe('/t/tenant-b/join');
    showJoinAddress(false);
    expect(window.location.pathname).toBe('/t/tenant-b');
  });

  it('takes the default studio from VITE_DEFAULT_TENANT_SLUG when set', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_DEFAULT_TENANT_SLUG', 'flagship');
    const reloaded = await import('../src/services/tenantAddress');
    expect(reloaded.DEFAULT_TENANT_SLUG).toBe('flagship');
    at('/');
    expect(reloaded.tenantSlug()).toBe('flagship');
  });
});
