import { describe, expect, it } from '@jest/globals';
import {
  TENANT_ASSIGNABLE_PERMISSION_SLUGS,
  TENANT_OWNER_EXCLUDED_PERMISSION_SLUGS,
  TENANT_OWNER_PERMISSION_POLICY_VERSION,
  TENANT_OWNER_PERMISSION_SLUGS,
} from '../../repositories/tenant-membership.repository';

/**
 * The Owner policy is a closed allowlist, not "every tenant.* permission".
 * These invariants keep it that way when the catalogue grows.
 */
describe('tenant Owner permission policy', () => {
  it('is explicit, closed and versioned', () => {
    expect(TENANT_OWNER_PERMISSION_POLICY_VERSION).toMatch(/^tenant-owner-v\d+$/);
    expect(TENANT_OWNER_PERMISSION_SLUGS.length).toBeGreaterThan(0);
    expect(new Set(TENANT_OWNER_PERMISSION_SLUGS).size).toBe(
      TENANT_OWNER_PERMISSION_SLUGS.length,
    );
    expect(TENANT_OWNER_PERMISSION_SLUGS.every((slug) => slug.startsWith('tenant.'))).toBe(true);
  });

  it('only reuses permissions that already exist in the assignable catalogue', () => {
    const assignable = new Set(TENANT_ASSIGNABLE_PERMISSION_SLUGS);
    expect(TENANT_OWNER_PERMISSION_SLUGS.filter((slug) => !assignable.has(slug))).toEqual([]);
  });

  it('never includes restricted or externally effective operations', () => {
    for (const slug of TENANT_OWNER_EXCLUDED_PERMISSION_SLUGS) {
      expect(TENANT_OWNER_PERMISSION_SLUGS).not.toContain(slug);
    }
    expect(
      TENANT_OWNER_PERMISSION_SLUGS.filter((slug) =>
        /^tenant\.(ai|workflows|tools)\./.test(slug),
      ),
    ).toEqual([]);
    expect(
      TENANT_OWNER_PERMISSION_SLUGS.filter((slug) => /\.(send|execute)$/.test(slug)),
    ).toEqual([]);
  });
});
