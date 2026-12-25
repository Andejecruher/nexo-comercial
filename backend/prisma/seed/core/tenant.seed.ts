import { TenantStatus } from '@prisma/client';
import { runAsSystem } from '../../../src/database/tenant-context';
import { resolveTimeZone } from '../../../src/utils/timezone';
import { seedTenantSlug, type SeedPrisma } from '../shared/utils';

export interface SeedTenant {
  id: string;
  slug: string;
  name: string;
  timezone?: string;
}

const DEFAULT_PRIMARY_COLOR = '#2563EB';
const DEFAULT_SECONDARY_COLOR = '#0F172A';

/**
 * Tenant de pruebas del seed.
 *
 * - Idempotente: `upsert` por `slug` (único global).
 * - Activo, con branding propio.
 * - Se ejecuta en modo sistema porque todavía no existe contexto de tenant y
 *   `tenant_branding` es una tabla aislada por tenant.
 */
export async function seedTenant(prisma: SeedPrisma): Promise<SeedTenant> {
  const slug = seedTenantSlug();
  const name = process.env.SEED_TENANT_NAME?.trim() || 'Nexo Demo';
  const contactEmail = process.env.SEED_TENANT_CONTACT_EMAIL?.trim() || 'demo@nexocomercial.mx';
  const contactPhone = process.env.SEED_TENANT_CONTACT_PHONE?.trim();
  const timezone = resolveTimeZone(process.env.SEED_TENANT_TIMEZONE);
  const currency = process.env.SEED_TENANT_CURRENCY?.trim() || 'MXN';

  const tenant = await runAsSystem(async () => {
    const row = await prisma.tenant.upsert({
      where: { slug },
      update: {
        name,
        contactEmail,
        ...(contactPhone !== undefined ? { contactPhone } : {}),
        timezone,
        currency,
        status: TenantStatus.active,
      },
      create: {
        name,
        slug,
        contactEmail,
        ...(contactPhone !== undefined ? { contactPhone } : {}),
        timezone,
        currency,
        status: TenantStatus.active,
      },
      select: { id: true, slug: true, name: true, timezone: true },
    });

    await prisma.tenantBranding.upsert({
      where: { tenantId: row.id },
      update: {
        primaryColor: DEFAULT_PRIMARY_COLOR,
        secondaryColor: DEFAULT_SECONDARY_COLOR,
      },
      create: {
        tenantId: row.id,
        primaryColor: DEFAULT_PRIMARY_COLOR,
        secondaryColor: DEFAULT_SECONDARY_COLOR,
      },
    });

    return row;
  }, 'seed:tenant-bootstrap');

  console.log(`✅ Test tenant ready: ${tenant.slug} (${tenant.id})`);
  return tenant;
}
