import { createDecipheriv } from 'node:crypto';
import {
  createWhatsappCredentialOpener,
  createWhatsappCredentialSealer,
  parseWhatsappCredentialKey,
} from '../../saas/whatsapp-credentials';

test('seals each credential with an independent nonce and authenticates its tenant, integration and kind', () => {
  const key = Buffer.alloc(32, 41);
  const tenant = 'a0000000-0000-4000-8000-000000000001';
  const integration = 'b0000000-0000-4000-8000-000000000002';
  const secret = 'synthetic-fixture-secret';
  const seal = createWhatsappCredentialSealer(key);
  if (!seal) throw new Error('Expected a sealer for the fixture key');
  const first = seal(tenant, integration, 'app_secret', secret);
  const second = seal(tenant, integration, 'app_secret', secret);
  expect(first[0]).toBe(1);
  expect(first.subarray(1, 13)).not.toEqual(second.subarray(1, 13));

  function open(envelope: Buffer, owner: string, target: string, kind: string) {
    const decipher = createDecipheriv('aes-256-gcm', key, envelope.subarray(1, 13));
    decipher.setAuthTag(envelope.subarray(13, 29));
    decipher.setAAD(
      Buffer.from(JSON.stringify(['nexo.saas.whatsapp.credentials.v1', owner, target, kind])),
    );
    return Buffer.concat([decipher.update(envelope.subarray(29)), decipher.final()]).toString();
  }

  expect(open(first, tenant, integration, 'app_secret')).toBe(secret);
  expect(() => open(first, integration, integration, 'app_secret')).toThrow();
  expect(() => open(first, tenant, tenant, 'app_secret')).toThrow();
  expect(() => open(first, tenant, integration, 'access_token')).toThrow();
  const modified = Buffer.from(first);
  modified[29] = (modified[29] ?? 0) ^ 1;
  expect(() => open(modified, tenant, integration, 'app_secret')).toThrow();
});

test('opens only the authenticated receive-only credential kinds without exposing access tokens', () => {
  const key = Buffer.alloc(32, 37);
  const tenant = 'a0000000-0000-4000-8000-000000000001';
  const integration = 'b0000000-0000-4000-8000-000000000002';
  const seal = createWhatsappCredentialSealer(key);
  const open = createWhatsappCredentialOpener(key);
  if (!seal || !open) throw new Error('Expected fixture credential codec');
  const secret = seal(tenant, integration, 'app_secret', 'fixture-app-secret');
  const verification = seal(tenant, integration, 'verify_token', 'fixture-verify-token');
  const access = seal(tenant, integration, 'access_token', 'fixture-unused-access-token');
  expect(open(tenant, integration, 'app_secret', secret)).toBe('fixture-app-secret');
  expect(open(tenant, integration, 'verify_token', verification)).toBe('fixture-verify-token');
  expect(() => open(tenant, integration, 'app_secret', verification)).toThrow();
  expect(() => open(tenant, integration, 'verify_token', access)).toThrow();
  expect(() => open(tenant, integration, 'app_secret', Buffer.alloc(29))).toThrow();
  expect(createWhatsappCredentialOpener(undefined)).toBeUndefined();
});

test('requires canonical 32-byte key material and has no default key', () => {
  const key = Buffer.alloc(32, 29);
  expect(parseWhatsappCredentialKey(key.toString('base64url'))).toEqual(key);
  expect(parseWhatsappCredentialKey(undefined)).toBeUndefined();
  expect(createWhatsappCredentialSealer(undefined)).toBeUndefined();
  expect(() => parseWhatsappCredentialKey('short')).toThrow('Invalid SaaS WhatsApp credential key');
  expect(() => parseWhatsappCredentialKey(key.toString('base64'))).toThrow(
    'Invalid SaaS WhatsApp credential key',
  );
});
