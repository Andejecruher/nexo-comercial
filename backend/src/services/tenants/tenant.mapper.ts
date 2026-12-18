import type { TenantStatus } from '@prisma/client';
import { AppError } from '../../utils/app-error';
import type { TenantWithBranding } from '../../repositories/tenant.repository';
import { toTenantBrandingDto } from './tenant-branding.service';
import type { TenantLogoService } from './tenant-logo.service';
import {
  TENANT_DEFAULT_PRIMARY_COLOR,
  TENANT_DEFAULT_SECONDARY_COLOR,
  type TenantBaseDto,
  type TenantDto,
  type TenantOnboardingSummary,
  type TenantRegistrationReceipt,
  type UserTenantMembershipDto,
} from './tenant.contract';

type LogoUrlResolver = Pick<TenantLogoService, 'publicUrl'>;

/** Safe projection shared by the public receipt and the admin views. */
export function toTenantBaseDto(
  tenant: TenantWithBranding,
  logo: LogoUrlResolver,
): TenantBaseDto {
  if (tenant.branding === null) {
    // Tenant and branding are always created together; this would indicate data corruption.
    throw new AppError('Tenant branding is missing', 500, 'TENANT_BRANDING_MISSING');
  }
  const branding = toTenantBrandingDto(tenant.branding, logo);
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    status: tenant.status,
    branding: {
      primaryColor: branding.primaryColor,
      secondaryColor: branding.secondaryColor,
      ...(branding.logoUrl !== undefined ? { logoUrl: branding.logoUrl } : {}),
    },
    createdAt: tenant.createdAt,
  };
}

/** Full representation for platform administrators. */
export function toTenantDto(
  tenant: TenantWithBranding,
  logo: LogoUrlResolver,
): TenantDto {
  return {
    ...toTenantBaseDto(tenant, logo),
    contactEmail: tenant.contactEmail,
    ...(tenant.ownerId !== null ? { ownerId: tenant.ownerId } : {}),
    ...(tenant.contactPhone !== null ? { contactPhone: tenant.contactPhone } : {}),
    timezone: tenant.timezone,
    currency: tenant.currency,
    updatedAt: tenant.updatedAt,
  };
}

/** Input shape needed to project a membership; avoids leaking Prisma payload details. */
export interface MembershipProjectionSource {
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: TenantStatus;
    branding: {
      primaryColor: string;
      secondaryColor: string;
      logoStorageKey: string | null;
    } | null;
  };
  isOwner: boolean;
  role: { name: string } | null;
}

/**
 * Safe projection of a tenant membership for the authenticated user.
 * Historical tenants may lack branding, so platform defaults are applied.
 */
export function toUserTenantMembershipDto(
  membership: MembershipProjectionSource,
  logo: LogoUrlResolver,
): UserTenantMembershipDto {
  const branding = membership.tenant.branding;
  return {
    tenant: {
      id: membership.tenant.id,
      name: membership.tenant.name,
      slug: membership.tenant.slug,
      status: membership.tenant.status,
    },
    branding: {
      primaryColor: branding?.primaryColor ?? TENANT_DEFAULT_PRIMARY_COLOR,
      secondaryColor: branding?.secondaryColor ?? TENANT_DEFAULT_SECONDARY_COLOR,
      ...(branding?.logoStorageKey ? { logoUrl: logo.publicUrl(branding.logoStorageKey) } : {}),
    },
    isOwner: membership.isOwner,
    role: membership.role?.name ?? null,
  };
}

/** Public registration receipt: tenant plus onboarding state, never secrets. */
export function toTenantRegistrationReceipt(
  tenant: TenantWithBranding,
  logo: LogoUrlResolver,
  onboarding: TenantOnboardingSummary,
): TenantRegistrationReceipt {
  return { ...toTenantBaseDto(tenant, logo), onboarding };
}
