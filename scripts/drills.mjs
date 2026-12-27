#!/usr/bin/env node
// The Phase 6 exit drills (#47–#50) against a deployed environment, timed step by step. Plain HTTP, no project code.
// A person still runs the onboarding and demo drills by hand for the gate (docs/drills.md); this script proves the
// platform side and gives the times to compare with.
//
//   node scripts/drills.mjs onboarding  --base-url https://app.example.com   (create a studio, as far as staff invited)
//   node scripts/drills.mjs demo        --base-url ...                       (create, reset, and delete a demo)
//   node scripts/drills.mjs suspension  --base-url ...                       (a new studio, suspended and reactivated)
//   node scripts/drills.mjs offboarding --base-url ... --tenant SLUG         (offboard, export; prints when delete may run)
//   node scripts/drills.mjs delete      --base-url ... --tenant SLUG         (after the retention window)
//
// --base-url is the UI's address (nginx proxies /api) or, with the API alone, the API's. The platform account comes
// from PLATFORM_ADMIN_EMAIL / PLATFORM_ADMIN_PASSWORD. Studios the script makes are named "Drill …"; offboard them
// afterwards. The exit code is 1 when a step fails.
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const drill = args[0];
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const baseUrl = option('--base-url', 'http://localhost:8080').replace(/\/$/, '');
const tenantSlug = option('--tenant', null);
const platform = { email: process.env.PLATFORM_ADMIN_EMAIL, password: process.env.PLATFORM_ADMIN_PASSWORD };
const DRILLS = ['onboarding', 'demo', 'suspension', 'offboarding', 'delete'];

if (!DRILLS.includes(drill) || ((drill === 'offboarding' || drill === 'delete') && !tenantSlug)) {
  console.error(`Usage: node scripts/drills.mjs ${DRILLS.join('|')} [--base-url URL] [--tenant SLUG]`);
  process.exit(2);
}
if (!platform.email || !platform.password) {
  console.error('Set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD to a platform admin account.');
  process.exit(2);
}

/** A client that keeps one session cookie and its CSRF token, like the SPA and the console. */
class Client {
  cookie = null;
  csrf = null;
  constructor(cookieName = 'gym_session') { this.cookieName = cookieName; }

  async request(method, path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    for (const cookie of response.headers.getSetCookie()) {
      if (cookie.startsWith(`${this.cookieName}=`)) this.cookie = cookie.split(';')[0];
    }
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (json?.data?.csrfToken) this.csrf = json.data.csrfToken;
    return { status: response.status, json, text };
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body ?? {}); }
  put(path, body) { return this.request('PUT', path, body); }
  delete(path) { return this.request('DELETE', path); }
}

const started = Date.now();
const steps = [];
let failed = false;

