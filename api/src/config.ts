// Startup configuration checks (#66): every setting the API reads is checked once, before it connects to
// anything, and every problem is reported together, so a misconfigured deployment fails fast and says why.
import { SCHEMA_NAME } from './infrastructure/persistence/postgres/index.js';

const SEED_PROFILES = ['dev', 'demo'];
const NODE_ENVS = ['development', 'test', 'production'];

function isUrl(value: string, protocols: readonly string[]): URL | null {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** The problems with the API's configuration in `env`, one sentence each; empty when it can start. */
export function configurationProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  const value = (name: string): string | undefined => env[name]?.trim() || undefined;

  const databaseUrl = value('DATABASE_URL');
  if (!databaseUrl) {
    problems.push('Set DATABASE_URL to the PostgreSQL database the API uses (see api/.env.example)');
  } else if (!isUrl(databaseUrl, ['postgres:', 'postgresql:'])) {
    problems.push('DATABASE_URL must be a postgres:// or postgresql:// connection URL');
  }

  const schema = value('DATABASE_SCHEMA');
  if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
    problems.push('DATABASE_SCHEMA must be a plain lower-case schema name (letters, digits, and underscores)');
  }

  const port = value('PORT');
  if (port !== undefined && !(/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    problems.push('PORT must be a port number from 1 to 65535');
  }

  const hops = value('TRUST_PROXY_HOPS');
  if (hops !== undefined && !/^\d$/.test(hops)) {
    problems.push('Set TRUST_PROXY_HOPS to the number of reverse proxies in front of the API (0 to 9)');
  }

  const origins = env.UI_ORIGINS;
  if (origins !== undefined) {
    const bad = origins.split(',').map((origin) => origin.trim()).filter(Boolean).filter((origin) => {
      const url = isUrl(origin, ['http:', 'https:']);
      return !url || url.origin !== origin;
    });
    if (bad.length > 0) {
      problems.push(`UI_ORIGINS must list origins such as https://app.example.com, with no path; check: ${bad.join(', ')}`);
    }
  }

  const seedProfile = value('SEED_PROFILE');
  if (seedProfile !== undefined && !SEED_PROFILES.includes(seedProfile)) {
    problems.push(`SEED_PROFILE must be one of: ${SEED_PROFILES.join(', ')}`);
  }

  const nodeEnv = value('NODE_ENV');
  if (nodeEnv !== undefined && !NODE_ENVS.includes(nodeEnv)) {
    problems.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}`);
  }

  const adminEmail = value('ADMIN_EMAIL');
  const adminPassword = env.ADMIN_PASSWORD || undefined;
  if ((adminEmail === undefined) !== (adminPassword === undefined)) {
    problems.push('Set both ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the first admin account');
  } else if (adminEmail !== undefined && adminPassword !== undefined) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) problems.push('ADMIN_EMAIL must be an email address');
    if (adminPassword.length < 12) problems.push('ADMIN_PASSWORD must contain at least 12 characters');
  }

  return problems;
}

/** Throws one error listing every configuration problem, if there are any. */
export function assertValidConfiguration(env: NodeJS.ProcessEnv): void {
  const problems = configurationProblems(env);
  if (problems.length > 0) {
    throw new Error(`The API configuration has ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}:\n- ${problems.join('\n- ')}`);
  }
}
