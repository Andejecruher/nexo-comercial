import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from 'node:crypto';

const envelopeVersion = 1;
const keyBytes = 32;

export const whatsappCredentialKinds = {
  appSecret: 'app_secret',
  accessToken: 'access_token',
  verifyToken: 'verify_token',
} as const;

type CredentialKind = (typeof whatsappCredentialKinds)[keyof typeof whatsappCredentialKinds];

export type WhatsappCredentialSealer = (
  tenantId: string,
  integrationId: string,
  kind: CredentialKind,
  value: string,
) => Buffer;

export type WhatsappCredentialOpener = (
  tenantId: string,
  integrationId: string,
  kind: CredentialKind,
  envelope: Buffer,
) => string;

export function parseWhatsappCredentialKey(value: string | undefined): Buffer | undefined {
  if (value === undefined) return undefined;
  if (/^[A-Za-z0-9_-]{43}$/.test(value)) {
    const key = Buffer.from(value, 'base64url');
    if (key.length === keyBytes && key.toString('base64url') === value) return key;
  }
  throw new Error('Invalid SaaS WhatsApp credential key configuration');
}

export function createWhatsappCredentialOpener(
  key: Buffer | undefined,
): WhatsappCredentialOpener | undefined {
  if (key === undefined) return undefined;
  if (key.length !== keyBytes) throw new Error('Invalid SaaS WhatsApp credential key configuration');
  const secretKey = createSecretKey(key);

  return (tenantId, integrationId, kind, envelope) => {
    if (envelope.length < 30 || envelope[0] !== envelopeVersion) {
      throw new Error('Invalid SaaS WhatsApp credential envelope');
    }
    const decipher = createDecipheriv('aes-256-gcm', secretKey, envelope.subarray(1, 13));
    decipher.setAuthTag(envelope.subarray(13, 29));
    decipher.setAAD(
      Buffer.from(
        JSON.stringify([
          'nexo.saas.whatsapp.credentials.v1',
          tenantId.toLowerCase(),
          integrationId.toLowerCase(),
          kind,
        ]),
      ),
    );
    return Buffer.concat([decipher.update(envelope.subarray(29)), decipher.final()]).toString('utf8');
  };
}

export function createWhatsappCredentialSealer(
  key: Buffer | undefined,
): WhatsappCredentialSealer | undefined {
  if (key === undefined) return undefined;
  if (key.length !== keyBytes)
    throw new Error('Invalid SaaS WhatsApp credential key configuration');
  const secretKey = createSecretKey(key);

  return (tenantId: string, integrationId: string, kind: CredentialKind, value: string): Buffer => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secretKey, nonce);
    const context = [
      'nexo.saas.whatsapp.credentials.v1',
      tenantId.toLowerCase(),
      integrationId.toLowerCase(),
      kind,
    ];
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([envelopeVersion]), nonce, cipher.getAuthTag(), encrypted]);
  };
}
