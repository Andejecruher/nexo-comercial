/**
 * Read-only ownership report for the ticket domain (Phase 2.5B).
 *
 * This script NEVER writes. It classifies existing rows so a future backfill can
 * be authorized with evidence instead of guesses. `--apply` is rejected on
 * purpose: data ownership migration is a separate, explicit decision.
 *
 * Usage:
 *   pnpm ts-node --project scripts/tsconfig.json \
 *     scripts/migrations/ticket-tenant-ownership-report.ts [--json]
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface OwnedCount {
  category: string;
  count: number;
}

async function main(): Promise<void> {
  if (process.argv.includes('--apply')) {
    throw new Error('This report is read-only. A ticket ownership backfill requires explicit authorization.');
  }
  const asJson = process.argv.includes('--json');

  const tickets = await prisma.$queryRaw<OwnedCount[]>`
    SELECT
      CASE
        WHEN t.tenant_id IS NOT NULL
             AND (c.conversation_tenant_id IS DISTINCT FROM t.tenant_id
                  OR ci.citizen_tenant_id IS DISTINCT FROM t.tenant_id)
          THEN 'assigned_but_parents_disagree'
        WHEN t.tenant_id IS NOT NULL THEN 'assigned_consistent'
        WHEN c.conversation_tenant_id IS NOT NULL
             AND c.conversation_tenant_id = ci.citizen_tenant_id
          THEN 'unassigned_but_unambiguous'
        WHEN c.conversation_tenant_id IS NOT NULL AND ci.citizen_tenant_id IS NOT NULL
          THEN 'unassigned_parents_disagree'
        WHEN c.conversation_tenant_id IS NOT NULL OR ci.citizen_tenant_id IS NOT NULL
          THEN 'unassigned_partial_parent'
        ELSE 'historical_unassigned'
      END AS category,
      count(*)::int AS count
    FROM tickets t
    JOIN conversations c ON c.id = t.conversation_id
    JOIN citizens ci ON ci.id = t.citizen_id
    GROUP BY 1
    ORDER BY 1
  `;

  const notifications = await prisma.$queryRaw<OwnedCount[]>`
    SELECT
      CASE
        WHEN tenant_id IS NOT NULL THEN 'owned'
        WHEN ticket_id IS NOT NULL THEN 'ticket_without_owner'
        ELSE 'historical_no_ticket'
      END AS category,
      count(*)::int AS count
    FROM notifications
    GROUP BY 1
    ORDER BY 1
  `;

  const crossLinked = await prisma.$queryRaw<OwnedCount[]>`
    SELECT 'historical_ticket_with_private_parent' AS category, count(*)::int AS count
    FROM tickets t
    JOIN conversations c ON c.id = t.conversation_id
    JOIN citizens ci ON ci.id = t.citizen_id
    WHERE t.tenant_id IS NULL
      AND (c.conversation_tenant_id IS NOT NULL OR ci.citizen_tenant_id IS NOT NULL)
  `;

  const messageMismatch = await prisma.$queryRaw<OwnedCount[]>`
    SELECT 'message_ticket_owner_mismatch' AS category, count(*)::int AS count
    FROM messages m
    JOIN tickets t ON t.id = m.ticket_id
    WHERE m.tenant_id IS DISTINCT FROM t.tenant_id
  `;

  const report = {
    generatedAt: new Date().toISOString(),
    mode: 'read-only',
    tickets,
    notifications,
    crossLinked,
    messageMismatch,
    nextSteps: [
      'Review every non-zero ambiguous category before authorizing a backfill.',
      'Only unassigned_but_unambiguous rows have a reproducible owner source.',
      'VALIDATE CONSTRAINT and NOT NULL require an explicit regularization decision.',
    ],
  };

  if (asJson) {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  // eslint-disable-next-line no-console
  console.log(`Ticket ownership report (${report.generatedAt}) — read only`);
  for (const section of ['tickets', 'notifications', 'crossLinked', 'messageMismatch'] as const) {
    // eslint-disable-next-line no-console
    console.log(`\n${section}:`);
    for (const row of report[section]) {
      // eslint-disable-next-line no-console
      console.log(`  ${row.category}: ${row.count}`);
    }
  }
}

main()
  .catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
