// The deployment's settings (environment variables, see .env.example), checked together at startup, so a wrong
// one stops the API with a message that names it instead of failing a request later. Messages never repeat a
// value: DATABASE_URL and the passwords are secrets.
import { z } from 'zod';

type Environment = Readonly<Record<string, string | undefined>>;

export const SEED_PROFILES = ['dev', 'demo'] as const;
export type SeedProfile = (typeof SEED_PROFILES)[number];

export interface BootstrapAdmin {
  email: string;
  password: string;
}

export interface Config {
  port: number;
  /** The origins whose pages may call the API from a browser (CORS). */
  uiOrigins: ReadonlySet<string>;
  /**
   * How many reverse proxies stand between visitors and the API: 1 for nginx alone, 2 for nginx behind a
   * TLS proxy. Express then takes a visitor's address, which sign-in throttling counts by, from
   * X-Forwarded-For. With the default of 0 it ignores that header, because a visitor who reaches the API
   * directly could write any address into it.
   */
  trustProxyHops: number;
  databaseUrl: string;
  databaseSchema: string;
  /**
   * Whether the API applies schema migrations at startup (6.6, #42). A deployment that runs them as a release step
   * (`npm run migrate`) sets RUN_MIGRATIONS=false; the API then refuses to start on a schema that is behind.
   */
  runMigrations: boolean;
  /** Whether the API runs the scheduled jobs. A deployment with a worker (`npm run worker`) sets RUN_SCHEDULED_JOBS=false. */
  runScheduledJobs: boolean;
}

/** The seed set in database/seeds/<profile>/; unset means demo. */
export function readSeedProfile(env: Environment): SeedProfile {
  const parsed = z.enum(SEED_PROFILES).safeParse(env.SEED_PROFILE?.trim() || 'demo');
  if (!parsed.success) throw new Error(`SEED_PROFILE must be one of: ${SEED_PROFILES.join(', ')}`);
  return parsed.data;
}

function readBootstrapAccount(env: Environment, prefix: 'ADMIN' | 'PLATFORM_ADMIN', account: string): BootstrapAdmin | null {
  const [emailName, passwordName] = [`${prefix}_EMAIL`, `${prefix}_PASSWORD`];
  const email = env[emailName]?.trim().toLowerCase();
  const password = env[passwordName];
  if (!email && !password) return null;
  if (!email || !password) throw new Error(`Set both ${emailName} and ${passwordName} to bootstrap the first ${account} account`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error(`${emailName} must be an email address`);
  if (password.length < 12) throw new Error(`${passwordName} must contain at least 12 characters`);
  if (password.length > 128) throw new Error(`${passwordName} must contain at most 128 characters`);
  return { email, password };
}

/** The first administrator of the default tenant to create, or null when none is configured. */
export const readBootstrapAdmin = (env: Environment) => readBootstrapAccount(env, 'ADMIN', 'admin');

/** The platform administrator to create when there is no platform account yet, or null when none is configured. */
export const readBootstrapPlatformAdmin = (env: Environment) => readBootstrapAccount(env, 'PLATFORM_ADMIN', 'platform admin');

const SECRETS_KEY_MESSAGE = 'PAYMENT_SECRETS_KEY must be 32 random bytes in base64, such as the output of: openssl rand -base64 32';

/**
 * The key that encrypts each studio's payment keys at rest, or null when online payments are not set up on this
 * server. Keep it apart from the database: whoever has both can read the studios' Razorpay secrets.
 */
export function readPaymentSecretsKey(env: Environment): Buffer | null {
  const text = env.PAYMENT_SECRETS_KEY?.trim();
  if (!text) return null;
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) throw new Error(SECRETS_KEY_MESSAGE);
  return key;
}

