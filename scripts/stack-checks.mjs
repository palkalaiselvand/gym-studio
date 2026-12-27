#!/usr/bin/env node
// Smoke and regression checks against a running stack (#64): the built images from compose.local.yaml in
// CI, or any API you point it at. Plain HTTP only, no project code, so it tests what was actually built.
//
//   node scripts/stack-checks.mjs smoke      --base-url http://localhost:8080
//   node scripts/stack-checks.mjs regression --base-url http://localhost:8080
//
// --base-url is the UI's address (nginx serves the SPA and proxies /api). With --api-only the address is the
// API itself and the SPA checks are skipped. The admin account comes from ADMIN_EMAIL / ADMIN_PASSWORD
// (default: the local stack's admin@studio.test / local-admin-password). Results go to stdout and, in GitHub
// Actions, to the job summary. The exit code is 1 when any check fails.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const suite = args[0];
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const baseUrl = option('--base-url', 'http://localhost:8080').replace(/\/$/, '');
const apiOnly = args.includes('--api-only');
const slug = option('--slug', 'studio');
const admin = {
  email: process.env.ADMIN_EMAIL || 'admin@studio.test',
  password: process.env.ADMIN_PASSWORD || 'local-admin-password'
};

if (suite !== 'smoke' && suite !== 'regression') {
  console.error('Usage: node scripts/stack-checks.mjs smoke|regression [--base-url URL] [--api-only] [--slug SLUG]');
  process.exit(2);
}

/** A client that keeps its session cookie and CSRF token, like the SPA. */
class Client {
  cookie = null;
  csrf = null;

  async request(method, path, body, { csrf = true } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    if (csrf && this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000)
    });
    for (const cookie of response.headers.getSetCookie()) {
      if (cookie.startsWith('gym_session=')) this.cookie = cookie.split(';')[0];
    }
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON, e.g. the SPA's HTML */ }
    if (json?.data?.csrfToken) this.csrf = json.data.csrfToken;
    return { status: response.status, headers: response.headers, text, json };
  }

  get(path) { return this.request('GET', path); }
  post(path, body, options) { return this.request('POST', path, body ?? {}, options); }
}

