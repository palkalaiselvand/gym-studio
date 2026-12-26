import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { enrollmentBody, signInAdmin } from '../helpers/fixtures.js';
import { freePort, startServer, type TestServer } from '../helpers/server.js';

/** A failed sign-in as nginx would forward it: the last X-Forwarded-For entry is the address nginx saw. */
async function failedSignIn(server: TestServer, forwardedFor: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/public/t/studio/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor },
    body: JSON.stringify({ email: 'nobody@suite.test', password: 'wrong-password-123' })
  });
  return response.status;
}

describe('configured deployment settings', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer({
      STUDIO_ID: 'suite-studio',
      APP_VERSION: '9.9.9-suite',
      UI_ORIGINS: 'https://app.suite.test, https://admin.suite.test',
      TRUST_PROXY_HOPS: '1'
    });
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('assigns new accounts to STUDIO_ID', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody());
    expect(response.status).toBe(201);
    expect(response.body.data.user.studioId).toBe('suite-studio');
  });

  it('reports APP_VERSION in diagnostics and exports', async () => {
    const admin = await signInAdmin(server);
    expect((await admin.get('/api/support/diagnostics')).body.data.applicationVersion).toBe('9.9.9-suite');
    expect((await admin.get('/api/support/export')).body.applicationVersion).toBe('9.9.9-suite');
  });

  it('allows credentialed CORS requests only from UI_ORIGINS', async () => {
    const allowed = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'https://admin.suite.test' } });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://admin.suite.test');
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

    const denied = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'https://evil.example' } });
    expect(denied.status).toBe(200);
    expect((await denied.json()).status).toBe('online');
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    expect(denied.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('answers a preflight with CORS headers only for UI_ORIGINS', async () => {
    const preflight = (origin: string) => fetch(`${server.baseUrl}/api/public/t/studio/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
    });
    const allowed = await preflight('https://app.suite.test');
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.suite.test');

    const denied = await preflight('https://evil.example');
    expect(denied.status).toBeLessThan(500);
    for (const name of ['origin', 'credentials', 'methods', 'headers']) {
      expect(denied.headers.get(`access-control-allow-${name}`), name).toBeNull();
    }
  });

  it('locks out one visitor behind the proxy, not everyone, and ignores addresses the visitor adds', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(await failedSignIn(server, '203.0.113.10')).toBe(401);
    }
    expect(await failedSignIn(server, '203.0.113.10')).toBe(429);
    expect(await failedSignIn(server, '198.51.100.7, 203.0.113.10')).toBe(429);
    expect(await failedSignIn(server, '203.0.113.11')).toBe(401);
  });
});

describe('default settings', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('allows the local Vite dev origins by default', async () => {
    const response = await fetch(`${server.baseUrl}/api/health`, { headers: { Origin: 'http://localhost:5173' } });
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
  });

  it('allows requests without an Origin header (same-origin and non-browser clients)', async () => {
    const response = await fetch(`${server.baseUrl}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('does not let a visitor escape the sign-in lockout with a made-up X-Forwarded-For', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(await failedSignIn(server, `203.0.113.${attempt}`)).toBe(401);
    }
    expect(await failedSignIn(server, '203.0.113.200')).toBe(429);
  });
});

describe('startup', () => {
  it('refuses to start when its port is in use', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => { other.listen(0, resolve); });
    const { port } = other.address() as AddressInfo;
    try {
      await expect(startServer({ PORT: String(port) })).rejects.toThrow(/API exited during startup[\s\S]*Failed to listen on port/);
    } finally {
      other.close();
    }
  });

  it('refuses to start with an incomplete admin bootstrap configuration', async () => {
    await expect(startServer({ ADMIN_PASSWORD: '' })).rejects.toThrow(/API exited during startup[\s\S]*Set both ADMIN_EMAIL and ADMIN_PASSWORD/);
  });

  it('refuses to start when TRUST_PROXY_HOPS is not a number of proxies', async () => {
    await expect(startServer({ TRUST_PROXY_HOPS: 'true' })).rejects.toThrow(/API exited during startup[\s\S]*Set TRUST_PROXY_HOPS to the number of reverse proxies/);
  });

  it('refuses to start when the database cannot be reached', async () => {
    const DATABASE_URL = `postgresql://gym@127.0.0.1:${await freePort()}/gym`;
    await expect(startServer({ DATABASE_URL })).rejects.toThrow(/API exited during startup[\s\S]*ECONNREFUSED[\s\S]*Failed to start server/);
  });

  it('lists every wrong setting at once', async () => {
    await expect(startServer({ UI_ORIGINS: '*', NODE_ENV: 'prod' }))
      .rejects.toThrow(/The configuration is not valid:[\s\S]*- NODE_ENV must be [\s\S]*- UI_ORIGINS must list origins/);
  });

  it('refuses to start without a database', async () => {
    await expect(startServer({ DATABASE_URL: ' ' })).rejects.toThrow(/API exited during startup[\s\S]*Set DATABASE_URL to the PostgreSQL database/);
  });
});
