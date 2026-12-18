import { describe, expect, it } from '@jest/globals';
import { TenantStatus } from '@prisma/client';
import {
  TENANT_DEFAULT_PRIMARY_COLOR,
  TENANT_DEFAULT_SECONDARY_COLOR,
} from '../../services/tenants/tenant.contract';
import {
  toUserTenantMembershipDto,
  type MembershipProjectionSource,
} from '../../services/tenants/tenant.mapper';
import type { TenantLogoService } from '../../services/tenants/tenant-logo.service';

const TENANT = '11111111-1111-4111-8111-111111111111';
const LOGO_KEY = `tenants/${TENANT}/branding/22222222-2222-4222-8222-222222222222.webp`;

const logo: Pick<TenantLogoService, 'publicUrl'> = {
  publicUrl: (key) => `https://cdn.test/${key}`,
};

function source(overrides: Partial<MembershipProjectionSource> = {}): MembershipProjectionSource {
  return {
    tenant: {
      id: TENANT,
      name: 'Nexo Demo',
      slug: 'nexo-demo',
      status: TenantStatus.active,
      branding: {
        primaryColor: '#123456',
        secondaryColor: '#654321',
        logoStorageKey: LOGO_KEY,
      },
    },
    isOwner: true,
    role: { name: 'Super Admin' },
    ...overrides,
  };
}

describe('toUserTenantMembershipDto', () => {
  it('projects the tenant, its branding, the logo URL and the membership role', () => {
    expect(toUserTenantMembershipDto(source(), logo)).toEqual({
      tenant: {
        id: TENANT,
        name: 'Nexo Demo',
        slug: 'nexo-demo',
        status: TenantStatus.active,
      },
      branding: {
        primaryColor: '#123456',
        secondaryColor: '#654321',
        logoUrl: `https://cdn.test/${LOGO_KEY}`,
      },
      isOwner: true,
      role: 'Super Admin',
    });
  });

  it('falls back to platform colors when a historical tenant has no branding', () => {
    const result = toUserTenantMembershipDto(
      source({
        tenant: {
          id: TENANT,
          name: 'Legacy',
          slug: 'legacy',
          status: TenantStatus.pending,
          branding: null,
        },
        isOwner: false,
        role: null,
      }),
      logo,
    );

    expect(result.branding).toEqual({
      primaryColor: TENANT_DEFAULT_PRIMARY_COLOR,
      secondaryColor: TENANT_DEFAULT_SECONDARY_COLOR,
    });
    expect(result.branding).not.toHaveProperty('logoUrl');
    expect(result.isOwner).toBe(false);
    expect(result.role).toBeNull();
  });

  it('omits the logo URL when branding exists but no logo was uploaded', () => {
    const result = toUserTenantMembershipDto(
      source({
        tenant: {
          id: TENANT,
          name: 'Nexo Demo',
          slug: 'nexo-demo',
          status: TenantStatus.active,
          branding: {
            primaryColor: '#123456',
            secondaryColor: '#654321',
            logoStorageKey: null,
          },
        },
      }),
      logo,
    );

    expect(result.branding).not.toHaveProperty('logoUrl');
  });
});