const results = [];
async function check(name, run) {
  const started = Date.now();
  try {
    await run();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    console.log(`✗ ${name}\n    ${error instanceof Error ? error.message : error}`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}
const expectStatus = (response, status, what) =>
  expect(response.status === status, `${what}: expected HTTP ${status}, got ${response.status} ${response.text.slice(0, 200)}`);

// The studio's own date: memberships follow its time zone (Asia/Kolkata by default), which is a day ahead of UTC
// from 18:30 to midnight UTC.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const publicPath = (path) => `/api/public/t/${slug}${path}`;

async function signInAdmin() {
  const client = new Client();
  expectStatus(await client.post(publicPath('/auth/login'), admin), 200, 'admin sign-in');
  return client;
}

async function smoke() {
  await check('the API reports healthy, with a request id', async () => {
    const response = await new Client().get('/api/health');
    expectStatus(response, 200, 'GET /api/health');
    expect(response.json?.status === 'online', 'health status is not "online"');
    expect(response.headers.get('x-request-id'), 'no X-Request-Id header');
  });

  if (!apiOnly) {
    await check('the SPA is served at /, at a studio address, and at the platform console', async () => {
      for (const path of ['/', `/t/${slug}`, '/platform']) {
        const response = await new Client().get(path);
        expectStatus(response, 200, `GET ${path}`);
        expect(/<div id="root">/.test(response.text), `GET ${path} is not the SPA's page`);
      }
    });
  }

  await check('a studio address serves its public studio details', async () => {
    const response = await new Client().get(publicPath('/studio'));
    expectStatus(response, 200, `GET ${publicPath('/studio')}`);
    expect(response.json?.success === true && typeof response.json.data?.name === 'string', 'no studio name in the response');
  });

  await check('an unknown studio address answers 404', async () => {
    expectStatus(await new Client().get(`/api/public/t/no-such-studio-${randomUUID().slice(0, 8)}/studio`), 404, 'unknown studio');
  });

  await check('the admin signs in, restores the session, and signs out', async () => {
    const client = await signInAdmin();
    expect(client.cookie && client.csrf, 'sign-in gave no session cookie or CSRF token');
    const me = await client.get('/api/auth/me');
    expectStatus(me, 200, 'GET /api/auth/me');
    expect(me.json?.data?.user?.email === admin.email.toLowerCase(), 'the session is not the admin\'s');
    expectStatus(await client.post('/api/auth/logout'), 200, 'sign-out');
    expectStatus(await client.get('/api/auth/me'), 401, 'session after sign-out');
  });
}

async function regression() {
  const adminClient = await signInAdmin();
  const email = `regression-${randomUUID().slice(0, 8)}@stack.test`;
  const password = 'regression-member-password';
  const member = new Client();
  let memberId;

  await check('a visitor enrolls at the studio address and is signed in as a pending member', async () => {
    const name = `Regression Member ${randomUUID().slice(0, 4)}`;
    const response = await member.post(publicPath('/enrollments'), {
      name, email, phone: '5550001111', planId: 'Gold', startDate: today(), dateOfBirth: '1990-04-12',
      parqResponses: { heartCondition: false, chestPain: false, medicalAdvice: false, boneOrJointCondition: false },
      waiverAccepted: true, contractAccepted: true, signerName: name, password, channel: 'WEB'
    });
    expectStatus(response, 201, 'enrollment');
    memberId = response.json?.data?.memberId;
    expect(memberId && member.cookie, 'enrollment gave no member id or session');
  });

  await check('a pending member cannot book; staff activation after offline payment lets them', async () => {
    const classes = await new Client().get(publicPath('/classes'));
    expectStatus(classes, 200, 'class list');
    // The member answered no to every health question, so any intensity is open to them.
    const open = classes.json.data.find((cls) => cls.spotsLeft > 0);
    expect(open, 'no class with open spots to book');
    expectStatus(await member.post(`/api/classes/${open.id}/book`), 403, 'booking while pending');
    expectStatus(await adminClient.post(`/api/members/${memberId}/activate`, { offlinePaymentConfirmed: true }), 200, 'activation');
    expectStatus(await member.post(`/api/classes/${open.id}/book`), 200, 'booking once active');
    expectStatus(await member.post(`/api/classes/${open.id}/book`), 409, 'booking twice');
    expectStatus(await member.post(`/api/classes/${open.id}/cancel`), 200, 'cancellation');
  });

  await check('a member sees only their own record, never staff data or other members', async () => {
    expectStatus(await member.get('/api/members'), 403, 'member directory as a member');
    const own = await member.get(`/api/members/${memberId}`);
    expectStatus(own, 200, 'own record');
    expect(own.json.data.membership?.notes === undefined, 'a member received the admin notes');
    const others = (await adminClient.get('/api/members')).json.data.filter((m) => m.id !== memberId);
    expect(others.length > 0, 'no other member to test with');
    expectStatus(await member.get(`/api/members/${others[0].id}`), 403, 'another member\'s record');
  });

  await check('visitors and missing CSRF tokens are refused', async () => {
    expectStatus(await new Client().get('/api/members'), 401, 'member directory as a visitor');
    expectStatus(await adminClient.post(`/api/members/${memberId}/check-in`, {}, { csrf: false }), 403, 'write without a CSRF token');
  });

  await check('malformed requests get the JSON error envelope, not a 500', async () => {
    const badId = await adminClient.get('/api/members/%20bad');
    expectStatus(badId, 400, 'malformed id');
    const repeated = await adminClient.get('/api/members?search=a&search=b');
    expectStatus(repeated, 400, 'repeated query parameter');
    const unknown = await new Client().get('/api/no-such-endpoint');
    expectStatus(unknown, 404, 'unknown endpoint');
    expect(unknown.json?.success === false, 'unknown endpoint has no error envelope');
  });

  await check('the member is deleted again, leaving the studio as it was', async () => {
    expectStatus(await adminClient.request('DELETE', `/api/members/${memberId}`), 200, 'delete member');
    expectStatus(await member.get('/api/auth/me'), 401, 'deleted member\'s session');
  });
}

try {
  await (suite === 'smoke' ? smoke() : regression());
} catch (error) {
  results.push({ name: 'setup', ok: false, ms: 0, error: error instanceof Error ? error.message : String(error) });
  console.log(`✗ setup\n    ${error instanceof Error ? error.message : error}`);
}

const failed = results.filter((result) => !result.ok);
const title = suite === 'smoke' ? 'Smoke tests' : 'Regression tests';
console.log(`\n${title}: ${results.length - failed.length} passed, ${failed.length} failed`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((result) => `| ${result.ok ? '✅' : '❌'} | ${result.name} | ${result.ms} ms | ${(result.error ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')} |`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    `## ${title}`, '', `${results.length - failed.length} passed, ${failed.length} failed, against \`${baseUrl}\`.`, '',
    '| | Check | Time | Error |', '| --- | --- | --- | --- |', ...rows, ''
  ].join('\n') + '\n');
}
process.exit(failed.length > 0 ? 1 : 0);
