import { pickActiveTenant } from '@/lib/shared/tenant-selection';
import type { TenantMembership } from '@/lib/shared/tenant-api';
import { describe, expect, it } from 'vitest';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '33333333-3333-4333-8333-333333333333';

function membership(
  id: string,
  status: TenantMembership['tenant']['status'] = 'active',
): TenantMembership {
  return {
    tenant: { id, name: `Tenant ${id.slice(0, 4)}`, slug: `tenant-${id.slice(0, 4)}`, status },
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
    isOwner: false,
    role: 'Operador',
  };
}

describe('pickActiveTenant', () => {
  it('returns undefined when the user has no tenants', () => {
    expect(pickActiveTenant([], T1)).toBeUndefined();
  });

  it('keeps the saved tenant while it is still accessible', () => {
    const tenants = [membership(T1), membership(T2)];
    expect(pickActiveTenant(tenants, T2)?.tenant.id).toBe(T2);
  });

  it('ignores a saved tenant that is no longer accessible', () => {
    const tenants = [membership(T1), membership(T2)];
    expect(pickActiveTenant(tenants, T3)?.tenant.id).toBe(T1);
  });

  it('prefers an active tenant over an inactive one', () => {
    const tenants = [membership(T1, 'suspended'), membership(T2, 'active')];
    expect(pickActiveTenant(tenants, undefined)?.tenant.id).toBe(T2);
  });

  it('falls back to the first membership when none is active', () => {
    const tenants = [membership(T1, 'pending'), membership(T2, 'inactive')];
    expect(pickActiveTenant(tenants, undefined)?.tenant.id).toBe(T1);
  });

  it('auto-selects the only tenant', () => {
    expect(pickActiveTenant([membership(T1)], undefined)?.tenant.id).toBe(T1);
  });
});