/** How the studios' messages go out (#77). Each channel is off unless its transport is set. */
export interface MessagingConfig {
  /** smtp sends through SMTP_URL; log writes a line per message instead of sending, for trying it out. */
  email: { transport: 'smtp'; url: string; from: string } | { transport: 'log'; from: string } | null;
  /** webhook posts {to, text} to the SMS gateway's address; log writes a line per message instead. */
  sms: { transport: 'webhook'; url: string; token: string | null } | { transport: 'log' } | null;
  /** The address of the app in links, such as invitations; the first of UI_ORIGINS when unset. */
  appUrl: string | null;
}

const EMAIL_FROM = /^(?:[^<>\r\n]{1,100} <[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/;

/** The messaging settings; throws on the first one that is not valid. */
export function readMessaging(env: Environment): MessagingConfig {
  const emailTransport = env.EMAIL_TRANSPORT?.trim() ?? '';
  const smsTransport = env.SMS_TRANSPORT?.trim() ?? '';
  const from = env.EMAIL_FROM?.trim() ?? '';
  const smtpUrl = env.SMTP_URL?.trim() ?? '';
  const smsUrl = env.SMS_WEBHOOK_URL?.trim() ?? '';
  const appUrl = env.APP_URL?.trim() ?? '';
  if (!['', 'smtp', 'log'].includes(emailTransport)) throw new Error('EMAIL_TRANSPORT must be smtp, log, or empty (email off)');
  if (!['', 'webhook', 'log'].includes(smsTransport)) throw new Error('SMS_TRANSPORT must be webhook, log, or empty (SMS off)');
  if (emailTransport && !EMAIL_FROM.test(from)) throw new Error('Set EMAIL_FROM to the sender, such as Gym Studio <no-reply@example.com>');
  if (emailTransport === 'smtp' && !hasProtocol(smtpUrl, ['smtp:', 'smtps:'])) {
    throw new Error('Set SMTP_URL to the mail server, such as smtps://user:password@smtp.example.com:465');
  }
  if (smsTransport === 'webhook' && !hasProtocol(smsUrl, ['https:'])) throw new Error('Set SMS_WEBHOOK_URL to the https address of your SMS gateway');
  if (appUrl && !isOrigin(appUrl)) throw new Error('APP_URL must be the address of the app, such as https://app.example.com (no path)');
  return {
    email: emailTransport === 'smtp' ? { transport: 'smtp', url: smtpUrl, from } : emailTransport === 'log' ? { transport: 'log', from } : null,
    sms: smsTransport === 'webhook' ? { transport: 'webhook', url: smsUrl, token: env.SMS_WEBHOOK_TOKEN?.trim() || null } : smsTransport === 'log' ? { transport: 'log' } : null,
    appUrl: appUrl ? new URL(appUrl).origin : null
  };
}

/** How studios are reached beyond /t/{slug} (#78). Each is off unless set. */
export interface DomainsConfig {
  /** Studios answer at {slug}.{platformDomain}. */
  platformDomain: string | null;
  /** The host a studio's own domain points to (a CNAME record); custom domains are off without it. */
  customDomainTarget: string | null;
}

/** A DNS name of two or more labels, in lower case: letters, digits, and inner hyphens; no IP addresses. */
export const HOST_NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The domain settings; throws on the first one that is not valid. */
export function readDomains(env: Environment): DomainsConfig {
  const platformDomain = env.PLATFORM_DOMAIN?.trim().toLowerCase() ?? '';
  const target = env.CUSTOM_DOMAIN_TARGET?.trim().toLowerCase() ?? '';
  if (platformDomain && !HOST_NAME.test(platformDomain)) throw new Error('PLATFORM_DOMAIN must be a domain name, such as gymstudio.example.com');
  if (target && !HOST_NAME.test(target)) throw new Error('CUSTOM_DOMAIN_TARGET must be a host name, such as studios.gymstudio.example.com');
  return { platformDomain: platformDomain || null, customDomainTarget: target || null };
}

/** Apple Wallet and Google Wallet passes (#84). Each is off until all of its credentials are set. */
export interface WalletConfig {
  apple: { passTypeId: string; teamId: string; certificate: string; privateKey: string; keyPassword: string | null; wwdrCertificate: string } | null;
  google: { issuerId: string; serviceAccountEmail: string; privateKey: string } | null;
}

/** PEM text from an environment variable, which may write its line breaks as \n. */
const pem = (value: string | undefined): string => (value ?? '').replace(/\\n/g, '\n').trim();
const isPem = (text: string, label: string): boolean => text.includes(`-----BEGIN ${label}`) && text.includes(`-----END ${label}`);

/** The wallet settings; throws on the first that is missing or not valid while others of its wallet are set. */
export function readWallet(env: Environment): WalletConfig {
  const apple = {
    passTypeId: env.APPLE_PASS_TYPE_ID?.trim() ?? '', teamId: env.APPLE_TEAM_ID?.trim() ?? '', certificate: pem(env.APPLE_PASS_CERTIFICATE),
    privateKey: pem(env.APPLE_PASS_PRIVATE_KEY), keyPassword: env.APPLE_PASS_KEY_PASSWORD || null, wwdrCertificate: pem(env.APPLE_WWDR_CERTIFICATE)
  };
  const google = { issuerId: env.GOOGLE_WALLET_ISSUER_ID?.trim() ?? '', serviceAccountEmail: env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim() ?? '', privateKey: pem(env.GOOGLE_WALLET_PRIVATE_KEY) };
  const appleSet = [apple.passTypeId, apple.teamId, apple.certificate, apple.privateKey, apple.wwdrCertificate].some(Boolean);
  if (appleSet) {
    if (!/^pass\.[A-Za-z0-9.-]+$/.test(apple.passTypeId)) throw new Error('APPLE_PASS_TYPE_ID must be your pass type identifier, such as pass.com.example.gym');
    if (!/^[A-Z0-9]{10}$/.test(apple.teamId)) throw new Error('APPLE_TEAM_ID must be your 10-character Apple team ID');
    if (!isPem(apple.certificate, 'CERTIFICATE')) throw new Error('APPLE_PASS_CERTIFICATE must be the pass certificate in PEM form');
    if (!isPem(apple.privateKey, '')) throw new Error('APPLE_PASS_PRIVATE_KEY must be the pass certificate\'s private key in PEM form');
    if (!isPem(apple.wwdrCertificate, 'CERTIFICATE')) throw new Error('APPLE_WWDR_CERTIFICATE must be Apple\'s WWDR certificate in PEM form');
  }
  const googleSet = [google.issuerId, google.serviceAccountEmail, google.privateKey].some(Boolean);
  if (googleSet) {
    if (!/^\d{6,25}$/.test(google.issuerId)) throw new Error('GOOGLE_WALLET_ISSUER_ID must be your Google Wallet issuer ID (digits)');
    if (!/^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(google.serviceAccountEmail)) {
      throw new Error('GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL must be a service account address ending in .iam.gserviceaccount.com');
    }
    if (!isPem(google.privateKey, 'PRIVATE KEY')) throw new Error('GOOGLE_WALLET_PRIVATE_KEY must be the service account\'s private key in PEM form');
  }
  return { apple: appleSet ? apple : null, google: googleSet ? google : null };
}

function hasProtocol(value: string, protocols: readonly string[]): boolean {
  return URL.canParse(value) && protocols.includes(new URL(value).protocol);
}
/** True for an address that names only a scheme, a host, and maybe a port. */
const isOrigin = (value: string): boolean => hasProtocol(value, ['http:', 'https:']) && new URL(value).href === `${new URL(value).origin}/`;

/** An optional setting: blank counts as unset, and `fallback` stands in for it. */
const setting = (fallback: string) => z.string().optional().transform((value) => value?.trim() || fallback);
const PORT_MESSAGE = 'PORT must be a port number (1 to 65535)';
const perMinute = (name: string, fallback: string) => setting(fallback).pipe(z.string().regex(/^\d{1,6}$/, `${name} must be a number of requests (1 to 999999)`)
  .transform(Number).refine((count) => count >= 1, `${name} must be a number of requests (1 to 999999)`));
const flag = (name: string) => setting('true').pipe(z.enum(['true', 'false'], `${name} must be true or false`)).transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: setting('development').pipe(z.enum(['development', 'test', 'production'], 'NODE_ENV must be development, test, or production')),
  PORT: setting('5000').pipe(z.string().regex(/^\d{1,5}$/, PORT_MESSAGE).transform(Number).refine((port) => port >= 1 && port <= 65_535, PORT_MESSAGE)),
  UI_ORIGINS: setting('http://localhost:5173,http://127.0.0.1:5173')
    .transform((value) => value.split(',').map((origin) => origin.trim()).filter(Boolean))
    .refine((origins) => origins.every(isOrigin), 'UI_ORIGINS must list origins separated by commas, such as https://app.example.com (no path)'),
  TRUST_PROXY_HOPS: setting('0').pipe(z.string().regex(/^\d$/, 'Set TRUST_PROXY_HOPS to the number of reverse proxies in front of the API (0 to 9)')),
  DATABASE_URL: setting('').refine((value) => value !== '', {
    message: 'Set DATABASE_URL to the PostgreSQL database the API uses (see api/.env.example)', abort: true
  }).refine((value) => hasProtocol(value, ['postgres:', 'postgresql:']), 'DATABASE_URL must be a PostgreSQL address, such as postgresql://user:password@host:5432/database'),
  DATABASE_SCHEMA: setting('public').pipe(z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'DATABASE_SCHEMA must be a lower-case name of letters, digits, and underscores')),
  TENANT_RETENTION_DAYS: setting('30').pipe(z.string().regex(/^\d{1,4}$/, 'TENANT_RETENTION_DAYS must be a number of days (1 to 3650)').transform(Number).refine((days) => days >= 1 && days <= 3650, 'TENANT_RETENTION_DAYS must be a number of days (1 to 3650)')),
  TENANT_REQUESTS_PER_MINUTE: perMinute('TENANT_REQUESTS_PER_MINUTE', '1200'),
  PUBLIC_REQUESTS_PER_MINUTE: perMinute('PUBLIC_REQUESTS_PER_MINUTE', '300'),
  RUN_MIGRATIONS: flag('RUN_MIGRATIONS'),
  RUN_SCHEDULED_JOBS: flag('RUN_SCHEDULED_JOBS'),
  STUDIO_ID: setting('apex-main').pipe(z.string().regex(/^[\w-]{1,64}$/, 'STUDIO_ID must be up to 64 letters, digits, hyphens, and underscores'))
});

