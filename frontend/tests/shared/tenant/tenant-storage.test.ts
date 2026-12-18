import {
  ACTIVE_TENANT_STORAGE_KEY,
  clearActiveTenant,
  readActiveTenant,
  resolveActiveTenantId,
  setActiveTenantId,
} from '@/lib/shared/tenant-storage';
import { beforeEach, describe, expect, it } from 'vitest';

describe('tenant storage', () => {
  beforeEach(() => localStorage.clear());

  it('scopes the workspace to the user that selected it', () => {
    setActiveTenantId('user-1', 'tenant-1');

    expect(readActiveTenant()).toEqual({ userId: 'user-1', tenantId: 'tenant-1' });
    expect(resolveActiveTenantId('user-1')).toBe('tenant-1');
    expect(resolveActiveTenantId('user-2')).toBeUndefined();
    expect(resolveActiveTenantId(undefined)).toBeUndefined();
  });

  it('ignores corrupted or incomplete records', () => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, '{not-json');
    expect(readActiveTenant()).toBeUndefined();

    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, JSON.stringify({ tenantId: 'tenant-1' }));
    expect(readActiveTenant()).toBeUndefined();

    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, JSON.stringify({ userId: 1, tenantId: 't' }));
    expect(readActiveTenant()).toBeUndefined();
  });

  it('clears the stored workspace on logout', () => {
    setActiveTenantId('user-1', 'tenant-1');
    clearActiveTenant();

    expect(readActiveTenant()).toBeUndefined();
    expect(resolveActiveTenantId('user-1')).toBeUndefined();
  });
});
