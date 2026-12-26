// The startup check of the environment variables (src/config.ts).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const DATABASE_URL = 'postgresql://gym:secret-password@db.example.test:5432/gym';
const load = (env: Record<string, string> = {}) => loadConfig({ DATABASE_URL, ...env });

describe('loadConfig', () => {
  it('needs only DATABASE_URL, and treats blank settings as unset', () => {
    const defaults = {
      port: 5000,
      uiOrigins: new Set(['http://localhost:5173', 'http://127.0.0.1:5173']),
      trustProxyHops: 0,
      databaseUrl: DATABASE_URL,
      databaseSchema: 'public',
      runMigrations: true,
      runScheduledJobs: true
    };
    expect(load()).toEqual(defaults);
    expect(load({
      PORT: '', NODE_ENV: ' ', UI_ORIGINS: '', TRUST_PROXY_HOPS: '', DATABASE_SCHEMA: ' ', STUDIO_ID: '', SEED_PROFILE: '',
      ADMIN_EMAIL: '', ADMIN_PASSWORD: '', PLATFORM_ADMIN_EMAIL: '', PLATFORM_ADMIN_PASSWORD: '', RUN_MIGRATIONS: '', RUN_SCHEDULED_JOBS: ' '
    })).toEqual(defaults);
  });

  it('compares UI_ORIGINS in the form browsers send', () => {
    expect(load({ UI_ORIGINS: 'https://App.example.test/,http://localhost:80' }).uiOrigins).toEqual(new Set(['https://app.example.test', 'http://localhost']));
  });

  it('reads every setting', () => {
    expect(load({
      PORT: ' 8080 ', NODE_ENV: 'production', UI_ORIGINS: 'https://app.example.test, http://10.0.0.5:8443,', TRUST_PROXY_HOPS: '2',
      DATABASE_URL: ' postgres://gym@localhost/gym ', DATABASE_SCHEMA: 'gym_2', STUDIO_ID: 'north-loop', SEED_PROFILE: 'dev',
      ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'x'.repeat(128), RUN_MIGRATIONS: 'false', RUN_SCHEDULED_JOBS: 'false'
    })).toEqual({
      port: 8080,
      uiOrigins: new Set(['https://app.example.test', 'http://10.0.0.5:8443']),
      trustProxyHops: 2,
      databaseUrl: 'postgres://gym@localhost/gym',
      databaseSchema: 'gym_2',
      runMigrations: false,
      runScheduledJobs: false
    });
  });

  it.each([
    ['PORT', 'http', 'PORT must be a port number (1 to 65535)'],
    ['PORT', '0', 'PORT must be a port number (1 to 65535)'],
    ['RUN_MIGRATIONS', 'no', 'RUN_MIGRATIONS must be true or false'],
    ['TENANT_REQUESTS_PER_MINUTE', '0', 'TENANT_REQUESTS_PER_MINUTE must be a number of requests (1 to 999999)'],
    ['PUBLIC_REQUESTS_PER_MINUTE', 'lots', 'PUBLIC_REQUESTS_PER_MINUTE must be a number of requests (1 to 999999)'],
    ['RUN_SCHEDULED_JOBS', 'yes', 'RUN_SCHEDULED_JOBS must be true or false'],
    ['PORT', '65536', 'PORT must be a port number (1 to 65535)'],
    ['NODE_ENV', 'prod', 'NODE_ENV must be development, test, or production'],
    ['UI_ORIGINS', '*', 'UI_ORIGINS must list origins'],
    ['UI_ORIGINS', 'https://app.example.test/login', 'UI_ORIGINS must list origins'],
    ['UI_ORIGINS', 'https://user:secret@app.example.test', 'UI_ORIGINS must list origins'],
    ['UI_ORIGINS', 'https://app.example.test,ftp://files.example.test', 'UI_ORIGINS must list origins'],
    ['TRUST_PROXY_HOPS', '-1', 'Set TRUST_PROXY_HOPS to the number of reverse proxies'],
    ['DATABASE_URL', ' ', 'Set DATABASE_URL to the PostgreSQL database the API uses'],
    ['DATABASE_URL', 'secret-not-a-url', 'DATABASE_URL must be a PostgreSQL address'],
    ['DATABASE_URL', 'mysql://root:secret@localhost/gym', 'DATABASE_URL must be a PostgreSQL address'],
    ['DATABASE_SCHEMA', 'Public; DROP', 'DATABASE_SCHEMA must be a lower-case name'],
    ['STUDIO_ID', 'two words', 'STUDIO_ID must be up to 64 letters'],
    ['TENANT_RETENTION_DAYS', '0', 'TENANT_RETENTION_DAYS must be a number of days (1 to 3650)'],
    ['TENANT_RETENTION_DAYS', 'a month', 'TENANT_RETENTION_DAYS must be a number of days (1 to 3650)'],
    ['SEED_PROFILE', 'prod', 'SEED_PROFILE must be one of: dev, demo'],
    ['ADMIN_EMAIL', 'admin@example.test', 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['ADMIN_PASSWORD', 'a-long-secret-password', 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['PLATFORM_ADMIN_EMAIL', 'owner@vendor.test', 'Set both PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD'],
    ['PLATFORM_ADMIN_PASSWORD', 'a-long-secret-password', 'Set both PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD']
  ])('refuses %s=%s, without repeating the value of a secret', (name, value, message) => {
    let error: Error | undefined;
    try {
      load({ [name]: value });
    } catch (thrown) {
      error = thrown as Error;
    }
    expect(error?.message).toMatch(/^The configuration is not valid:\n  - [^\n]+$/);
    expect(error?.message).toContain(message);
    expect(error?.message).not.toContain('secret');
  });

  it.each([
    [{ ADMIN_EMAIL: 'admin', ADMIN_PASSWORD: 'suite-admin-password-1' }, 'ADMIN_EMAIL must be an email address'],
    [{ ADMIN_EMAIL: `${'a'.repeat(250)}@example.test`, ADMIN_PASSWORD: 'suite-admin-password-1' }, 'ADMIN_EMAIL must be an email address'],
    [{ ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'short' }, 'ADMIN_PASSWORD must contain at least 12 characters'],
    [{ ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'x'.repeat(129) }, 'ADMIN_PASSWORD must contain at most 128 characters'],
    [{ PLATFORM_ADMIN_EMAIL: 'owner@vendor.test', PLATFORM_ADMIN_PASSWORD: 'short' }, 'PLATFORM_ADMIN_PASSWORD must contain at least 12 characters']
  ])('refuses the first administrator %j', (env, message) => {
    expect(() => load(env as Record<string, string>)).toThrow(message);
  });

  it('lists every problem at once', () => {
    expect(() => loadConfig({ PORT: 'x', SEED_PROFILE: 'x', ADMIN_EMAIL: 'x' })).toThrow([
      'The configuration is not valid:',
      '  - PORT must be a port number (1 to 65535)',
      '  - Set DATABASE_URL to the PostgreSQL database the API uses (see api/.env.example)',
      '  - Set both ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the first admin account',
      '  - SEED_PROFILE must be one of: dev, demo'
    ].join('\n'));
  });
});
