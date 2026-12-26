// Startup configuration checks (src/config.ts), on plain objects: no server, no database.
import { describe, expect, it } from 'vitest';
import { assertValidConfiguration, configurationProblems } from '../../src/config.js';

const valid = {
  DATABASE_URL: 'postgres://user:secret@db.example:5432/gym',
  DATABASE_SCHEMA: 'tenant_data',
  PORT: '5000',
  TRUST_PROXY_HOPS: '1',
  UI_ORIGINS: 'https://app.example.com, http://localhost:5173',
  SEED_PROFILE: 'demo',
  NODE_ENV: 'production',
  ADMIN_EMAIL: 'owner@example.com',
  ADMIN_PASSWORD: 'long-enough-password'
};

describe('configurationProblems', () => {
  it('accepts a complete valid configuration, and one with only DATABASE_URL', () => {
    expect(configurationProblems(valid)).toEqual([]);
    expect(configurationProblems({ DATABASE_URL: 'postgresql://localhost/gym', UI_ORIGINS: ' , ' })).toEqual([]);
  });

  it.each([
    ['no DATABASE_URL', { DATABASE_URL: ' ' }, 'Set DATABASE_URL to the PostgreSQL database'],
    ['a DATABASE_URL that is not a URL', { DATABASE_URL: 'not a url' }, 'DATABASE_URL must be a postgres://'],
    ['a DATABASE_URL for another database', { DATABASE_URL: 'mysql://localhost/gym' }, 'DATABASE_URL must be a postgres://'],
    ['an unsafe schema name', { DATABASE_SCHEMA: 'Public; DROP' }, 'DATABASE_SCHEMA must be a plain lower-case schema name'],
    ['a PORT that is not a number', { PORT: 'http' }, 'PORT must be a port number'],
    ['PORT 0', { PORT: '0' }, 'PORT must be a port number'],
    ['a PORT that is too large', { PORT: '70000' }, 'PORT must be a port number'],
    ['a TRUST_PROXY_HOPS that is not a digit', { TRUST_PROXY_HOPS: 'true' }, 'Set TRUST_PROXY_HOPS'],
    ['a UI origin with a path', { UI_ORIGINS: 'https://app.example.com/login' }, 'UI_ORIGINS must list origins'],
    ['a UI origin that is not a URL', { UI_ORIGINS: 'app.example.com' }, 'check: app.example.com'],
    ['a UI origin with another protocol', { UI_ORIGINS: 'ftp://app.example.com' }, 'UI_ORIGINS must list origins'],
    ['an unknown SEED_PROFILE', { SEED_PROFILE: 'prod' }, 'SEED_PROFILE must be one of: dev, demo'],
    ['an unknown NODE_ENV', { NODE_ENV: 'staging' }, 'NODE_ENV must be one of'],
    ['an admin email without a password', { ADMIN_PASSWORD: '' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['an admin password without an email', { ADMIN_EMAIL: '' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['an admin email that is not an email', { ADMIN_EMAIL: 'owner' }, 'ADMIN_EMAIL must be an email address'],
    ['a short admin password', { ADMIN_PASSWORD: 'short' }, 'ADMIN_PASSWORD must contain at least 12 characters']
  ])('reports %s', (_name, change, message) => {
    const problems = configurationProblems({ ...valid, ...change });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
  });

  it('never repeats the database password', () => {
    expect(configurationProblems({ ...valid, DATABASE_URL: 'mysql://user:secret@db/gym' }).join(' ')).not.toContain('secret');
  });
});

describe('assertValidConfiguration', () => {
  it('passes a valid configuration', () => {
    expect(() => assertValidConfiguration(valid)).not.toThrow();
  });

  it('lists one problem, or all of them', () => {
    expect(() => assertValidConfiguration({ ...valid, PORT: 'x' })).toThrow('The API configuration has a problem:\n- PORT must be');
    expect(() => assertValidConfiguration({ PORT: 'x', NODE_ENV: 'staging' }))
      .toThrow(/has 3 problems:\n- Set DATABASE_URL[\s\S]*\n- PORT must be[\s\S]*\n- NODE_ENV must be/);
  });
});
