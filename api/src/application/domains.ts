// Where a studio is reached beyond /t/{slug} (#78, Pillar 8 Epic 8.6): {slug}.{PLATFORM_DOMAIN}, and the studio's
// own domains once a TXT record proves the studio controls them. A reverse proxy in front (Caddy's on-demand TLS
// in the reference deployment) gets each certificate when a host is first visited, after asking tlsAllowed.
import { randomBytes } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { HOST_NAME, readDomains, type DomainsConfig } from '../config.js';
import { HttpError } from '../http/errors.js';
import { repositories, DuplicateKeyError, type TenantDomainRecord, type TenantRecord } from './persistence.js';
import type { StudioAddress, StudioDomain } from '../types.js';

/** How many domains of its own a studio may add. */
export const MAX_STUDIO_DOMAINS = 3;
/** The label in front of a domain where its TXT record goes. */
export const VERIFY_LABEL = '_gym-studio';
/** Subdomains of the platform domain that never name a studio, whatever its slug. */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set(['www', 'api', 'app', 'admin', 'platform', 'console', 'mail', 'static', 'status']);

export const domainsConfig = (): DomainsConfig => readDomains(process.env);

/** The DNS lookups (tests replace them). */
export const dnsRecords = {
  txt: (name: string): Promise<string[][]> => dns.resolveTxt(name)
};

