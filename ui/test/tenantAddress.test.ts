// The studio comes from the address (milestone 6.3, #15): /t/{slug}, /t/{slug}/join, and / moving to the default.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_SLUG, ensureTenantAddress, isJoinAddress, showJoinAddress, tenantSlug } from '../src/services/tenantAddress';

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

  it('moves an address that names no studio to the default studio, and leaves a studio address alone', () => {
    at('/');
    ensureTenantAddress();
    expect(window.location.pathname).toBe('/t/studio');
    at('/t/tenant-b/join');
    ensureTenantAddress();
    expect(window.location.pathname).toBe('/t/tenant-b/join');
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
