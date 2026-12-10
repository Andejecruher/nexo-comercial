import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { TenantOwnerMembershipBackfill } from '../../src/services/tenants/tenant-owner-membership-backfill';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      apply: { type: 'boolean' },
      'tenant-id': { type: 'string' },
      'expected-owner-id': { type: 'string' },
      after: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(`Owner membership backfill (non-production only)
Usage: pnpm tenants:backfill-owner-memberships [options]
  --dry-run                 Inspect only (default), at most 100 tenants
  --tenant-id UUID          Inspect one tenant; required with --apply
  --after UUID              Continue a dry-run from its nextCursor
  --apply                   Create one missing membership, never reactivate one
  --expected-owner-id UUID  Check exact owner binding, including dry-run; requires --tenant-id
                           Required with --apply
  --help                    Show this help
Requires an explicitly exported DATABASE_URL. No operational records are assigned.`);
    return;
  }
  // Do not load a project's ambient .env or silently select an existing database.
  if (process.env['DATABASE_URL'] === undefined || process.env['NODE_ENV'] === 'production') {
    throw new Error('An explicit non-production DATABASE_URL is required');
  }
  if (values.apply && values['dry-run']) throw new Error('Choose dry-run or apply, not both');
  const prisma = new PrismaClient();
  try {
    const result = await new TenantOwnerMembershipBackfill(prisma).run({
      apply: values.apply,
      tenantId: values['tenant-id'],
      expectedOwnerId: values['expected-owner-id'],
      after: values.after,
    });
    console.log(
      JSON.stringify({ runId: randomUUID(), operation: 'owner-membership-backfill', ...result }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  // Database errors can contain connection details: never print their raw message.
  console.error(
    JSON.stringify({
      operation: 'owner-membership-backfill',
      outcome: 'failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
    }),
  );
  process.exitCode = 1;
});
