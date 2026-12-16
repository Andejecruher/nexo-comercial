import { describe, expect, it } from '@jest/globals';
import {
  ownerBindsResource,
  ownerColumns,
  ownerKey,
  ownersEqual,
  parseCredentialOwner,
} from '../../../services/credentials/credential-ownership';

const TENANT = '11111111-1111-4111-8111-111111111111';
const LINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_LINE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('credential ownership', () => {
  it('represents platform, tenant and line as distinct tagged owners', () => {
    expect(ownerKey({ scope: 'platform' })).toBe('platform');
    expect(ownerKey({ scope: 'tenant', tenantId: TENANT })).toBe(`tenant:${TENANT}`);
    expect(ownerKey({ scope: 'line', tenantId: TENANT, lineId: LINE })).toBe(`line:${TENANT}:${LINE}`);
    expect(ownersEqual({ scope: 'tenant', tenantId: TENANT }, { scope: 'line', tenantId: TENANT, lineId: LINE })).toBe(false);
  });

  it('maps an owner to coherent database columns', () => {
    expect(ownerColumns({ scope: 'platform' })).toEqual({
      ownerScope: 'platform',
      tenantId: null,
      lineId: null,
    });
    expect(ownerColumns({ scope: 'line', tenantId: TENANT, lineId: LINE })).toEqual({
      ownerScope: 'line',
      tenantId: TENANT,
      lineId: LINE,
    });
  });

  it('rejects malformed owners instead of falling back', () => {
    expect(parseCredentialOwner({ scope: 'tenant' })).toBeNull();
    expect(parseCredentialOwner({ scope: 'line', tenantId: TENANT })).toBeNull();
    expect(parseCredentialOwner({ scope: 'line', tenantId: TENANT, lineId: 'not-a-uuid' })).toBeNull();
    expect(parseCredentialOwner({ scope: 'unknown' })).toBeNull();
  });

  it('binds a resource only when it agrees with the owner', () => {
    const owner = { scope: 'line' as const, tenantId: TENANT, lineId: LINE };
    expect(ownerBindsResource(owner, { kind: 'communication_line', id: LINE })).toBe(true);
    expect(ownerBindsResource(owner, { kind: 'communication_line', id: OTHER_LINE })).toBe(false);
    expect(ownerBindsResource(owner, { kind: 'tenant', id: TENANT })).toBe(true);
    expect(ownerBindsResource({ scope: 'platform' }, { kind: 'tenant', id: TENANT })).toBe(false);
  });
});
