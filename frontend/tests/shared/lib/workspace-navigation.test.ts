import { describe, expect, it } from 'vitest';
import {
  navDisabledReason,
  resolveNavAvailability,
  type NavGate,
  type NavGateContext,
} from '@/lib/shared/workspace-navigation';
import { disabledCapabilities } from '@/lib/shared/tenant-workspace-api';

const tenantContext: NavGateContext = {
  permissions: ['tickets.view'],
  roles: [],
  capabilities: { ...disabledCapabilities(), tickets: true },
  hasTenant: true,
};

const platformContext: NavGateContext = {
  permissions: ['tickets.view'],
  roles: ['SUPER_ADMIN'],
  capabilities: disabledCapabilities(),
  hasTenant: false,
};

describe('resolveNavAvailability', () => {
  it('hides entries whose permission or role is missing', () => {
    const permissionGate: NavGate = { requiredPermissions: ['campanas_whatsapp.view'] };
    expect(resolveNavAvailability(permissionGate, tenantContext)).toBe('hidden');

    const roleGate: NavGate = { requiredRoles: ['SUPER_ADMIN'] };
    expect(resolveNavAvailability(roleGate, tenantContext)).toBe('hidden');
    expect(resolveNavAvailability(roleGate, platformContext)).toBe('visible');
  });

  it('disables modules that are not implemented yet, regardless of permissions', () => {
    expect(resolveNavAvailability({ comingSoon: true }, platformContext)).toBe('disabled');
  });

  it('disables capability-gated modules only for a selected tenant', () => {
    const gate: NavGate = { requiredCapabilities: ['campaigns'] };
    expect(resolveNavAvailability(gate, tenantContext)).toBe('disabled');
    expect(resolveNavAvailability(gate, platformContext)).toBe('visible');
    expect(resolveNavAvailability({ requiredCapabilities: ['tickets'] }, tenantContext)).toBe(
      'visible',
    );
  });

  it('explains why an entry is disabled', () => {
    expect(navDisabledReason({ comingSoon: true }, tenantContext)).toContain('pendiente');
    expect(navDisabledReason({ requiredCapabilities: ['campaigns'] }, tenantContext)).toContain(
      'no habilitado',
    );
    expect(navDisabledReason({}, tenantContext)).toBeUndefined();
  });
});
