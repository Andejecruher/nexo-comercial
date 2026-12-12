import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { PrismaService } from '../prisma.service';

const payloadSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      id: z.string(),
      time: z.number().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});
const valueSchema = z.object({
  message_template_id: z.union([z.string(), z.number().int().safe()]).transform(String),
  message_template_name: z.string(),
  event: z.string(),
  reason: z.string().nullish(),
});
interface ParsedTemplateUpdate {
  wabaId: string;
  templateId: string;
  templateName: string;
  status: string;
  reason?: string;
  occurredAt: Date;
  dedupeKey: string;
}
interface TemplateStreamEvent {
  id: string;
  waba_id: string;
  message_template_id: string;
  message_template_name: string;
  event: string;
  reason: string | null;
  occurred_at: string;
}
export function parseTemplateStatusUpdates(payload: unknown): ParsedTemplateUpdate[] {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.entry.flatMap((entry) =>
    entry.changes.flatMap((change) => {
      if (change.field !== 'message_template_status_update') return [];
      const value = valueSchema.safeParse(change.value);
      if (!value.success) return [];
      const v = value.data;
      return [
        {
          wabaId: entry.id,
          templateId: v.message_template_id,
          templateName: v.message_template_name,
          status: v.event,
          reason: v.reason ?? undefined,
          occurredAt: new Date((entry.time ?? Date.now() / 1000) * 1000),
          // Without an entry time do not deduplicate legitimate repeated transitions.
          dedupeKey: createHash('sha256')
            .update(JSON.stringify([entry.id, entry.time ?? Date.now(), v]))
            .digest('hex'),
        },
      ];
    }),
  );
}
export class TemplateStatusService {
  constructor(private readonly prisma: PrismaService) {}
  async ingest(payload: unknown): Promise<void> {
    const updates = parseTemplateStatusUpdates(payload);
    if (!updates.length) return;
    await this.prisma.$transaction(async (tx) => {
      // Serialize event ID allocation/commit so replay cursors cannot skip concurrent commits.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(748212031)`;
      for (const data of updates) {
        // Ownership comes from the local registry, never from the webhook body.
        const tenantId = await this.resolveOwner(tx, data);
        await tx.templateStatusEvent.upsert({
          where: { dedupeKey: data.dedupeKey },
          create: { ...data, tenantId },
          update: {},
        });
      }
    });
  }
  /**
   * The local managed-template owner wins. Otherwise the WABA owner is used
   * only when every line sharing it agrees and none is historical; an
   * ambiguous WABA stays NULL and is contained from tenant reads.
   */
  private async resolveOwner(
    tx: Prisma.TransactionClient,
    data: ParsedTemplateUpdate,
  ): Promise<string | null> {
    const template = await tx.managedTemplate.findUnique({
      where: { templateId: data.templateId },
      select: { tenantId: true },
    });
    if (template?.tenantId) return template.tenantId;
    // The ownership row is the concurrency-safe WABA authority. A NULL owner
    // means the WABA was seen on historical lines: ambiguous, never delivered
    // to a tenant.
    const ownership = await tx.wabaOwnership.findUnique({
      where: { wabaId: data.wabaId },
      select: { tenantId: true },
    });
    if (ownership) return ownership.tenantId;
    const lines = await tx.communicationLine.findMany({
      where: { whatsappBusinessAccountId: data.wabaId },
      select: { tenantId: true },
    });
    if (lines.some((line) => line.tenantId === null)) return null;
    const owners = new Set(lines.map((line) => line.tenantId).filter(Boolean));
    return owners.size === 1 ? ([...owners][0] as string) : null;
  }
  async cursor(wabaId: string): Promise<string> {
    // Legacy stream: historical events only. Private WABAs are contained by the
    // route guard in 2.6B and by this predicate as defense in depth.
    const last = await this.prisma.templateStatusEvent.findFirst({
      where: { tenantId: null, wabaId },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    return String(last?.id ?? 0);
  }
  async since(wabaId: string, cursor: string): Promise<TemplateStreamEvent[]> {
    const rows = await this.prisma.templateStatusEvent.findMany({
      where: { tenantId: null, wabaId, id: { gt: BigInt(cursor) } },
      orderBy: { id: 'asc' },
      take: 100,
    });
    return rows.map((r) => ({
      id: String(r.id),
      waba_id: r.wabaId,
      message_template_id: r.templateId,
      message_template_name: r.templateName,
      event: r.status,
      reason: r.reason,
      occurred_at: r.occurredAt.toISOString(),
    }));
  }
}
