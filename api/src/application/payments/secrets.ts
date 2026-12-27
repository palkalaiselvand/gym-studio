// Each studio's payment secrets are stored encrypted (AES-256-GCM) with the server's PAYMENT_SECRETS_KEY, so a copy of
// the database alone does not reveal them. Never log or send a decrypted secret.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readPaymentSecretsKey } from '../../config.js';

/** An encrypted secret: base64 of the 12-byte nonce, the ciphertext, and the 16-byte tag. */
export interface SealedSecret {
  v: 1;
  nonce: string;
  data: string;
  tag: string;
}

/** The server's key, or null when online payments are not set up here. */
export const secretsKey = (): Buffer | null => readPaymentSecretsKey(process.env);

export function seal(plain: string, key: Buffer): SealedSecret {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { v: 1, nonce: nonce.toString('base64'), data: data.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

/** Throws when the key is not the one the secret was sealed with, or the secret was changed. */
export function open(sealed: SealedSecret, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}