/** A host or domain as typed or sent: lower case, without a port or a final dot. */
export function normalizeHost(text: string): string {
  return text.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

export const verificationName = (domain: string): string => `${VERIFY_LABEL}.${domain}`;
export const verificationValue = (token: string): string => `gym-studio-verify=${token}`;

/** The hosts of the app itself (UI_ORIGINS and APP_URL), which no studio can claim. */
function appHosts(): Set<string> {
  const origins = [...(process.env.UI_ORIGINS ?? '').split(','), process.env.APP_URL ?? ''];
  return new Set(origins.map((origin) => origin.trim()).filter((origin) => URL.canParse(origin)).map((origin) => new URL(origin).hostname));
}

/** Why a studio cannot add the domain, or null when it can. */
export function domainProblem(domain: string, config: DomainsConfig): string | null {
  if (!HOST_NAME.test(domain)) return 'Enter a domain name, such as members.yourstudio.in';
  const { platformDomain, customDomainTarget } = config;
  if (platformDomain && (domain === platformDomain || domain.endsWith(`.${platformDomain}`))) {
    return `Use a domain of your own: every studio already has an address under ${platformDomain}`;
  }
  if (domain === customDomainTarget || appHosts().has(domain)) return 'That is the address of Gym Studio itself, not a domain of your own';
  return null;
}

export function toStudioDomain(record: TenantDomainRecord): StudioDomain {
  return {
    domain: record.domain,
    status: record.status,
    verificationName: verificationName(record.domain),
    verificationValue: verificationValue(record.token),
    createdAt: record.createdAt,
    verifiedAt: record.verifiedAt,
    lastCheckedAt: record.lastCheckedAt,
    lastError: record.lastError
  };
}

/** Where the studio's app can be reached, and its own domains. */
export async function studioAddress(tenant: TenantRecord): Promise<StudioAddress> {
  const { platformDomain, customDomainTarget } = domainsConfig();
  return {
    path: `/t/${tenant.slug}`,
    subdomain: platformDomain ? `https://${tenant.slug}.${platformDomain}` : null,
    customDomainTarget,
    domains: (await repositories().domains.listForTenant(tenant.id)).map(toStudioDomain)
  };
}

/** Adds a domain to the studio, waiting for its TXT record. */
export async function addDomain(tenant: TenantRecord, typed: string, now: Date): Promise<TenantDomainRecord> {
  const config = domainsConfig();
  if (!config.customDomainTarget) throw new HttpError(409, 'Studio domains are not set up on this server yet. Ask the Gym Studio team.');
  const domain = normalizeHost(typed);
  const problem = domainProblem(domain, config);
  if (problem) throw new HttpError(400, problem);
  const repos = repositories();
  const existing = await repos.domains.findByDomain(domain);
  if (existing) throw new HttpError(409, existing.tenantId === tenant.id ? 'This studio has already added that domain' : 'Another studio already uses that domain');
  if ((await repos.domains.listForTenant(tenant.id)).length >= MAX_STUDIO_DOMAINS) {
    throw new HttpError(409, `A studio can have up to ${MAX_STUDIO_DOMAINS} domains of its own. Remove one first.`);
  }
  const record: TenantDomainRecord = {
    domain, tenantId: tenant.id, token: randomBytes(18).toString('base64url'), status: 'pending',
    createdAt: now.toISOString(), verifiedAt: null, lastCheckedAt: null, lastError: null
  };
  try {
    await repos.domains.insert(record);
  } catch (error) {
    // Another request added it since the check above.
    if (error instanceof DuplicateKeyError) throw new HttpError(409, 'Another studio already uses that domain');
    throw error;
  }
  return record;
}

const MISSING = new Set(['ENOTFOUND', 'ENODATA', 'ENONAME', 'NXDOMAIN']);

/** Looks for the domain's TXT record and saves what was found. Once verified, a domain stays verified. */
export async function verifyDomain(record: TenantDomainRecord, now: Date): Promise<TenantDomainRecord> {
  if (record.status === 'verified') return record;
  const name = verificationName(record.domain);
  const value = verificationValue(record.token);
  let error: string | null;
  try {
    const found = (await dnsRecords.txt(name)).map((parts) => parts.join('').trim());
    error = found.includes(value) ? null
      : found.length > 0 ? `The TXT record at ${name} does not match. Set its value to ${value}`
        : `No TXT record was found at ${name} yet`;
  } catch (failure) {
    const code = (failure as NodeJS.ErrnoException).code;
    error = code && MISSING.has(code)
      ? `No TXT record was found at ${name} yet`
      : `The domain's DNS could not be checked (${code ?? 'no answer'}). Try again in a few minutes.`;
  }
  const checkedAt = now.toISOString();
  const updated: TenantDomainRecord = error
    ? { ...record, lastCheckedAt: checkedAt, lastError: error }
    : { ...record, status: 'verified', verifiedAt: checkedAt, lastCheckedAt: checkedAt, lastError: null };
  await repositories().domains.save(updated);
  return updated;
}

/** The studio a host serves: one of its subdomains, or a verified domain of its own. Null for any other host. */
export async function studioForHost(host: string): Promise<TenantRecord | null> {
  const name = normalizeHost(host);
  if (!HOST_NAME.test(name)) return null;
  const repos = repositories();
  const { platformDomain } = domainsConfig();
  let tenant: TenantRecord | null = null;
  if (platformDomain && name.endsWith(`.${platformDomain}`)) {
    const label = name.slice(0, -platformDomain.length - 1);
    if (!label.includes('.') && !RESERVED_SUBDOMAINS.has(label)) tenant = await repos.tenants.findBySlug(label);
  } else {
    const record = await repos.domains.findByDomain(name);
    if (record?.status === 'verified') tenant = await repos.tenants.findById(record.tenantId);
  }
  return tenant && tenant.status !== 'deleted' ? tenant : null;
}

/** Whether the proxy in front may get a certificate for the host: true only for hosts that serve a studio. */
export async function tlsAllowed(host: string): Promise<boolean> {
  return (await studioForHost(host)) !== null;
}

/** The studio's own address for links in its messages: a verified domain, else its subdomain; null when it has neither. */
export async function studioOrigin(tenantId: string, slug: string): Promise<string | null> {
  const verified = (await repositories().domains.listForTenant(tenantId)).find((record) => record.status === 'verified');
  if (verified) return `https://${verified.domain}`;
  const { platformDomain } = domainsConfig();
  return platformDomain ? `https://${slug}.${platformDomain}` : null;
}
