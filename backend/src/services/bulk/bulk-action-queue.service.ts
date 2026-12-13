import { createHash } from 'crypto';
import { AppError } from '../../utils/app-error';
import { PrismaService } from '../prisma.service';
import { BulkAction } from './bulk-action.schema';

/**
 * Explicit owner of a bulk job. There is no default: the caller must decide
 * between the platform-historical path and a tenant path. A tenant owner is
 * never inferred from actorId (a user can belong to several companies).
 */
export type BulkJobOwner =
  | { kind: 'historical' }
  | { kind: 'tenant'; tenantId: string; membershipId: string };

function ownerColumns(owner: BulkJobOwner): { tenantId: string | null; membershipId: string | null } {
  return owner.kind === 'historical'
    ? { tenantId: null, membershipId: null }
    : { tenantId: owner.tenantId, membershipId: owner.membershipId };
}

export class BulkActionQueue {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(
    actorId: string,
    requestKey: string,
    payload: BulkAction,
    owner: BulkJobOwner,
  ): Promise<{ job_id: string; total: number }> {
    // The dataset is validated against the explicit owner before it is
    // persisted. A historical producer can never enqueue a private
    // conversation and a tenant producer can never enqueue a foreign one.
    const conversations = await this.prisma.conversation.findMany({
      where: { id: { in: payload.conversation_ids } },
      select: { id: true, tenantId: true },
    });
    if (conversations.length !== new Set(payload.conversation_ids).size) {
      throw AppError.notFound('Conversación no encontrada');
    }
    const expectedTenant = owner.kind === 'historical' ? null : owner.tenantId;
    if (conversations.some((conversation) => conversation.tenantId !== expectedTenant)) {
      throw AppError.forbidden('La acción masiva no puede operar fuera de su alcance');
    }

    const columns = ownerColumns(owner);
    const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const lockKey = `bulk:${columns.tenantId ?? 'historical'}:${actorId}:${requestKey}`;
    const job = await this.prisma.$transaction(async (tx) => {
      // Serializes the same owner + actor + key before any insert. The partial
      // unique indexes from migration 87 are the final arbiter.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const existing = await tx.conversationBulkJob.findFirst({
        where: { actorId, requestKey, tenantId: columns.tenantId },
        select: { id: true, payloadHash: true, tenantId: true, membershipId: true },
      });
      if (existing) return existing;
      return tx.conversationBulkJob.create({
        data: {
          actorId,
          ...columns,
          requestKey,
          payloadHash,
          payload,
          items: { create: payload.conversation_ids.map((conversationId) => ({ conversationId })) },
        },
        select: { id: true, payloadHash: true, tenantId: true, membershipId: true },
      });
    });
    if (job.payloadHash !== payloadHash)
      throw AppError.conflict('La clave de solicitud ya se usó para otra acción');
    if (job.tenantId !== columns.tenantId || job.membershipId !== columns.membershipId)
      throw AppError.conflict('La clave de solicitud ya se usó con otro propietario');
    return { job_id: job.id, total: payload.conversation_ids.length };
  }

  async status(
    actorId: string,
    id: string,
    owner: BulkJobOwner,
  ): Promise<{
    job_id: string;
    done: boolean;
    items: { conversationId: string; status: string; error: string | null }[];
  }> {
    const job = await this.prisma.conversationBulkJob.findFirst({
      where: {
        id,
        actorId,
        tenantId: owner.kind === 'historical' ? null : owner.tenantId,
      },
      select: { id: true, items: { select: { conversationId: true, status: true, error: true } } },
    });
    if (!job) throw AppError.notFound('Trabajo no encontrado');
    return {
      job_id: job.id,
      items: job.items,
      done: job.items.every((item) => !['pending', 'running'].includes(item.status)),
    };
  }
}
