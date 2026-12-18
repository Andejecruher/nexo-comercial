import { describe, expect, it, jest } from '@jest/globals';
import {
  resolveAdminSocketTenant,
  type AdminSocketTenantLookup,
} from '../../../services/realtime/socket-tenant-auth';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';

function lookup(membershipsByUser: Record<string, string[]>): AdminSocketTenantLookup {
  return {
    findMembership: jest.fn(async (tenantId: string, userId: string) =>
      (membershipsByUser[userId] ?? []).includes(tenantId),
    ),
    listMemberships: jest.fn(async (userId: string) => membershipsByUser[userId] ?? []),
  };
}

describe('resolveAdminSocketTenant', () => {
  it('accepts an explicit tenant when the user has an active membership', async () => {
    const deps = lookup({ [USER]: [T1, T2] });
    await expect(resolveAdminSocketTenant(deps, USER, T2)).resolves.toBe(T2);
    expect(deps.findMembership).toHaveBeenCalledWith(T2, USER);
  });

  it('rejects an explicit tenant without membership', async () => {
    const deps = lookup({ [USER]: [T1] });
    await expect(resolveAdminSocketTenant(deps, USER, T2)).rejects.toThrow('Tenant access denied');
  });

  it('auto-selects the only membership when no tenant is requested', async () => {
    const deps = lookup({ [USER]: [T1] });
    await expect(resolveAdminSocketTenant(deps, USER, undefined)).resolves.toBe(T1);
  });

  it('rejects an ambiguous multi-tenant user without an explicit tenant', async () => {
    const deps = lookup({ [USER]: [T1, T2] });
    await expect(resolveAdminSocketTenant(deps, USER, undefined)).rejects.toThrow(
      'Tenant required',
    );
  });

  it('allows platform users without memberships', async () => {
    const deps = lookup({});
    await expect(resolveAdminSocketTenant(deps, USER, undefined)).resolves.toBeUndefined();
  });
});
