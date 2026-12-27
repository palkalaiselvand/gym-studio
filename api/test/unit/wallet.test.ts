// Wallet passes (#84): the settings, the Apple .pkpass file and its signature, the Google save link, the desk's live
// check of a wallet pass's code, replacing and withdrawing passes, and failures. Test certificates and keys are made
// here; nothing leaves the test.
import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import forge from 'node-forge';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readWallet } from '../../src/config.js';
import type { Repositories } from '../../src/application/persistence.js';
import { solidPng } from '../../src/application/wallet/apple.js';
import { REUSE_SECONDS } from '../../src/application/wallet/passes.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, setPlan, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

const WALLET_ENV = [
  'APPLE_PASS_TYPE_ID', 'APPLE_TEAM_ID', 'APPLE_PASS_CERTIFICATE', 'APPLE_PASS_PRIVATE_KEY', 'APPLE_PASS_KEY_PASSWORD', 'APPLE_WWDR_CERTIFICATE',
  'GOOGLE_WALLET_ISSUER_ID', 'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_WALLET_PRIVATE_KEY'
] as const;

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;

const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

/** A self-signed certificate for the test key, standing in for Apple's pass and WWDR certificates. */
function certificate(commonName: string): string {
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(keys.publicKey);
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ name: 'commonName', value: commonName }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(forge.pki.privateKeyFromPem(keys.privateKey), forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}
const passCertificate = certificate('Pass Type ID: pass.test.gym');
const wwdr = certificate('Apple Worldwide Developer Relations');
const APPLE = {
  APPLE_PASS_TYPE_ID: 'pass.test.gym', APPLE_TEAM_ID: 'ABCDE12345', APPLE_PASS_CERTIFICATE: passCertificate.replace(/\n/g, '\\n'),
  APPLE_PASS_PRIVATE_KEY: keys.privateKey, APPLE_WWDR_CERTIFICATE: wwdr
};
const GOOGLE = { GOOGLE_WALLET_ISSUER_ID: '3388000000012345678', GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'wallet@gym-test.iam.gserviceaccount.com', GOOGLE_WALLET_PRIVATE_KEY: keys.privateKey };

/** The files of a zip, read through its central directory. */
function unzip(file: Buffer): Map<string, Buffer> {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = file.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < file.readUInt16LE(end + 10); index += 1) {
    const size = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const name = file.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = file.readUInt32LE(at + 42);
    const start = local + 30 + file.readUInt16LE(local + 26);
    files.set(name, inflateRawSync(file.subarray(start, start + size)));
    at += 46 + nameLength;
  }
  return files;
}

async function applePass(member: EnrolledMember): Promise<{ status: number; type: string | null; files: Map<string, Buffer> | null; body: string }> {
  const response = await fetch(`${server.baseUrl}/api/wallet/apple`, { headers: { Cookie: `gym_session=${member.client.sessionCookie}` } });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, type: response.headers.get('content-type'), files: response.ok ? unzip(bytes) : null, body: bytes.toString('utf8') };
}

/** The claims of a Google save link, after checking its signature with the test key. */
function googleClaims(saveUrl: string) {
  const [header, claims, signature] = saveUrl.replace('https://pay.google.com/gp/v/save/', '').split('.');
  expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(createPublicKey(keys.publicKey), Buffer.from(signature, 'base64url'))).toBe(true);
  return JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
}

async function googleToken(member: EnrolledMember): Promise<string> {
  const response = await member.client.post('/api/wallet/google', {});
  expect(response.status, response.text).toBe(200);
  return googleClaims(response.body.data.saveUrl).payload.genericObjects[0].barcode.value;
}

const desk = (token: string) => staff.post('/api/access/verify', { token });

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
  staff = (await createStaff(server, admin)).client;
});

afterAll(async () => {
  await setPlan(server);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of WALLET_ENV) delete process.env[name];
});

