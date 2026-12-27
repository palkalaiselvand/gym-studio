// An Apple Wallet pass (.pkpass, #84): pass.json, icons, a manifest of their SHA-1 hashes, and a detached PKCS #7
// signature of the manifest made with the studio operator's pass certificate, with Apple's WWDR certificate.
import { createHash } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import forge from 'node-forge';
import type { WalletConfig } from '../../config.js';
import { zip } from './zip.js';

export interface PassFacts {
  serial: string;
  token: string;
  memberName: string;
  tier: string;
  studioName: string;
  /** #RRGGBB */
  color: string;
}

/** A square PNG of one colour, for the pass's icon (Apple requires one). */
export function solidPng(size: number, hex: string): Buffer {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8); // bits per channel
  header.writeUInt8(2, 9); // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

/** The pass's description, in Apple's pass.json form. */
export function passJson(facts: PassFacts, config: NonNullable<WalletConfig['apple']>): Record<string, unknown> {
  return {
    formatVersion: 1,
    passTypeIdentifier: config.passTypeId,
    teamIdentifier: config.teamId,
    serialNumber: facts.serial,
    organizationName: facts.studioName,
    description: `${facts.studioName} membership`,
    logoText: facts.studioName,
    backgroundColor: facts.color,
    foregroundColor: '#FFFFFF',
    labelColor: '#FFFFFF',
    barcodes: [{ format: 'PKBarcodeFormatQR', message: facts.token, messageEncoding: 'iso-8859-1', altText: facts.memberName }],
    generic: {
      primaryFields: [{ key: 'member', label: 'Member', value: facts.memberName }],
      secondaryFields: [{ key: 'tier', label: 'Plan', value: facts.tier }],
      backFields: [{ key: 'about', label: 'At the desk', value: 'Show this code at the desk. It works while your membership is active. Adding the pass again replaces this one.' }]
    }
  };
}

/** The signed .pkpass file. */
export function buildPkpass(facts: PassFacts, config: NonNullable<WalletConfig['apple']>): Buffer {
  const icon = solidPng(29, facts.color);
  const files: Array<{ name: string; data: Buffer }> = [
    { name: 'pass.json', data: Buffer.from(JSON.stringify(passJson(facts, config))) },
    { name: 'icon.png', data: icon },
    { name: 'icon@2x.png', data: solidPng(58, facts.color) }
  ];
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(files.map(({ name, data }) => [name, createHash('sha1').update(data).digest('hex')]))));
  const signed = forge.pkcs7.createSignedData();
  signed.content = forge.util.createBuffer(manifest.toString('binary'));
  const certificate = forge.pki.certificateFromPem(config.certificate);
  signed.addCertificate(certificate);
  signed.addCertificate(forge.pki.certificateFromPem(config.wwdrCertificate));
  const key = config.keyPassword === null
    ? forge.pki.privateKeyFromPem(config.privateKey)
    : forge.pki.decryptRsaPrivateKey(config.privateKey, config.keyPassword);
  if (!key) throw new Error('The Apple pass key could not be read with APPLE_PASS_KEY_PASSWORD');
  signed.addSigner({
    key, certificate, digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() as unknown as string }
    ]
  });
  signed.sign({ detached: true });
  const signature = Buffer.from(forge.asn1.toDer(signed.toAsn1()).getBytes(), 'binary');
  return zip([...files, { name: 'manifest.json', data: manifest }, { name: 'signature', data: signature }]);
}
