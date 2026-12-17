import { Prisma, PrismaClient } from '@prisma/client';
import { config } from 'dotenv';
import { counts, prepareTenant, seedAdmin, seedPassword } from './accounts';
import type { Counts } from './accounts';
import { seedClock, seedPlans, seedSubscription } from './billing';
import { seedCatalog } from './catalog';
import { seedBaseDepartments } from './core/departments.seed';
import { seedNeighborhoods } from './core/neighborhoods.seed';
import { PERMISSIONS, seedPermissions } from './core/permissions.seed';
import { seedRolePermissions } from './core/role-permissions.seed';
import { PANEL_ROLES, seedRoles } from './core/roles.seed';
import { demoDate, liveTenants, namespace, scenarioTenants, seedId } from './dataset';
import { createHash } from 'node:crypto';
import { INTERNAL_PROVIDER_ID } from '../../src/services/budgets/resource-budget.catalog';
import type { ResourceBudgetOperation, ResourceBudgetUnit } from '../../src/services/budgets/resource-budget.catalog';
import { seedInventory } from './inventory';
import { assertDatabase, authorizeSeed, parseProfile, SeedError } from './policy';
import type { SeedProfile } from './policy';
import { seedStatus, verifySeed } from './verify';
import { seedWorkspace } from './workspace';

async function progress(label: string, run: () => Promise<Counts>) {
  const start = performance.now();
  console.log(`${label}: started`);
  const { created, reused, skipped } = await run();
  console.log(`${label}: created=${created} reused=${reused} skipped=${skipped} durationMs=${Math.round(performance.now() - start)}`);
}

async function seedCore(prisma: PrismaClient) {
  await progress('core/rbac', async () => {
    const permissionWhere = { slug: { in: PERMISSIONS.map(({ slug }) => slug) } };
    const roleWhere = { slug: { in: PANEL_ROLES.map(({ slug }) => slug) } };
    const [existingRoles, existingPermissions, beforeGrants] = await Promise.all([
      prisma.role.findMany({ where: roleWhere }), prisma.permission.findMany({ where: permissionWhere }),
      prisma.rolePermission.count({ where: { role: roleWhere, permission: permissionWhere } }),
    ]);
    if (existingPermissions.some(({ isSystem }) => !isSystem) ||
      existingRoles.some(({ slug, name }) => PANEL_ROLES.find((role) => role.slug === slug)?.name !== name)) {
      throw new SeedError('A system RBAC key is occupied by a custom role or permission.');
    }
    await seedRoles(prisma);
    await seedPermissions(prisma);
    await seedRolePermissions(prisma);
    const grants = await prisma.rolePermission.count({ where: { role: roleWhere, permission: permissionWhere } });
    return {
      created: PERMISSIONS.length - existingPermissions.length + PANEL_ROLES.length - existingRoles.length + grants - beforeGrants,
      reused: existingPermissions.length + existingRoles.length + beforeGrants, skipped: 0,
    };
  });
  await progress('core/routing', () => seedBaseDepartments(prisma));
  await progress('core/geography', () => seedNeighborhoods(prisma));
}