function problem(check: () => unknown): string[] {
  try {
    check();
    return [];
  } catch (error) {
    return [(error as Error).message];
  }
}

/** Reads and checks every setting. Throws one error that lists everything wrong. */
export function loadConfig(env: Environment): Config {
  const parsed = schema.safeParse(env);
  const problems = [
    ...(parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)),
    ...problem(() => readBootstrapAdmin(env)),
    ...problem(() => readBootstrapPlatformAdmin(env)),
    ...problem(() => readSeedProfile(env)),
    ...problem(() => readPaymentSecretsKey(env)),
    ...problem(() => readMessaging(env)),
    ...problem(() => readDomains(env)),
    ...problem(() => readWallet(env))
  ];
  if (problems.length > 0) {
    throw new Error(`The configuration is not valid:\n${problems.map((line) => `  - ${line}`).join('\n')}`);
  }
  const { PORT, UI_ORIGINS, TRUST_PROXY_HOPS, DATABASE_URL, DATABASE_SCHEMA, RUN_MIGRATIONS, RUN_SCHEDULED_JOBS } = parsed.data!;
  return {
    port: PORT,
    // As a browser sends them: lower case, without a default port or a slash at the end.
    uiOrigins: new Set(UI_ORIGINS.map((origin) => new URL(origin).origin)),
    trustProxyHops: Number(TRUST_PROXY_HOPS),
    databaseUrl: DATABASE_URL,
    databaseSchema: DATABASE_SCHEMA,
    runMigrations: RUN_MIGRATIONS,
    runScheduledJobs: RUN_SCHEDULED_JOBS
  };
}
