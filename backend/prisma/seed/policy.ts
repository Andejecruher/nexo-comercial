import type { Prisma } from '@prisma/client';

const PROFILES = ['core', 'demo', 'scenarios', 'test', 'all', 'verify', 'status'] as const;
export type SeedProfile = (typeof PROFILES)[number];

export class SeedError extends Error {}

export function parseProfile(value = 'core'): SeedProfile {
  const profile = PROFILES.find((candidate) => candidate === value);
  if (!profile) throw new SeedError(`Unknown profile. Use ${PROFILES.join(', ')}.`);
  return profile;
}

export function authorizeSeed(profile: SeedProfile, env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
    throw new SeedError('Seeding requires NODE_ENV=development or test.');
  }
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? '');
  } catch {
    throw new SeedError('Set DATABASE_URL to the dedicated local PostgreSQL database.');
  }
  const database = url.pathname.slice(1);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    !/^(nexo_saas_local|nexo_seed_[a-z0-9_]{1,40})$/.test(database) ||
    database !== env.NEXO_SEED_DATABASE ||
    url.search || url.hash
  ) {
    throw new SeedError('Unauthorized destination: use literal loopback, a dedicated database name and no URL options.');
  }
  if ((profile === 'core' || profile === 'all') && env.NEXO_SEED_ALLOW_CORE !== '1') {
    throw new SeedError('Set NEXO_SEED_ALLOW_CORE=1 to authorize system catalog writes.');
  }
  if (['demo', 'scenarios', 'all'].includes(profile)) {
    if (env.NEXO_SEED_ALLOW_DEMO !== '1') {
      throw new SeedError('Set NEXO_SEED_ALLOW_DEMO=1 to authorize synthetic data writes.');
    }
    for (const flag of [
      'TENANT_OUTBOUND_MESSAGING_ENABLED',
      'TENANT_PRIVATE_AI_EXECUTION_ENABLED',
      'TENANT_WORKFLOW_EXECUTION_ENABLED',
    ]) {
      if (env[flag] !== 'false') throw new SeedError(`${flag} must be explicitly false.`);
    }
    for (const flag of ['EXTERNAL_EFFECTS_ENABLED', 'EXTERNAL_EFFECT_RECONCILIATION_ENABLED', 'EXTERNAL_OPERATION_APPROVALS_ENABLED']) {
      if (env[flag] !== undefined && env[flag] !== 'false') {
        throw new SeedError(`${flag} must be false or unset.`);
      }
    }
  }
  if (profile === 'test' && (env.NODE_ENV !== 'test' || !database.startsWith('nexo_seed_'))) {
    throw new SeedError('Test fixtures require a dedicated nexo_seed_* test database.');
  }
  return { database, url: url.href };
}

export async function assertDatabase(tx: Prisma.TransactionClient, database: string) {
  const [target] = await tx.$queryRaw<{ name: string; marker: string | null }[]>`
    SELECT datname AS name, shobj_description(oid, 'pg_database') AS marker
    FROM pg_database WHERE datname = current_database()
  `;
  if (target?.name !== database || target.marker !== 'nexo:seed:local:v1') {
    throw new SeedError('The database owner must mark the dedicated PostgreSQL database for local seeding.');
  }
}