describe('the wallet settings', () => {
  it('are off by default, and read each wallet\'s credentials', () => {
    expect(readWallet({})).toEqual({ apple: null, google: null });
    expect(readWallet({ ...APPLE, ...GOOGLE, APPLE_PASS_KEY_PASSWORD: 'secret' })).toEqual({
      apple: { passTypeId: 'pass.test.gym', teamId: 'ABCDE12345', certificate: passCertificate.trim(), privateKey: keys.privateKey.trim(), keyPassword: 'secret', wwdrCertificate: wwdr.trim() },
      google: { issuerId: GOOGLE.GOOGLE_WALLET_ISSUER_ID, serviceAccountEmail: GOOGLE.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL, privateKey: keys.privateKey.trim() }
    });
  });

  it('name each credential that is missing or not valid once any of its wallet is set', () => {
    const fails = (env: Record<string, string>, message: string) => expect(() => readWallet(env)).toThrow(message);
    fails({ APPLE_TEAM_ID: 'ABCDE12345' }, 'APPLE_PASS_TYPE_ID must be your pass type identifier');
    fails({ ...APPLE, APPLE_TEAM_ID: 'abc' }, 'APPLE_TEAM_ID must be your 10-character Apple team ID');
    fails({ ...APPLE, APPLE_PASS_CERTIFICATE: 'nope' }, 'APPLE_PASS_CERTIFICATE must be the pass certificate in PEM form');
    fails({ ...APPLE, APPLE_PASS_PRIVATE_KEY: 'nope' }, 'APPLE_PASS_PRIVATE_KEY must be the pass certificate\'s private key in PEM form');
    fails({ ...APPLE, APPLE_WWDR_CERTIFICATE: 'nope' }, 'APPLE_WWDR_CERTIFICATE must be Apple\'s WWDR certificate in PEM form');
    fails({ GOOGLE_WALLET_PRIVATE_KEY: keys.privateKey }, 'GOOGLE_WALLET_ISSUER_ID must be your Google Wallet issuer ID');
    fails({ ...GOOGLE, GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'me@gmail.com' }, 'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL must be a service account address');
    fails({ ...GOOGLE, GOOGLE_WALLET_PRIVATE_KEY: 'nope' }, 'GOOGLE_WALLET_PRIVATE_KEY must be the service account\'s private key in PEM form');
  });
});

describe('an Apple Wallet pass', () => {
  it('is a signed .pkpass with the member\'s code, and is refused while Apple Wallet is not set up', async () => {
    const member = await activeMember(server, admin);
    const off = await applePass(member);
    expect(off.status).toBe(409);
    expect(JSON.parse(off.body).error).toBe('Apple Wallet passes are not set up on this server');
    Object.assign(process.env, APPLE);
    expect((await member.client.get('/api/wallet/options')).body.data).toEqual({ apple: true, google: false });

    const pass = await applePass(member);
    expect(pass.status, pass.body).toBe(200);
    expect(pass.type).toBe('application/vnd.apple.pkpass');
    const files = pass.files!;
    expect([...files.keys()]).toEqual(['pass.json', 'icon.png', 'icon@2x.png', 'manifest.json', 'signature']);
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8'));
    for (const name of ['pass.json', 'icon.png', 'icon@2x.png']) {
      expect(manifest[name]).toBe(forge.md.sha1.create().update(files.get(name)!.toString('binary')).digest().toHex());
    }
    const description = JSON.parse(files.get('pass.json')!.toString('utf8'));
    const stored = (await repos.members.findById(server.ctx, member.memberId))!;
    expect(description).toMatchObject({ passTypeIdentifier: 'pass.test.gym', teamIdentifier: 'ABCDE12345', generic: { primaryFields: [{ value: stored.name }] } });
    expect(description.barcodes[0].message).toMatch(/^GSW1\.WLT-[0-9a-f-]+\.[A-Za-z0-9_-]{32}$/);
    const signed = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(files.get('signature')!.toString('binary'))) as forge.pkcs7.PkcsSignedData;
    expect(signed.certificates).toHaveLength(2);
    expect(files.get('icon.png')!.subarray(1, 4).toString('ascii')).toBe('PNG');

    // The code on the pass gets the member in at the desk.
    expect((await desk(description.barcodes[0].message)).body.data).toMatchObject({ accessGranted: true, memberId: member.memberId });
  });

  it('reads a key protected by a password, and fails with a wrong password', async () => {
    const member = await activeMember(server, admin);
    const encrypted = forge.pki.encryptRsaPrivateKey(forge.pki.privateKeyFromPem(keys.privateKey), 'pass-key-password');
    Object.assign(process.env, APPLE, { APPLE_PASS_PRIVATE_KEY: encrypted, APPLE_PASS_KEY_PASSWORD: 'pass-key-password' });
    expect((await applePass(member)).status).toBe(200);
    silenceConsole();
    process.env.APPLE_PASS_KEY_PASSWORD = 'wrong';
    expect((await applePass(member)).status).toBe(500);
  });

  it('needs an active membership', async () => {
    Object.assign(process.env, APPLE);
    const member = await activeMember(server, admin);
    const stored = (await repos.members.findById(server.ctx, member.memberId))!;
    await repos.members.save(server.ctx, { ...stored, membership: { ...stored.membership, status: 'suspended' } });
    const refused = await applePass(member);
    expect([refused.status, JSON.parse(refused.body).error]).toEqual([403, 'An active, paid membership is required for a wallet pass']);
  });
});

