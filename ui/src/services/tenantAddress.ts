// The studio (tenant) the UI serves comes from its address: /t/{slug} (milestone 6.3, Pillar 8 Epic 8.6).
// /t/{slug}/join opens enrollment. /platform is the vendor's console, and any other address, such as /, shows the
// landing page, which asks for a studio (#20). A deployment for one studio can set VITE_DEFAULT_TENANT_SLUG: such an
// address then moves to that studio's.
// A studio can also be reached at its subdomain or its own domain (#78). A deployment that serves those lists its
// own hosts in VITE_APP_HOSTS; at any other host the app asks the API which studio the host serves, and there the
// studio's addresses drop the /t/{slug} prefix: /, /join, and /invite/{token}. /t/{slug} addresses keep working
// everywhere.

/** The studio the tenant app serves where the address names none: VITE_DEFAULT_TENANT_SLUG, or the default tenant. */
export const DEFAULT_TENANT_SLUG: string = import.meta.env.VITE_DEFAULT_TENANT_SLUG || 'studio';

const TENANT_ADDRESS = /^\/t\/([a-z0-9][a-z0-9-]*)(?=\/|$)/;
const PLATFORM_ADDRESS = /^\/platform(?=\/|$)/;
const JOIN_ADDRESS = /^\/t\/[^/]+\/join\/?$/;

/** The studio the host serves, once the API has named it; null on the app's own hosts. */
let hostStudio: string | null = null;

/** The hosts that serve the landing page and the console (VITE_APP_HOSTS); empty when studios have no hosts of their own. */
function appHosts(): string[] {
  return (import.meta.env.VITE_APP_HOSTS ?? '').split(',').map((host: string) => host.trim().toLowerCase()).filter(Boolean);
}

/** True when the app must ask the API which studio this host serves before it shows anything. */
export function needsHostLookup(): boolean {
  const hosts = appHosts();
  return hosts.length > 0 && hostStudio === null && !TENANT_ADDRESS.test(window.location.pathname) && !hosts.includes(window.location.hostname);
}

/** Records the studio the API named for this host. */
export function setHostStudio(slug: string | null): void {
  hostStudio = slug;
}

/** True when the studio comes from the host rather than a /t/{slug} address. */
const atStudioHost = (): boolean => hostStudio !== null && !TENANT_ADDRESS.test(window.location.pathname);

/** The start of every address of the current studio: /t/{slug}, or nothing at the studio's own host. */
function studioBase(): string {
  return atStudioHost() ? '' : `/t/${tenantSlug()}`;
}

/** The slug the current address names, or the default studio's when it names none. */
export function tenantSlug(): string {
  return TENANT_ADDRESS.exec(window.location.pathname)?.[1] ?? hostStudio ?? DEFAULT_TENANT_SLUG;
}

/** True at /t/{slug}/join, or /join at the studio's own host. */
export function isJoinAddress(): boolean {
  const { pathname } = window.location;
  return atStudioHost() ? /^\/join\/?$/.test(pathname) : JOIN_ADDRESS.test(pathname);
}

/** The three entry areas of the UI. */
export type EntryArea = 'studio' | 'platform' | 'landing';

export function entryArea(): EntryArea {
  const { pathname } = window.location;
  if (atStudioHost()) return 'studio';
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
  window.history.replaceState(null, '', `${studioBase()}${open ? '/join' : ''}` || '/');
}

const INVITE_ADDRESS = /^\/t\/[^/]+\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;
const HOST_INVITE_ADDRESS = /^\/invite\/([A-Za-z0-9_-]{1,100})\/?$/;

/** The token of an invitation link, /t/{slug}/invite/{token} (or /invite/{token} at the studio's host), or null. */
export function inviteToken(): string | null {
  return (atStudioHost() ? HOST_INVITE_ADDRESS : INVITE_ADDRESS).exec(window.location.pathname)?.[1] ?? null;
}

/** Leaves an invitation link for the studio's home address, so the token is not kept in the address bar. */
export function leaveInviteAddress(): void {
  window.history.replaceState(null, '', studioBase() || '/');
}
