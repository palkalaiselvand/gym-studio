// A Google Wallet pass (#84): a "Save to Google Wallet" address holding a JWT signed with the operator's service
// account, which carries a generic class (one per studio) and the member's object with the pass's code.
import { createSign } from 'node:crypto';
import type { WalletConfig } from '../../config.js';
import type { PassFacts } from './apple.js';

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url');

/** The pass's class and object, as Google's generic pass types describe them. */
export function googlePass(facts: PassFacts & { studioSlug: string }, config: NonNullable<WalletConfig['google']>) {
  const classId = `${config.issuerId}.gymstudio-${facts.studioSlug}`;
  const text = (value: string) => ({ defaultValue: { language: 'en-IN', value } });
  return {
    genericClasses: [{ id: classId }],
    genericObjects: [{
      id: `${config.issuerId}.${facts.serial.replace(/[^A-Za-z0-9._-]/g, '_')}`,
      classId,
      state: 'ACTIVE',
      cardTitle: text(facts.studioName),
      header: text(facts.memberName),
      subheader: text('Member'),
      textModulesData: [{ id: 'tier', header: 'Plan', body: facts.tier }],
      hexBackgroundColor: facts.color,
      barcode: { type: 'QR_CODE', value: facts.token, alternateText: facts.memberName }
    }]
  };
}

/** The address that adds the pass to the member's Google Wallet. */
export function googleSaveUrl(facts: PassFacts & { studioSlug: string }, config: NonNullable<WalletConfig['google']>, now: Date): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({
    iss: config.serviceAccountEmail, aud: 'google', typ: 'savetowallet', iat: Math.floor(now.getTime() / 1000), origins: [], payload: googlePass(facts, config)
  }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(config.privateKey);
  return `https://pay.google.com/gp/v/save/${header}.${claims}.${base64url(signature)}`;
}