/** Runs a step, timing it; a failed step stops the drill. */
async function step(name, run) {
  const at = Date.now();
  try {
    const result = await run();
    steps.push({ name, ok: true, ms: Date.now() - at });
    console.log(`✓ ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
    return result;
  } catch (error) {
    failed = true;
    steps.push({ name, ok: false, ms: Date.now() - at });
    console.log(`✗ ${name}\n    ${error.message}`);
    throw error;
  }
}

function expectStatus(response, status, what) {
  if (response.status !== status) throw new Error(`${what}: expected HTTP ${status}, got ${response.status} ${response.text.slice(0, 200)}`);
  return response.json?.data;
}

const studioToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const publicPath = (slug, path) => `/api/public/t/${slug}${path}`;

async function signInPlatform() {
  const client = new Client('gym_platform_session');
  const me = expectStatus(await client.post('/api/platform/auth/login', platform), 200, 'platform sign-in');
  if (me?.user?.mustChangePassword) throw new Error('The platform account must change its password in the console first');
  return client;
}

async function signIn(slug, email, password) {
  const client = new Client();
  expectStatus(await client.post(publicPath(slug, '/auth/login'), { email, password }), 200, `sign-in as ${email}`);
  return client;
}

/** Accepts an invitation link (/t/{slug}/invite/{token}) with a new password; accepting signs the new account in. */
async function accept(slug, url, email) {
  const client = new Client();
  const token = url.split('/').pop();
  expectStatus(await client.post(publicPath(slug, `/invites/${token}/accept`), { password: `drill-${randomUUID()}` }), 201, `accepting the invitation for ${email}`);
  return client;
}

/** The onboarding drill (#47): a new studio, its owner, branding, plans, and a staff invitation within the seats. */
async function onboard(console_) {
  const slug = `drill-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `owner@${slug}.drill.test`;
  const created = await step('platform admin creates the studio with its first admin\'s invitation', async () => expectStatus(await console_.post('/api/platform/tenants', {
    name: `Drill ${slug.slice(6)}`, slug, planCode: 'GROWTH', location: { name: 'Main', timezone: 'Asia/Kolkata', countryCode: 'IN' }, ownerEmail
  }), 201, 'creating the studio'));
  const owner = await step('the owner accepts the invitation and signs in', () => accept(slug, created.invite.url, ownerEmail));
  await step('the owner sets the studio\'s branding', async () => {
    const branding = expectStatus(await new Client().get(publicPath(slug, '/branding')), 200, 'reading the branding');
    expectStatus(await owner.put('/api/branding', { ...branding, name: `Drill Studio ${slug.slice(6)}`, primaryColor: '#0f766e' }), 200, 'saving the branding');
  });
  await step('the owner sets the plans and prices', async () => {
    const pricing = expectStatus(await owner.get('/api/membership-plans'), 200, 'reading the plans');
    const plans = pricing.plans.map((plan, index) => ({ ...plan, monthlyPrice: 999 + index * 500 }));
    expectStatus(await owner.put('/api/membership-plans', { plans, gstin: null }), 200, 'saving the plans');
  });
  const staffEmail = `coach@${slug}.drill.test`;
  const invited = await step('the owner invites a staff member within the seat limit', async () => expectStatus(await owner.post('/api/auth/invites', { email: staffEmail, role: 'staff' }), 201, 'inviting staff'));
  return { slug, tenantId: created.tenant.id, owner, staffEmail, staffInviteUrl: invited.url };
}

async function onboarding() {
  const console_ = await step('platform admin signs in to the console', signInPlatform);
  const { slug } = await onboard(console_);
  console.log(`\nStudio /t/${slug} is live. Offboard it when the drill is recorded: node scripts/drills.mjs offboarding --tenant ${slug}`);
}

async function demo() {
  const console_ = await step('sales signs in to the console', signInPlatform);
  const made = await step('a demo is created from a template', async () => expectStatus(await console_.post('/api/platform/demos', { templateId: 'boutique-studio', prospect: 'Drill prospect' }), 201, 'creating the demo'));
  const id = made.tenant.id;
  const slug = made.url.split('/').pop();
  const admin = made.credentials.find((one) => one.role === 'admin');
  await step('the demo\'s admin signs in at its address', () => signIn(slug, admin.email, admin.password));
  await step('the demo is reset to its template', async () => expectStatus(await console_.post(`/api/platform/demos/${id}/reset`), 200, 'resetting the demo'));
  await step('the demo is extended', async () => expectStatus(await console_.post(`/api/platform/demos/${id}/extend`), 200, 'extending the demo'));
  await step('the demo is deleted, and its address is gone', async () => {
    expectStatus(await console_.delete(`/api/platform/demos/${id}`), 200, 'deleting the demo');
    const gone = await new Client().get(publicPath(slug, '/studio'));
    if (gone.status === 200) throw new Error('the deleted demo\'s address still answers');
  });
}

async function suspension() {
  const console_ = await step('platform admin signs in to the console', signInPlatform);
  const studio = await onboard(console_);
  const staff = await step('the staff member accepts the invitation', () => accept(studio.slug, studio.staffInviteUrl, studio.staffEmail));
  const member = new Client();
  const memberId = await step('a member joins and the owner activates them', async () => {
    const name = `Drill Member ${randomUUID().slice(0, 4)}`;
    const waiver = expectStatus(await new Client().get(publicPath(studio.slug, '/enrollments/waiver')), 200, 'reading the waiver');
    const joined = expectStatus(await member.post(publicPath(studio.slug, '/enrollments'), {
      name, email: `member@${studio.slug}.drill.test`, phone: '+91 98765 43210', planId: 'Gold', startDate: studioToday(), dateOfBirth: '1990-04-12',
      parqResponses: { heartCondition: false, chestPain: false, medicalAdvice: false, boneOrJointCondition: false },
      waiverAccepted: true, contractAccepted: true, signerName: name, password: `drill-${randomUUID()}`, channel: 'WEB', waiverVersion: waiver.version
    }), 201, 'joining');
    expectStatus(await studio.owner.post(`/api/members/${joined.memberId}/activate`, { offlinePaymentConfirmed: true }), 200, 'activating');
    return joined.memberId;
  });
  await step('platform admin suspends the studio', async () => expectStatus(await console_.post(`/api/platform/tenants/${studio.tenantId}/suspend`), 200, 'suspending'));
  await step('while suspended, the member gets a pass and staff check them in', async () => {
    const pass = expectStatus(await member.get('/api/access/pass'), 200, 'the member\'s pass');
    expectStatus(await staff.post('/api/access/verify', { token: pass.token }), 200, 'checking the pass at the desk');
    expectStatus(await staff.post(`/api/members/${memberId}/check-in`), 200, 'a desk check-in');
  });
  await step('while suspended, the owner cannot change the studio', async () => {
    const refused = await studio.owner.post('/api/auth/invites', { email: `late@${studio.slug}.drill.test`, role: 'staff' });
    if (refused.status < 400 || refused.status >= 500) throw new Error(`an admin change was not refused while suspended (HTTP ${refused.status})`);
  });
  await step('platform admin reactivates the studio, and the owner can change it again', async () => {
    expectStatus(await console_.post(`/api/platform/tenants/${studio.tenantId}/reactivate`), 200, 'reactivating');
    expectStatus(await studio.owner.post('/api/auth/invites', { email: `late@${studio.slug}.drill.test`, role: 'staff' }), 201, 'an admin change after reactivation');
  });
  console.log(`\nOffboard the drill studio when the drill is recorded: node scripts/drills.mjs offboarding --tenant ${studio.slug}`);
}

async function findTenant(console_) {
  const tenants = expectStatus(await console_.get('/api/platform/tenants'), 200, 'listing studios');
  const tenant = tenants.find((one) => one.slug === tenantSlug);
  if (!tenant) throw new Error(`no studio has the address ${tenantSlug}`);
  return tenant;
}

async function offboarding() {
  const console_ = await step('platform admin signs in to the console', signInPlatform);
  const tenant = await step('the studio is found', () => findTenant(console_));
  const offboarded = await step('the studio is offboarded: sessions end and its pages close', async () => {
    const changed = expectStatus(await console_.post(`/api/platform/tenants/${tenant.id}/offboard`), 200, 'offboarding');
    const closed = await new Client().get(publicPath(tenantSlug, '/studio'));
    if (closed.status !== 410) throw new Error(`the studio's public page answered HTTP ${closed.status}, not 410`);
    return changed;
  });
  await step('its final export downloads with every collection', async () => {
    const response = await console_.get(`/api/platform/tenants/${tenant.id}/export`);
    const exported = response.json?.data;
    if (response.status !== 200 || exported?.format !== 'gym-studio-tenant-export' || exported.tenant?.slug !== tenantSlug || !Array.isArray(exported.data?.members)) {
      throw new Error(`the export answered HTTP ${response.status} without the studio's data`);
    }
  });
  await step('another studio still works', async () => expectStatus(await new Client().get('/api/public/t/studio/studio'), 200, 'the default studio\'s page'));
  console.log(`\nDelete it once its retention window ends${offboarded.deletableAfter ? ` (${offboarded.deletableAfter})` : ''}: node scripts/drills.mjs delete --tenant ${tenantSlug}`);
}

async function remove() {
  const console_ = await step('platform admin signs in to the console', signInPlatform);
  const tenant = await step('the studio is found', () => findTenant(console_));
  await step('the studio\'s data is deleted', async () => expectStatus(await console_.post(`/api/platform/tenants/${tenant.id}/delete`), 200, 'deleting'));
  await step('another studio still works', async () => expectStatus(await new Client().get('/api/public/t/studio/studio'), 200, 'the default studio\'s page'));
  console.log('\nRun the isolation suite and the smoke checks too: npm run test:api, then node scripts/stack-checks.mjs smoke.');
}

try {
  await { onboarding, demo, suspension, offboarding, delete: remove }[drill]();
} catch {
  // The failed step is printed above.
}
const total = (Date.now() - started) / 1000;
console.log(`\n${drill} drill: ${steps.filter((one) => one.ok).length} of ${steps.length} steps passed in ${total.toFixed(1)} s at ${new Date().toISOString()}`);
process.exit(failed ? 1 : 0);