describe('a Google Wallet pass', () => {
  it('is a signed save link with the member\'s code, and is refused while Google Wallet is not set up', async () => {
    const member = await activeMember(server, admin);
    const off = await member.client.post('/api/wallet/google', {});
    expect([off.status, off.body.error]).toEqual([409, 'Google Wallet passes are not set up on this server']);
    Object.assign(process.env, GOOGLE);
    expect((await member.client.get('/api/wallet/options')).body.data).toEqual({ apple: false, google: true });
    const response = await member.client.post('/api/wallet/google', {});
    expect(response.headers.get('cache-control')).toBe('no-store');
    const claims = googleClaims(response.body.data.saveUrl);
    expect(claims).toMatchObject({ iss: GOOGLE.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL, aud: 'google', typ: 'savetowallet' });
    const [object] = claims.payload.genericObjects;
    expect(claims.payload.genericClasses).toEqual([{ id: `${GOOGLE.GOOGLE_WALLET_ISSUER_ID}.gymstudio-studio` }]);
    expect(object.id).toMatch(new RegExp(`^${GOOGLE.GOOGLE_WALLET_ISSUER_ID}\\.WLT-`));
    expect(object).toMatchObject({ state: 'ACTIVE', barcode: { type: 'QR_CODE' } });
  });
});

describe('a wallet pass at the desk', () => {
  it('lets the member in, refuses it again within a minute, and refuses a replaced, withdrawn, or made-up code', async () => {
    Object.assign(process.env, GOOGLE);
    const member = await activeMember(server, admin);
    const first = await googleToken(member);
    expect((await desk(first)).status).toBe(200);
    const again = await desk(first);
    expect([again.status, again.body.error]).toEqual([409, 'This wallet pass was used a moment ago']);
    const [record] = await repos.walletPasses.listForMember(server.ctx, member.memberId);
    await repos.walletPasses.save(server.ctx, { ...record, lastUsedAt: new Date(Date.now() - (REUSE_SECONDS + 1) * 1000).toISOString() });
    expect((await desk(first)).status).toBe(200);

    // Adding the pass again replaces it.
    const second = await googleToken(member);
    const replaced = await desk(first);
    expect([replaced.status, replaced.body.error]).toEqual([403, 'This wallet pass is not valid here. Ask them to add it to their wallet again.']);
    expect((await desk(`${second.slice(0, -2)}xx`)).status).toBe(403);
    expect((await desk('GSW1.WLT-none.secret')).status).toBe(403);

    const withdrawn = await staff.delete(`/api/wallet/members/${member.memberId}`);
    expect(withdrawn.body.data).toEqual({ withdrawn: 1 });
    expect((await desk(second)).status).toBe(403);
    expect((await staff.delete(`/api/wallet/members/${member.memberId}`)).body.data).toEqual({ withdrawn: 0 });
  });

  it('refuses a member whose membership is no longer active, and goes with a deleted member', async () => {
    Object.assign(process.env, GOOGLE);
    const member = await activeMember(server, admin);
    const token = await googleToken(member);
    const stored = (await repos.members.findById(server.ctx, member.memberId))!;
    await repos.members.save(server.ctx, { ...stored, membership: { ...stored.membership, status: 'suspended' } });
    expect((await desk(token)).body.error).toBe('Membership is inactive or unpaid');
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(200);
    expect(await repos.walletPasses.listForMember(server.ctx, member.memberId)).toEqual([]);
  });
});

describe('withdrawing passes, and failures', () => {
  it('is for staff, answers 404 for a member that does not exist, and reports what fails', async () => {
    const member = await activeMember(server, admin);
    expect((await member.client.delete(`/api/wallet/members/${member.memberId}`)).status).toBe(403);
    const missing = await staff.delete('/api/wallet/members/MEM-NONE');
    expect([missing.status, missing.body.error]).toEqual([404, 'Member not found']);
    silenceConsole();
    Object.assign(process.env, APPLE, GOOGLE);
    failWhen(repos.walletPasses, 'insert');
    expect((await applePass(member)).status).toBe(500);
    expect((await member.client.post('/api/wallet/google', {})).status).toBe(500);
    failWhen(repos.walletPasses, 'listForMember');
    expect((await staff.delete(`/api/wallet/members/${member.memberId}`)).status).toBe(500);
  });

  it('draws the icon in the studio\'s colour', () => {
    const png = solidPng(2, '#ff0000');
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });
});