async function seedDemo(
  prisma: PrismaClient, profiles: ('demo' | 'scenarios')[], env: NodeJS.ProcessEnv, reference: Date,
) {
  const admin = await seedAdmin(prisma, env);
  await progress('local/platform-admin', async () => ({ created: Number(admin.created), reused: Number(!admin.created), skipped: 0 }));
  await progress('local/plans', () => seedPlans(prisma, admin.id, reference));
  for (const profile of profiles) {
    for (const key of profile === 'demo' ? liveTenants : scenarioTenants) {
      const { tenant, created } = await prepareTenant(prisma, key, env);
      await progress(`${profile}/${key}/tenant`, async () => ({ created: Number(created), reused: Number(!created), skipped: 0 }));
      await progress(`${profile}/${key}/subscription`, async () => {
        const created = await seedSubscription(prisma, key, tenant, admin.id, reference);
        return { created: Number(created), reused: Number(!created), skipped: 0 };
      });
      await progress(`${profile}/${key}/workspace`, () => seedWorkspace(prisma, key, tenant.id));
      await progress(`${profile}/${key}/budget`, async () => {
        const operation: ResourceBudgetOperation = 'document.process';
        const unit: ResourceBudgetUnit = 'document_pages';
        const data = {
          id: seedId('budget', key), tenantId: tenant.id, providerId: INTERNAL_PROVIDER_ID,
          operation, unit,
          limitAmount: 100n, periodKind: 'monthly' as const, effectiveFrom: demoDate,
          status: 'disabled' as const, createdBy: admin.id,
          policyDigest: createHash('sha256').update(`${namespace}:${key}:budget:1`).digest('hex'),
        };
        const inserted = await prisma.resourceBudgetPolicy.createMany({ data: [data], skipDuplicates: true });
        return { created: inserted.count, reused: 1 - inserted.count, skipped: 0 };
      });
      if (profile === 'demo') {
        await progress(`${profile}/${key}/inventory`, () => seedInventory(prisma, key, tenant.id));
        await progress(`${profile}/${key}/catalog`, () => seedCatalog(prisma, key, tenant, env));
      }
    }
  }
}

export async function runSeed(profile: SeedProfile, env: NodeJS.ProcessEnv = process.env) {
  const start = performance.now();
  const target = authorizeSeed(profile, env);
  const catalogRoot = env.CATALOG_IMAGE_LOCAL_DIR;
  if (catalogRoot?.includes('\0')) throw new SeedError('Invalid local catalog storage path.');
  const demo = profile === 'demo' || profile === 'scenarios' || profile === 'all';
  const reference = demo ? seedClock(env) : new Date();
  if (demo) {
    seedPassword(env, 'NEXO_SEED_OWNER_PASSWORD');
    if (profile !== 'scenarios') seedPassword(env, 'NEXO_SEED_MEMBER_PASSWORD');
    if (env.NEXO_SEED_ADMIN_PASSWORD) seedPassword(env, 'NEXO_SEED_ADMIN_PASSWORD');
  }
  console.log(`Seed profile=${profile} database=${target.database}; checking database authorization.`);
  const prisma = new PrismaClient({ datasourceUrl: target.url });
  try {
    if (profile === 'verify' || profile === 'status' || profile === 'test') {
      const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
        await assertDatabase(tx, target.database);
        if (profile === 'verify') return verifySeed(tx, env);
        if (profile === 'status') return seedStatus(tx);
        return [{ fixtures: 'owned by Jest suites', rowsWritten: 0 }];
      }, { timeout: 30_000 });
      console.log(JSON.stringify(rows, undefined, 2));
    } else {
      // The transaction holds the database-local lock across modules. The
      // independent connection allows services to commit their own aggregates.
      const lock = new PrismaClient({ datasourceUrl: target.url });
      try {
        await lock.$transaction(async (tx) => {
          await assertDatabase(tx, target.database);
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${namespace}, 0))`;
          if (profile === 'core' || profile === 'all') await seedCore(prisma);
          if (demo) await seedDemo(prisma, profile === 'all' ? ['demo', 'scenarios'] : [profile], env, reference);
        }, { timeout: 180_000 });
      } finally {
        await lock.$disconnect();
      }
    }
    console.log(`Seed profile=${profile} complete durationMs=${Math.round(performance.now() - start)}.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  config();
  Promise.resolve().then(() => runSeed(parseProfile(process.argv[2]))).catch((error: unknown) => {
    // Prisma diagnostics may include full invocation values, including hashes
    // and connection details. Never print raw errors or stack traces.
    const reason = error instanceof SeedError ? error.message
      : error instanceof Prisma.PrismaClientKnownRequestError ? `Database rejected the active module (${error.code}).`
      : error instanceof Prisma.PrismaClientInitializationError ? 'Cannot connect to the authorized PostgreSQL target.'
      : 'The active module failed. Check migrations, permissions and local storage configuration.';
    console.error(`Seed failed: ${reason}`);
    process.exitCode = 1;
  });
}
