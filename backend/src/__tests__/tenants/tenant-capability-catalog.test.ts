import { describe, expect, it } from '@jest/globals';
import {
  DISABLED_TENANT_CAPABILITIES,
  TENANT_CAPABILITY,
  TENANT_CAPABILITY_KEYS,
  TENANT_CAPABILITY_SNAPSHOT_FIELDS,
  disabledCapabilitySnapshot,
  isTenantCapabilityKey,
} from '../../services/tenants/tenant-capability.catalog';

describe('tenant capability catalog', () => {
  it('includes tickets in the closed catalog and in the snapshot', () => {
    expect(TENANT_CAPABILITY_KEYS).toContain('tickets');
    expect(TENANT_CAPABILITY.tickets).toBe('tickets');
    expect(TENANT_CAPABILITY_SNAPSHOT_FIELDS.tickets).toBe('tickets');
  });

  it('keeps tickets disabled by default', () => {
    expect(DISABLED_TENANT_CAPABILITIES.tickets).toBe(false);
    expect(disabledCapabilitySnapshot().tickets).toBe(false);
  });

  it('includes campaigns and templates in the closed catalog, disabled by default', () => {
    for (const capability of ['campaigns', 'templates'] as const) {
      expect(TENANT_CAPABILITY_KEYS).toContain(capability);
      expect(TENANT_CAPABILITY_SNAPSHOT_FIELDS[capability]).toBe(capability);
      expect(DISABLED_TENANT_CAPABILITIES[capability]).toBe(false);
      expect(disabledCapabilitySnapshot()[capability]).toBe(false);
    }
  });

  it('has a snapshot field for every known capability and no unknown key', () => {
    const snapshot = disabledCapabilitySnapshot();
    for (const capability of TENANT_CAPABILITY_KEYS) {
      const field = TENANT_CAPABILITY_SNAPSHOT_FIELDS[capability];
      expect(snapshot).toHaveProperty(field);
      expect(snapshot[field]).toBe(false);
    }
    expect(Object.keys(snapshot).sort()).toEqual(
      Object.values(TENANT_CAPABILITY_SNAPSHOT_FIELDS).sort(),
    );
  });

  it('rejects unknown capabilities', () => {
    expect(isTenantCapabilityKey('tickets')).toBe(true);
    expect(isTenantCapabilityKey('billing')).toBe(false);
    expect(isTenantCapabilityKey(undefined)).toBe(false);
  });
});
