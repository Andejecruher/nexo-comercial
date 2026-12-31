import { ensureGlobalInternalTools } from '../../src/ai/templates/global-internal-tools';
import { runAsSystem } from '../../src/database/tenant-context';
import { seedDepartments } from './core/departments.seed';
import { seedPermissions } from './core/permissions.seed';
import { seedRolePermissions } from './core/role-permissions.seed';
import { seedRoles } from './core/roles.seed';
import { seedTenant } from './core/tenant.seed';
import { createSeedPrismaClient, type SeedPrisma } from './shared/utils';

type SeedScope = 'all' | 'core' | 'dev';

function parseScope(): SeedScope {
  const arg = process.argv[2]?.toLowerCase();
  if (arg === 'all' || arg === 'dev') return arg;
  return 'core';
}

/**
 * Catálogos globales del sistema (no pertenecen a ningún tenant):
 * roles, permisos, matriz rol-permiso y herramientas internas de IA.
 */
async function seedGlobalCatalogs(prisma: SeedPrisma): Promise<void> {
  await runAsSystem(async () => {
    await seedRoles(prisma);
    await seedPermissions(prisma);
    await seedRolePermissions(prisma);
    await prisma.$transaction(ensureGlobalInternalTools, {
      isolationLevel: 'ReadCommitted',
      timeout: 30_000,
    });
  }, 'seed:global-catalogs');
}

/** Tenant de pruebas + admin owner + departamentos base. */
async function seedTenantBase(prisma: SeedPrisma): Promise<void> {
  const tenant = await seedTenant(prisma);
  const [{ seedSuperadmin }] = await Promise.all([import('./dev/superadmin.seed')]);
  await seedSuperadmin(prisma, tenant);
  await seedDepartments(prisma, tenant);
}

/** Datos operativos/demo del tenant de pruebas: IA, línea, ciudadano, ticket, evento. */
async function seedTenantDevData(prisma: SeedPrisma): Promise<void> {
  const tenant = await seedTenant(prisma);
  const [{ seedAiModule }, { seedTenantDemoData }] = await Promise.all([
    import('./dev/ai-module.seed'),
    import('./dev/tenant-demo.seed'),
  ]);
  await seedAiModule(prisma, tenant);
  await seedTenantDemoData(prisma, tenant);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run seed in production environment.');
  }

  const scope = parseScope();
  const prisma = createSeedPrismaClient();

  try {
    console.log(`🌱 Seeding database (scope: ${scope})...`);

    if (scope === 'all' || scope === 'core') {
      await seedGlobalCatalogs(prisma);
      await seedTenantBase(prisma);
    }

    if (scope === 'all' || scope === 'dev') {
      await seedTenantDevData(prisma);
    }

    console.log('🎉 Seed complete');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
