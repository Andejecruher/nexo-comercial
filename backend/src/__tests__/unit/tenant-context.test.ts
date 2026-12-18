import { describe, expect, it, jest } from '@jest/globals';
import {
  getCurrentTenantId,
  isSystemContext,
  requireTenantId,
  runAsSystem,
  runWithTenant,
  TenantSecurityError,
} from '../../database/tenant-context';

describe('tenant-context (AsyncLocalStorage)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fails closed when no tenant context is active', () => {
    expect(getCurrentTenantId()).toBeNull();
    expect(isSystemContext()).toBe(false);
    expect(() => requireTenantId()).toThrow(TenantSecurityError);
    try {
      requireTenantId();
    } catch (err) {
      expect((err as TenantSecurityError).code).toBe('TENANT_CONTEXT_MISSING');
    }
  });

  it('propagates the tenant across async operations and isolates concurrent contexts', async () => {
    const first = runWithTenant('tenant-a', async () => {
      await Promise.resolve();
      return getCurrentTenantId();
    });
    const second = runWithTenant('tenant-b', async () => {
      await Promise.resolve();
      return getCurrentTenantId();
    });

    await expect(Promise.all([first, second])).resolves.toEqual(['tenant-a', 'tenant-b']);
    expect(getCurrentTenantId()).toBeNull();
  });

  it('requireTenantId returns the active tenant id', () => {
    const id = runWithTenant('tenant-a', () => requireTenantId());
    expect(id).toBe('tenant-a');
  });

  it('rejects an empty tenantId', () => {
    expect(() => runWithTenant('  ', () => undefined)).toThrow(TenantSecurityError);
  });

  it('runAsSystem sets an auditable system context with no tenantId', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    const result = runAsSystem(() => {
      expect(isSystemContext()).toBe(true);
      expect(getCurrentTenantId()).toBeNull();
      expect(() => requireTenantId()).toThrow(TenantSecurityError);
      return 'ok';
    }, 'test:system-reason');

    expect(result).toBe('ok');
    expect(isSystemContext()).toBe(false);
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged.event).toBe('tenant.system_context');
    expect(logged.reason).toBe('test:system-reason');
  });

  it('propagates the tenant context through returned promises', async () => {
    const value = await runWithTenant('tenant-a', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return getCurrentTenantId();
    });
    expect(value).toBe('tenant-a');
  });
});
