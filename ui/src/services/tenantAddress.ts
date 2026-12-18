// The studio (tenant) the UI serves comes from its address: /t/{slug} (milestone 6.3, Pillar 8 Epic 8.6).
// /t/{slug}/join opens enrollment. An address that names no studio, such as /, moves to the default studio's
// until the platform console exists.

/** The studio shown at /: VITE_DEFAULT_TENANT_SLUG, or the default tenant ("studio"). */
export const DEFAULT_TENANT_SLUG: string = import.meta.env.VITE_DEFAULT_TENANT_SLUG || 'studio';

const TENANT_ADDRESS = /^\/t\/([a-z0-9][a-z0-9-]*)(?=\/|$)/;
const JOIN_ADDRESS = /^\/t\/[^/]+\/join\/?$/;

/** The slug the current address names, or the default studio's when it names none. */
export function tenantSlug(): string {
  return TENANT_ADDRESS.exec(window.location.pathname)?.[1] ?? DEFAULT_TENANT_SLUG;
}

/** True at /t/{slug}/join. */
export function isJoinAddress(): boolean {
  return JOIN_ADDRESS.test(window.location.pathname);
}

/** Moves an address that names no studio (such as /) to the default studio's, without reloading the page. */
export function ensureTenantAddress(): void {
  if (!TENANT_ADDRESS.test(window.location.pathname)) {
    window.history.replaceState(null, '', `/t/${DEFAULT_TENANT_SLUG}`);
  }
}

/** Shows the studio's join address while enrollment is open, and its home address otherwise. */
export function showJoinAddress(open: boolean): void {
  window.history.replaceState(null, '', `/t/${tenantSlug()}${open ? '/join' : ''}`);
}
