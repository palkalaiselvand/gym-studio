// The studio (tenant) the UI serves comes from its address: /t/{slug} (milestone 6.3, Pillar 8 Epic 8.6).
// /t/{slug}/join opens enrollment. /platform is the vendor's console, and any other address, such as /, shows the
// landing page, which asks for a studio (#20). A deployment for one studio can set VITE_DEFAULT_TENANT_SLUG: such an
// address then moves to that studio's.

/** The studio the tenant app serves where the address names none: VITE_DEFAULT_TENANT_SLUG, or the default tenant. */
export const DEFAULT_TENANT_SLUG: string = import.meta.env.VITE_DEFAULT_TENANT_SLUG || 'studio';

const TENANT_ADDRESS = /^\/t\/([a-z0-9][a-z0-9-]*)(?=\/|$)/;
const PLATFORM_ADDRESS = /^\/platform(?=\/|$)/;
const JOIN_ADDRESS = /^\/t\/[^/]+\/join\/?$/;

/** The slug the current address names, or the default studio's when it names none. */
export function tenantSlug(): string {
  return TENANT_ADDRESS.exec(window.location.pathname)?.[1] ?? DEFAULT_TENANT_SLUG;
}

/** True at /t/{slug}/join. */
export function isJoinAddress(): boolean {
  return JOIN_ADDRESS.test(window.location.pathname);
}

/** The three entry areas of the UI. */
export type EntryArea = 'studio' | 'platform' | 'landing';

export function entryArea(): EntryArea {
  const { pathname } = window.location;
  if (PLATFORM_ADDRESS.test(pathname)) return 'platform';
  return TENANT_ADDRESS.test(pathname) ? 'studio' : 'landing';
}

/** Skips the landing page, without reloading, where the deployment names its one studio. */
export function skipLandingPage(): void {
  if (import.meta.env.VITE_DEFAULT_TENANT_SLUG && entryArea() === 'landing') {
    window.history.replaceState(null, '', `/t/${DEFAULT_TENANT_SLUG}`);
  }
}

/** The slug a visitor typed, or the one in a studio link they pasted; null when it is neither. */
export function readStudioAddress(typed: string): string | null {
  const text = typed.trim().toLowerCase();
  const slug = /\/t\/([^/?#]*)/.exec(text)?.[1] ?? text;
  return TENANT_ADDRESS.test(`/t/${slug}`) && !slug.includes('/') ? slug : null;
}

/** Moves to a studio's address, keeping the landing page in the browser's history. */
export function showStudio(slug: string): void {
  window.history.pushState(null, '', `/t/${slug}`);
}

/** Shows the studio's join address while enrollment is open, and its home address otherwise. */
export function showJoinAddress(open: boolean): void {
  window.history.replaceState(null, '', `/t/${tenantSlug()}${open ? '/join' : ''}`);
}

const INVITE_ADDRESS = /^\/t\/[^/]+\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;

/** The token of an invitation link, /t/{slug}/invite/{token}, or null at any other address. */
export function inviteToken(): string | null {
  return INVITE_ADDRESS.exec(window.location.pathname)?.[1] ?? null;
}

/** Leaves an invitation link for the studio's home address, so the token is not kept in the address bar. */
export function leaveInviteAddress(): void {
  window.history.replaceState(null, '', `/t/${tenantSlug()}`);
}
