/**
 * Repository para Conversation + ConversationMeta.
 * Encapsula toda la lógica de acceso a datos de conversaciones.
 */
import {
  AttendanceMode,
  ConversationStatus,
  MessageDirection,
  Prisma,
  TicketStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PRISMA_INTERACTIVE_TRANSACTION_OPTIONS } from '../database/transaction-options';
import { PrismaService } from '../services/prisma.service';
import { ConversationFlowState } from '../types/whatsapp.types';
import { AppError, ConflictError } from '../utils/app-error';
import { assertConversationId } from '../utils/conversation-id';
import {
  automatedControlAllowed,
  evaluateConversationalControl,
  isHumanControlState,
  returnControlTargetFlow,
  type ConversationalControlState,
} from '../config/conversational-control';
import { readConversationalControl } from './conversational-control.reader';
import type { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import {
  ConversationRealtimeAction,
  CriticalEventType,
  SocketEventName,
  type RealtimeDurableEvent,
} from '../services/realtime/realtime-event.contracts';
import {
  assertMessagingRepositoryScope,
  messagingScopeTenantId,
  requireMessagingRead,
  requireMessagingWrite,
  type MessagingRepositoryScope,
} from './messaging-scope';

export const ACTIVE_TICKET_STATUSES: TicketStatus[] = [TicketStatus.OPEN, TicketStatus.IN_PROGRESS];

export type InboxListStatus = 'active' | 'inactive';

export type ConversationListQuery = {
  cursor?: string;
  limit: number;
  citizenId?: string;
  inboxStatus?: InboxListStatus;
  departmentId?: string;
  departmentIds?: string[];
  departmentSlug?: string;
  departmentSlugs?: string[];
  communicationLineId?: string;
  search?: string;
  /**
   * Filtro multi-bot: ids de agentes IA; `null` dentro del array = "todos los
   * bots" (cualquier línea con agente activo). [] / undefined = sin restricción.
   * Se combina con OR frente a los filtros de departamento (nunca AND).
   */
  botIds?: (string | null)[];
};

/** Parámetros del handoff unificado a departamento (transferToDepartment). */
export type TransferToDepartmentParams = {
  conversationId: string;
  /** Slug del departamento destino. Si es undefined, no se pisa el actual. */
  departmentSlug?: string;
  /** Origen del handoff: 'bot', userId del agente o 'platform'/'system'. */
  transferredBy: string;
  reason?: string;
  /** userId para AuditLog.actorId (FK); null/undefined cuando no hay actor humano. */
  actorUserId?: string | null;
};

export function sanitizeConversationSearchTokens(raw: string): string[] {
  const cleaned = raw
    .replace(/[%_\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned.split(' ').filter(Boolean).slice(0, 5);
}

export function buildConversationListWhere(
  params: Omit<
    ConversationListQuery,
    'cursor' | 'limit' | 'departmentId' | 'departmentIds' | 'botIds'
  > & {
    /** Líneas con agente IA activo ya resueltas (filtro bot). */
    botLineIds?: string[];
  },
): Prisma.ConversationWhereInput {
  const and: Prisma.ConversationWhereInput[] = [];

  // Una fila por ciudadano y línea: solo la conversación canónica
  // es visible (las filas legacy duplicadas quedan ocultas).
  and.push({ isCanonical: true });

  if (params.citizenId) {
    and.push({ citizenId: params.citizenId });
  }

  if (params.inboxStatus === 'active') {
    and.push({ tickets: { some: { status: { in: ACTIVE_TICKET_STATUSES } } } });
  } else if (params.inboxStatus === 'inactive') {
    and.push({ tickets: { none: { status: { in: ACTIVE_TICKET_STATUSES } } } });
  }

  const departmentSlugs = Array.from(
    new Set(
      [params.departmentSlug, ...(params.departmentSlugs ?? [])]
        .map((slug) => slug?.trim())
        .filter((slug): slug is string => Boolean(slug)),
    ),
  );
  const departmentCond: Prisma.ConversationWhereInput | undefined =
    departmentSlugs.length > 0
      ? {
          OR: [
            { assignedDept: { in: departmentSlugs } },
            { meta: { is: { departmentSlug: { in: departmentSlugs } } } },
          ],
        }
      : undefined;

  // Filtro "atendido por bot": conversaciones cuya línea tiene agente IA activo.
  const botCond: Prisma.ConversationWhereInput | undefined =
    params.botLineIds && params.botLineIds.length > 0
      ? { meta: { is: { communicationLineId: { in: params.botLineIds } } } }
      : undefined;

  // OR entre grupos (nunca AND): la conversación entra si matchea departamento
  // O bot. Con un solo grupo activo se aplica su condición directamente.
  if (departmentCond && botCond) {
    and.push({ OR: [departmentCond, botCond] });
  } else if (departmentCond) {
    and.push(departmentCond);
  } else if (botCond) {
    and.push(botCond);
  }

  if (params.communicationLineId) {
    and.push({ meta: { is: { communicationLineId: params.communicationLineId } } });
  }

  if (params.search) {
    for (const token of sanitizeConversationSearchTokens(params.search)) {
      const digits = token.replace(/\D/g, '');
      const citizenMatch: Prisma.CitizenWhereInput[] = [
        { name: { contains: token, mode: 'insensitive' } },
        { lastName: { contains: token, mode: 'insensitive' } },
        { phone: { contains: token, mode: 'insensitive' } },
        { neighborhood: { contains: token, mode: 'insensitive' } },
      ];
      if (digits.length >= 3 && digits !== token) {
        citizenMatch.push({ phone: { contains: digits } });
      }
      and.push({ citizen: { OR: citizenMatch } });
    }
  }

  if (and.length === 0) return {};
  if (and.length === 1) return and[0] ?? {};
  return { AND: and };
}

const CONVERSATION_LIST_INCLUDE = {
  meta: true,
  assignedUser: {
    select: {
      id: true,
      fullName: true,
      email: true,
    },
  },
  messages: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      body: true,
      messageType: true,
      direction: true,
      createdAt: true,
    },
  },
  tickets: {
    where: { status: { in: ACTIVE_TICKET_STATUSES } },
    select: { id: true },
  },
  citizen: {
    select: {
      id: true,
      phone: true,
      name: true,
      lastName: true,
      email: true,
      neighborhoodId: true,
      neighborhood: true,
      createdAt: true,
    },
  },
} satisfies Prisma.ConversationInclude;

export type ConversationContext = Prisma.ConversationGetPayload<{
  include: {
    meta: true;
    citizen: {
      select: {
        id: true;
        phone: true;
        name: true;
        leadStatus: true;
      };
    };
  };
}>;

export type ConversationListItem = Prisma.ConversationGetPayload<{
  include: typeof CONVERSATION_LIST_INCLUDE;
}>;

/**
 * Motivo por el que se reactiva una conversación cerrada:
 *  - `citizen_recontact`: el ciudadano vuelve a escribir → bot activo (BOT_FLOW).
 *  - `agent`: un agente reabre la conversación → atención humana (bot silenciado).
 */
export type ReopenReason = 'citizen_recontact' | 'agent';

/** Estados y modo de atención según el motivo de reapertura. */
const REOPEN_REASON_PLAN: Record<
  ReopenReason,
  {
    flowState: ConversationFlowState;
    attendanceMode: AttendanceMode;
    botEnabled: boolean;
  }
> = {
  citizen_recontact: {
    flowState: 'BOT_FLOW',
    attendanceMode: AttendanceMode.bot,
    botEnabled: true,
  },
  agent: {
    flowState: 'HUMAN_FLOW',
    attendanceMode: AttendanceMode.human,
    botEnabled: false,
  },
};

export class ConversationRepository {
  private readonly tenantId: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: MessagingRepositoryScope,
    private readonly realtimeNotifier?: RealtimeNotifier,
  ) {
    assertMessagingRepositoryScope(scope);
    // Infrastructure scopes only resolve routing metadata; every record method
    // rejects them, so they never get a usable tenant filter.
    this.tenantId = scope.kind === 'infrastructure' ? null : messagingScopeTenantId(scope);
  }

  /**
   * @deprecated Usar `findOrCreateCanonical` con una línea explícita.
   * Conserva el contrato antiguo y delega al mismo resolver de ciclos.
   */
  async findOrCreateOpen(citizenId: string): Promise<{ id: string; status: string }> {
    const { id, status } = await this.findOrCreateCanonical(citizenId);
    return { id, status };
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    return code === 'P2002';
  }

  /**
   * Busca la conversación canónica del ciudadano en una línea (ciclo de contacto):
   * 1. Conversación OPEN existente (no cerrada) → se reutiliza (y se promueve
   *    a canónica si no lo era).
   * 2. Sin OPEN, la canónica no cerrada → se reutiliza.
   * 3. La canónica está cerrada (status closed o FSM CLOSED) → se REACTIVA la
   *    misma fila: status open, flowState BOT_FLOW, tickets activos cerrados
   *    con `cycle_restart`. El recontacto nunca crea una fila nueva ni deja el
   *    ciclo en CLOSED.
   * 4. Sin ninguna previa → se crea con meta BOT_FLOW (nace canónica).
   * El P2002 deja a los índices únicos (fila activa por canal, fila canónica
   * por ciudadano y línea) arbitrar la concurrencia: el perdedor recupera al ganador
   * por `resolveExistingCycle` y lo reactiva si está cerrado.
   * `created` es true solo cuando este caller creó la entidad; `reactivated`
   * es true solo cuando este caller reactivó el ciclo.
   */
  async findOrCreateCanonical(
    citizenId: string,
    opts?: {
      reopenReason?: ReopenReason;
      communicationLineId?: string;
      allowUnbound?: boolean;
      /** @deprecated Ownership is derived from the authorized repository scope. */
      tenantId?: string | null;
    },
  ): Promise<{ id: string; status: string; created: boolean; reactivated: boolean }> {
    requireMessagingWrite(this.scope);
    if (opts?.tenantId !== undefined && opts.tenantId !== this.tenantId) {
      throw new AppError('Conversation tenant mismatch', 403, 'MESSAGING_SCOPE_DENIED');
    }
    const reopenReason = opts?.reopenReason ?? 'citizen_recontact';
    const tenantId = this.tenantId;
    let lineId = opts?.communicationLineId ?? null;
    if (!lineId && !opts?.allowUnbound) {
      const lines = await this.prisma.communicationLine.findMany({
        where: { channel: 'whatsapp', isActive: true, tenantId: this.tenantId },
        select: { id: true },
        take: 2,
      });
      if (lines.length > 1) throw new Error('Selecciona la línea para resolver la conversación');
      lineId = lines[0]?.id ?? null;
    }
    const existing = await this.resolveExistingCycle(citizenId, reopenReason, lineId, tenantId);
    if (existing) return existing;

    try {
      const conversation = await this.prisma.conversation.create({
        data: {
          citizenId,
          communicationLineId: lineId,
          tenantId,
          status: ConversationStatus.open,
          meta: {
            create: { flowState: 'BOT_FLOW', communicationLineId: lineId, tenantId },
          },
        },
      });
      return {
        id: conversation.id,
        status: conversation.status,
        created: true,
        reactivated: false,
      };
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        // A PostgreSQL unique violation aborts an enclosing transaction. Its
        // owner must retry the whole operation, not query the aborted TX.
        if (typeof this.prisma.$transaction !== 'function') throw error;
        const winner = await this.resolveExistingCycle(citizenId, reopenReason, lineId, tenantId);
        if (winner) return winner;
      }
      throw error;
    }
  }

  /**
   * Resuelve un ciclo de contacto existente (pasos 1-3 de
   * `findOrCreateCanonical`). Devuelve null cuando no hay ninguna conversación
   * previa y corresponde crearla.
   */
  private async resolveExistingCycle(
    citizenId: string,
    reopenReason: ReopenReason,
    lineId: string | null,
    tenantId: string | null = null,
  ): Promise<{ id: string; status: string; created: boolean; reactivated: boolean } | null> {
    // `null` is the historical partition, not an unrestricted filter.
    const tenantFilter = { tenantId };
    // 1. Ciclo vivo: cualquier fila OPEN (canónica o legacy) se reutiliza.
    const open = await this.findOpenForCitizen(citizenId, lineId, tenantId);
    if (open && !this.isClosedConversation(open)) {
      if (!open.isCanonical) {
        await this.promoteToCanonical(citizenId, open.id, lineId);
      }
      return { id: open.id, status: open.status, created: false, reactivated: false };
    }

    // 2. La canónica: reactivar si está cerrada, si no reutilizar.
    const canonical = await this.prisma.conversation.findFirst({
      where: {
        citizenId,
        channel: 'whatsapp',
        communicationLineId: lineId,
        isCanonical: true,
        ...tenantFilter,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: { meta: true },
    });
    if (canonical) {
      if (this.isClosedConversation(canonical)) {
        return this.reactivateCycle(canonical.id, reopenReason);
      }
      return {
        id: canonical.id,
        status: canonical.status,
        created: false,
        reactivated: false,
      };
    }

    // 3. Sin canónica (hueco pre-backfill): la más reciente manda.
    const recent = await this.prisma.conversation.findFirst({
      where: { citizenId, channel: 'whatsapp', communicationLineId: lineId, ...tenantFilter },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      include: { meta: true },
    });
    if (!recent) return null;

    const result = this.isClosedConversation(recent)
      ? await this.reactivateCycle(recent.id, reopenReason)
      : { id: recent.id, status: recent.status, created: false, reactivated: false };
    await this.promoteToCanonical(citizenId, recent.id, lineId);
    return result;
  }

  /**
   * Reactiva un ciclo cerrado dentro de una transacción: la fila se mantiene
   * (una sola conversación por ciudadano y línea en el listado) y vuelve al estado y
   * modo de atención según `reopenReason`:
   *  - citizen_recontact → BOT_FLOW + attendance bot (IA activa).
   *  - agent             → HUMAN_FLOW + attendance human (IA silenciada).
   * Los `updateMany` con guards son idempotentes: dos reactivaciones
   * concurrentes hacen commit pero solo una reporta `reactivated: true`, así
   * el evento ticket.created no se duplica.
   */
  private async reactivateCycle(
    conversationId: string,
    reopenReason: ReopenReason,
  ): Promise<{ id: string; status: string; created: boolean; reactivated: boolean }> {
    const plan = REOPEN_REASON_PLAN[reopenReason];
    return this.canonicalTransaction(async (tx) => {
      await tx.conversation.updateMany({
        where: { id: conversationId, tenantId: this.tenantId },
        data: {
          assignedUserId: null,
          assignedDept: null,
          attendanceMode: plan.attendanceMode,
          botEnabled: plan.botEnabled,
          // Nuevo ciclo: los campos de transferencia del ciclo anterior dejan
          // de describir el handoff vigente (evita alertas falsas de "stuck").
          transferredAt: null,
          transferredBy: null,
          transferReason: null,
        },
      });
      const conversationUpdate = await tx.conversation.updateMany({
        where: { id: conversationId, tenantId: this.tenantId, status: ConversationStatus.closed },
        data: { status: ConversationStatus.open },
      });
      const metaUpdate = await tx.conversationMeta.updateMany({
        where: { conversationId, tenantId: this.tenantId, flowState: { not: plan.flowState } },
        data: {
          flowState: plan.flowState,
          version: { increment: 1 },
          lockedByUserId: null,
          lockedAt: null,
          fsmLockToken: null,
          fsmLockedAt: null,
          departmentSlug: null,
        },
      });
      // El estado bug (FSM CLOSED con status open) deja tickets abiertos en
      // la fila muerta: se cierran para que el nuevo ciclo cree el suyo.
      await this.closeActiveTicketsInTransaction(tx, conversationId, 'cycle_restart');

      const fresh = await tx.conversation.findFirstOrThrow({
        where: { id: conversationId, tenantId: this.tenantId },
      });
      return {
        id: fresh.id,
        status: fresh.status,
        created: false,
        reactivated: conversationUpdate.count > 0 || metaUpdate.count > 0,
      };
    }, PRISMA_INTERACTIVE_TRANSACTION_OPTIONS);
  }

  /**
   * Garantiza que solo `targetId` sea la fila canónica del ciudadano en esta línea. El
   * orden (demote → promote) evita violar el índice único parcial
   * `uq_conversations_canonical_per_citizen_line`.
   */
  private async promoteToCanonical(
    citizenId: string,
    targetId: string,
    lineId: string | null,
  ): Promise<void> {
    await this.canonicalTransaction(async (tx) => {
      await tx.conversation.updateMany({
        where: {
          citizenId,
          channel: 'whatsapp',
          communicationLineId: lineId,
          tenantId: this.tenantId,
          id: { not: targetId },
          isCanonical: true,
        },
        data: { isCanonical: false },
      });
      await tx.conversation.updateMany({
        where: { id: targetId, tenantId: this.tenantId },
        data: { isCanonical: true },
      });
    });
  }

  private async canonicalTransaction<T>(
    work: (tx: Prisma.TransactionClient) => Promise<T>,
    options = PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
  ): Promise<T> {
    if (typeof this.prisma.$transaction === 'function')
      return this.prisma.$transaction(work, options);
    return work(this.prisma as unknown as Prisma.TransactionClient);
  }

  /**
   * Una conversación es cerrada para reutilización cuando su status es closed o
   * su FSM quedó en CLOSED (flowState es la fuente de verdad; cubre filas
   * legacy con status open y FSM CLOSED). El recontacto tras cierre REACTIVA
   * esta misma fila: nunca se crea una fila nueva.
   */
  private isClosedConversation(conversation: {
    status: string;
    meta?: { flowState?: string } | null;
  }): boolean {
    return (
      conversation.status === ConversationStatus.closed || conversation.meta?.flowState === 'CLOSED'
    );
  }

  private async findOpenForCitizen(
    citizenId: string,
    lineId: string | null,
    tenantId: string | null = null,
  ): Promise<{
    id: string;
    status: string;
    isCanonical: boolean;
    communicationLineId: string | null;
    tenantId: string | null;
    meta?: { flowState?: string } | null;
  } | null> {
    const existing = await this.prisma.conversation.findFirst({
      where: {
        citizenId,
        channel: 'whatsapp',
        communicationLineId: lineId,
        status: ConversationStatus.open,
        tenantId,
      },
      include: { meta: true },
    });

    if (!existing) return null;

    // Crear meta si no existe (migración de datos existentes)
    if (!existing.meta) {
      await this.prisma.conversationMeta.create({
        // Keep the meta row consistent with the immutable indexed scope. Creating
        // it without this value makes the line-scope trigger read NULL as a
        // reassignment for conversations already bound before meta existed.
        data: {
          conversationId: existing.id,
          communicationLineId: existing.communicationLineId,
          tenantId: existing.tenantId,
        },
      });
    }
    return existing;
  }

  /**
   * Actualiza el flowState con optimistic locking (version).
   * Lanza error si la version no coincide (concurrent update).
   */
  async updateFlowState(
    conversationId: string,
    newState: ConversationFlowState,
    expectedVersion: number,
    opts?: {
      lockedByUserId?: string | undefined;
      departmentSlug?: string | undefined;
    },
  ): Promise<void> {
    await this.updateFlowStateInTransaction(
      this.prisma,
      conversationId,
      newState,
      expectedVersion,
      opts,
    );
  }

  async updateFlowStateInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    newState: ConversationFlowState,
    expectedVersion: number,
    opts?: {
      lockedByUserId?: string | undefined;
      departmentSlug?: string | undefined;
    },
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const humanStates: ConversationFlowState[] = ['HUMAN_FLOW', 'ESCALATED'];
    const updated = await tx.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId, version: expectedVersion },
      data: {
        flowState: newState,
        version: { increment: 1 },
        ...(opts?.lockedByUserId !== undefined ? { lockedByUserId: opts.lockedByUserId } : {}),
        ...(opts?.departmentSlug !== undefined ? { departmentSlug: opts.departmentSlug } : {}),
        ...(humanStates.includes(newState) ? { handoverAt: new Date() } : { handoverAt: null }),
        ...(newState === 'CLOSED'
          ? { lockedByUserId: null, lockedAt: null, departmentSlug: null }
          : {}),
      },
    });

    if (updated.count === 0) {
      throw new Error(
        `Optimistic lock failed for conversation ${conversationId} at version ${expectedVersion}`,
      );
    }
  }

  /**
   * Lee el contexto completo de una conversación.
   */
  async getConversationContext(conversationId: string): Promise<ConversationContext | null> {
    return this.getConversationContextInTransaction(this.prisma, conversationId);
  }

  async getConversationContextInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ): Promise<ConversationContext | null> {
    requireMessagingRead(this.scope);
    assertConversationId(conversationId);
    return tx.conversation.findFirst({
      where: { id: conversationId, tenantId: this.tenantId },
      include: {
        meta: true,
        citizen: { select: { id: true, phone: true, name: true, leadStatus: true } },
      },
    });
  }

  async bindCommunicationLine(conversationId: string, communicationLineId: string): Promise<void> {
    requireMessagingWrite(this.scope);
    assertConversationId(conversationId);
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: this.tenantId },
      select: { communicationLineId: true },
    });

    if (!conversation) {
      throw new Error(`Conversation ${conversationId} not found`);
    }

    if (
      conversation.communicationLineId !== null &&
      conversation.communicationLineId !== communicationLineId
    ) {
      // The indexed scope is authoritative. Do not attempt a meta write that the
      // trigger would reject as a reassignment.
      throw new ConflictError('La conversación pertenece a otra línea');
    }

    // The database trigger synchronizes the indexed scope for the first binding.
    // When scope is already bound to this same line, this only repairs a missing
    // legacy meta value; it never changes the established conversation line.
    await this.prisma.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId, communicationLineId: null },
      data: { communicationLineId },
    });
    const context = await this.getCommunicationLineContext(conversationId);
    if (context.communicationLineId !== communicationLineId) {
      // Conflicto de negocio determinista: reintentar no reasigna la línea.
      throw new ConflictError('La conversación pertenece a otra línea');
    }
  }

  async getCommunicationLineContext(conversationId: string): Promise<{
    communicationLineId?: string;
    externalIdentifier?: string;
  }> {
    requireMessagingRead(this.scope);
    const meta = await this.prisma.conversationMeta.findFirst({
      where: { conversationId, tenantId: this.tenantId },
      select: {
        communicationLineId: true,
        communicationLine: {
          select: {
            externalIdentifier: true,
          },
        },
      },
    });

    return {
      ...(typeof meta?.communicationLineId === 'string'
        ? { communicationLineId: meta.communicationLineId }
        : {}),
      ...(typeof meta?.communicationLine?.externalIdentifier === 'string'
        ? { externalIdentifier: meta.communicationLine.externalIdentifier }
        : {}),
    };
  }

  /**
   * Line lookups are routing/identity reads. They are allowed with an
   * infrastructure scope (tenant not known yet) or with a normal read scope,
   * in which case the line is restricted to the scope's tenant.
   */
  private lineLookupTenantFilter(): { tenantId?: string | null } {
    assertMessagingRepositoryScope(this.scope);
    if (this.scope.kind === 'infrastructure') return {};
    requireMessagingRead(this.scope);
    return { tenantId: this.tenantId };
  }

  findActiveCommunicationLineById(id: string): Promise<{ id: string } | null> {
    return this.prisma.communicationLine.findFirst({
      where: { id, channel: 'whatsapp', isActive: true, ...this.lineLookupTenantFilter() },
      select: { id: true },
    });
  }

  /**
   * Resolves the receiving line for an inbound webhook from the Meta
   * `phoneNumberId`. The provider identifier must map to exactly one active
   * WhatsApp line before any tenant is known. Legacy lines that only carry
   * `externalIdentifier` are still accepted, but an ambiguous match is rejected
   * (never "first wins").
   */
  async resolveInboundLine(phoneNumberId: string): Promise<{
    id: string;
    tenantId: string | null;
    externalIdentifier: string;
  } | null> {
    if (!phoneNumberId) return null;
    const matches = await this.prisma.communicationLine.findMany({
      where: {
        channel: 'whatsapp',
        isActive: true,
        ...this.lineLookupTenantFilter(),
        OR: [{ whatsappPhoneNumberId: phoneNumberId }, { externalIdentifier: phoneNumberId }],
      },
      select: { id: true, tenantId: true, externalIdentifier: true },
      take: 2,
    });
    if (matches.length === 0) return null;
    if (matches.length > 1) {
      throw new AppError(
        'Configuración de línea ambigua para el número receptor',
        409,
        'AMBIGUOUS_COMMUNICATION_LINE',
      );
    }
    return matches[0];
  }

  findActiveCommunicationLineByExternalIdentifier(externalIdentifier: string): Promise<{
    id: string;
    externalIdentifier: string;
  } | null> {
    return this.prisma.communicationLine.findFirst({
      where: {
        channel: 'whatsapp',
        externalIdentifier,
        isActive: true,
        ...this.lineLookupTenantFilter(),
      },
      select: {
        id: true,
        externalIdentifier: true,
      },
    });
  }

  async findDepartmentSlugsByIds(departmentIds: string[]): Promise<string[]> {
    requireMessagingRead(this.scope);
    const departments = await this.prisma.department.findMany({
      where: { id: { in: departmentIds }, isActive: true, tenantId: this.tenantId },
      select: { slug: true },
    });
    return departments.map((department) => department.slug);
  }

  /**
   * Líneas cuya atención IA está activa (línea → agente, relación 1:1).
   * `botAgentIds` limita a los agentes seleccionados; `null` dentro del array
   * incluye TODAS las líneas con agente activo (unión, por eso domina sobre los
   * ids). Sin argumento o array vacío equivale a "todas" (back-compat).
   */
  async findBotLineIds(botAgentIds?: (string | null)[]): Promise<string[]> {
    requireMessagingRead(this.scope);
    const selected = (botAgentIds ?? []).filter((id): id is string => typeof id === 'string');
    const includeAll =
      botAgentIds === undefined || botAgentIds.length === 0 || botAgentIds.includes(null);
    const lines = await this.prisma.communicationLine.findMany({
      where: {
        tenantId: this.tenantId,
        agent: { isActive: true },
        ...(includeAll ? { agentId: { not: null } } : { agentId: { in: selected } }),
      },
      select: { id: true },
    });
    return lines.map((line) => line.id);
  }

  /**
   * Agente IA activo por línea, batcheado para la página del listado
   * (deriva el campo `botAgent` del DTO sin N+1).
   */
  async findBotAgentsByLineIds(
    lineIds: string[],
  ): Promise<Map<string, { id: string; name: string }>> {
    requireMessagingRead(this.scope);
    const byLine = new Map<string, { id: string; name: string }>();
    if (lineIds.length === 0) return byLine;
    const lines = await this.prisma.communicationLine.findMany({
      where: { id: { in: lineIds }, tenantId: this.tenantId, agent: { isActive: true } },
      select: { id: true, agent: { select: { id: true, name: true } } },
    });
    for (const line of lines) {
      if (line.agent) byLine.set(line.id, { id: line.agent.id, name: line.agent.name });
    }
    return byLine;
  }

  async listWithContext(
    params: ConversationListQuery,
  ): Promise<{ items: ConversationListItem[]; hasNextPage: boolean }> {
    requireMessagingRead(this.scope);
    const departmentIds = Array.from(
      new Set([params.departmentId, ...(params.departmentIds ?? [])].filter(Boolean)),
    ) as string[];
    let departmentSlugs = params.departmentSlugs ?? [];
    if (departmentIds.length > 0) {
      const resolved = await this.findDepartmentSlugsByIds(departmentIds);
      departmentSlugs = [...departmentSlugs, ...resolved];
    }

    // Filtro bot: resolver líneas con agente IA activo.
    let botLineIds: string[] | undefined;
    if (params.botIds && params.botIds.length > 0) {
      botLineIds = await this.findBotLineIds(params.botIds);
    }

    // OR entre grupos: un grupo que resuelve vacío se descarta, el otro sigue
    // activo. Página vacía solo cuando el usuario pidió filtrar y ningún grupo
    // solicitado puede matchear (ambos inactivos).
    const deptRequested =
      Boolean(params.departmentSlug) ||
      (params.departmentSlugs?.length ?? 0) > 0 ||
      departmentIds.length > 0;
    const botRequested = Boolean(params.botIds?.length);
    const deptActive = departmentSlugs.length > 0;
    const botActive = (botLineIds?.length ?? 0) > 0;
    if ((deptRequested || botRequested) && !deptActive && !botActive) {
      return { items: [], hasNextPage: false };
    }

    const where: Prisma.ConversationWhereInput = {
      ...buildConversationListWhere({
        citizenId: params.citizenId,
        inboxStatus: params.inboxStatus,
        departmentSlug: params.departmentSlug,
        departmentSlugs,
        communicationLineId: params.communicationLineId,
        search: params.search,
        botLineIds,
      }),
      tenantId: this.tenantId,
    };

    const rows = await this.prisma.conversation.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: params.limit + 1,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
      include: CONVERSATION_LIST_INCLUDE,
    });

    const hasNextPage = rows.length > params.limit;
    const items = hasNextPage ? rows.slice(0, params.limit) : rows;
    return { items, hasNextPage };
  }

  async applyAssignment(params: {
    conversationId: string;
    userId: string;
    departmentSlug?: string;
    lockMeta?: boolean;
    setLockedAt?: boolean;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.applyAssignmentInTransaction(tx, params);
    });
  }

  async applyAssignmentInTransaction(
    tx: Prisma.TransactionClient,
    params: {
      conversationId: string;
      userId: string;
      departmentSlug?: string;
      lockMeta?: boolean;
      setLockedAt?: boolean;
    },
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    // Serializes concurrent assignment/handover on the same conversation. Two
    // operators taking it at once cannot both leave an active assignment.
    const owned = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM conversations
      WHERE id = ${params.conversationId}::uuid
        AND conversation_tenant_id IS NOT DISTINCT FROM ${this.tenantId}::uuid
      FOR UPDATE`;
    if (owned.length === 0) throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');

    await tx.assignment.updateMany({
      where: {
        conversationId: params.conversationId,
        tenantId: this.tenantId,
        isActive: true,
      },
      data: { isActive: false, releasedAt: new Date() },
    });

    await tx.assignment.create({
      data: {
        conversationId: params.conversationId,
        tenantId: this.tenantId,
        userId: params.userId,
        departmentSlug: params.departmentSlug,
      },
    });

    await tx.conversation.update({
      where: { id: params.conversationId },
      data: {
        assignedUserId: params.userId,
        assignedDept: params.departmentSlug ?? null,
        attendanceMode: AttendanceMode.human,
        botEnabled: false,
      },
    });

    if (params.lockMeta) {
      await tx.conversationMeta.updateMany({
        where: { conversationId: params.conversationId, tenantId: this.tenantId },
        data: {
          lockedByUserId: params.userId,
          ...(params.setLockedAt ? { lockedAt: new Date() } : {}),
        },
      });
    }
  }

  async updateConversationStatus(
    conversationId: string,
    status: ConversationStatus,
  ): Promise<void> {
    await this.updateConversationStatusInTransaction(this.prisma, conversationId, status);
  }

  async updateConversationStatusInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    status: ConversationStatus,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const result = await tx.conversation.updateMany({
      where: { id: conversationId, tenantId: this.tenantId },
      data: { status },
    });
    if (result.count === 0) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }
  }

  async clearInboxOwnership(conversationId: string): Promise<void> {
    await this.clearInboxOwnershipInTransaction(this.prisma, conversationId);
  }

  async clearInboxOwnershipInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const now = new Date();
    const result = await tx.conversation.updateMany({
      where: { id: conversationId, tenantId: this.tenantId },
      data: { assignedUserId: null, assignedDept: null },
    });
    if (result.count === 0) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }
    await tx.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId },
      data: { lockedByUserId: null, lockedAt: null, departmentSlug: null },
    });
    await tx.assignment.updateMany({
      where: { conversationId, tenantId: this.tenantId, isActive: true },
      data: { isActive: false, releasedAt: now },
    });
  }

  /** Libera todo control humano/BOT sobre la conversación (transferencia a IA). */
  async releaseOwnership(conversationId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.releaseOwnershipInTransaction(tx, conversationId);
    });
  }

  async releaseOwnershipInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const now = new Date();
    const result = await tx.conversation.updateMany({
      where: { id: conversationId, tenantId: this.tenantId },
      data: {
        assignedUserId: null,
        assignedDept: null,
        attendanceMode: AttendanceMode.bot,
        botEnabled: true,
        // Deja de describir el handoff a departamento: la IA vuelve a estar al mando.
        transferredAt: null,
        transferredBy: null,
        transferReason: null,
      },
    });
    if (result.count === 0) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }
    await tx.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId },
      data: {
        lockedByUserId: null,
        lockedAt: null,
        departmentSlug: null,
        handoverAt: null,
      },
    });
    await tx.assignment.updateMany({
      where: { conversationId, tenantId: this.tenantId, isActive: true },
      data: { isActive: false, releasedAt: now },
    });
  }

  /**
   * Pone la conversación bajo control de un departamento sin dueño humano
   * (DEPARTMENT_ROUTING). Delega en el handoff unificado transferToDepartment.
   */
  async setDepartmentControl(
    conversationId: string,
    departmentSlug: string,
    performedBy?: string,
  ): Promise<void> {
    await this.transferToDepartment({
      conversationId,
      departmentSlug,
      transferredBy: performedBy ?? 'platform',
      reason: 'platform_transfer',
      actorUserId: performedBy,
    });
  }

  async setDepartmentControlInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    departmentSlug: string,
    performedBy?: string,
  ): Promise<void> {
    await this.transferToDepartmentInTransaction(tx, {
      conversationId,
      departmentSlug,
      transferredBy: performedBy ?? 'platform',
      reason: 'platform_transfer',
      actorUserId: performedBy,
    });
  }

  /**
   * Handoff unificado a departamento — única autoridad que mueve una conversación
   * a atención humana por departamento. En una sola transacción:
   *  - bloquea la fila (SELECT ... FOR UPDATE) para serializar handoffs concurrentes,
   *  - libera asignaciones activas y limpia locks de meta,
   *  - fija `assignedDept` + `attendanceMode=human` + `botEnabled=false`,
   *  - marca `transferredAt/By/Reason`,
   *  - inserta el evento de auditoría TRANSFERRED_TO_DEPARTMENT.
   *
   * `transferredBy` es 'bot' cuando el handoff lo origina la IA, el userId del
   * agente cuando lo origina la plataforma, o 'platform'/'system' sin actor.
   */
  async transferToDepartment(params: TransferToDepartmentParams): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.transferToDepartmentInTransaction(tx, params);
    }, PRISMA_INTERACTIVE_TRANSACTION_OPTIONS);
  }

  async transferToDepartmentInTransaction(
    tx: Prisma.TransactionClient,
    params: TransferToDepartmentParams,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const { conversationId, departmentSlug, transferredBy, reason, actorUserId } = params;
    const now = new Date();

    // Serializa handoffs concurrentes sobre la misma conversación y confirma
    // que la fila pertenece al tenant autorizado.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM conversations
      WHERE id = ${conversationId}::uuid
        AND conversation_tenant_id IS NOT DISTINCT FROM ${this.tenantId}::uuid
      FOR UPDATE`;
    if (locked.length === 0) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }

    await tx.assignment.updateMany({
      where: { conversationId, tenantId: this.tenantId, isActive: true },
      data: { isActive: false, releasedAt: now },
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        assignedUserId: null,
        ...(departmentSlug !== undefined ? { assignedDept: departmentSlug } : {}),
        attendanceMode: AttendanceMode.human,
        botEnabled: false,
        transferredAt: now,
        transferredBy,
        transferReason: reason ?? null,
      },
    });

    await tx.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId },
      data: {
        lockedByUserId: null,
        lockedAt: null,
        ...(departmentSlug !== undefined ? { departmentSlug } : {}),
        handoverAt: null,
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: actorUserId ?? null,
        action: 'conversation.transferred_to_department',
        targetType: 'Conversation',
        targetId: conversationId,
        metadata: {
          departmentSlug: departmentSlug ?? null,
          transferredBy,
          reason: reason ?? null,
        },
      },
    });
  }

  /**
   * Explicit return of control to the bot (Phase 2.8E.2).
   *
   * One transaction: lock the conversation and its meta row, derive the control
   * state from persisted facts, refuse unknown/closed states, clear human
   * ownership and the handover marker, move the flow only through an existing
   * FSM edge, park pending inbound events as evidence, audit, and (optionally)
   * write the durable realtime event. It never resumes a workflow, revives a
   * run, resets a deadline or grants a permission.
   */
  async returnControlToAutomation(params: {
    conversationId: string;
    actorUserId: string;
    reason?: string;
  }): Promise<{
    changed: boolean;
    previousState: ConversationalControlState;
    currentState: ConversationalControlState;
  }> {
    return this.prisma.$transaction(
      async (tx) => {
        requireMessagingWrite(this.scope);
        const [locked] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM conversations
          WHERE id = ${params.conversationId}::uuid
            AND conversation_tenant_id IS NOT DISTINCT FROM ${this.tenantId}::uuid
          FOR UPDATE`;
        if (!locked) {
          throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
        }
        const [meta] = await tx.$queryRaw<
          { version: number; flowState: string | null }[]
        >`
          SELECT version, flow_state::text AS "flowState"
          FROM conversation_meta
          WHERE conversation_id = ${params.conversationId}::uuid
            AND tenant_id IS NOT DISTINCT FROM ${this.tenantId}::uuid
          FOR UPDATE`;
        const control = await readConversationalControl(
          tx,
          params.conversationId,
          this.tenantId ?? undefined,
        );
        if (!control || !meta) {
          throw new AppError(
            'Conversation control state is inconsistent',
            409,
            'CONVERSATION_CONTROL_INCONSISTENT',
          );
        }
        if (control.state === 'closed') {
          throw new AppError('Conversation is closed', 409, 'CONVERSATION_CLOSED');
        }
        if (control.state === 'inconsistent') {
          throw new AppError(
            'Conversation control state is inconsistent',
            409,
            'CONVERSATION_CONTROL_INCONSISTENT',
          );
        }
        if (automatedControlAllowed(control.state)) {
          return {
            changed: false,
            previousState: control.state,
            currentState: control.state,
          };
        }
        if (!isHumanControlState(control.state)) {
          throw new AppError(
            'Conversation control state is inconsistent',
            409,
            'CONVERSATION_CONTROL_INCONSISTENT',
          );
        }
        const target = returnControlTargetFlow(meta.flowState);
        if (!target) {
          throw new AppError(
            'Conversation control state is inconsistent',
            409,
            'CONVERSATION_CONTROL_INCONSISTENT',
          );
        }

        await tx.conversation.update({
          where: { id: params.conversationId },
          data: {
            attendanceMode: AttendanceMode.bot,
            botEnabled: true,
            assignedUserId: null,
            assignedDept: null,
            transferredAt: null,
            transferredBy: null,
            transferReason: null,
          },
        });
        await tx.assignment.updateMany({
          where: {
            conversationId: params.conversationId,
            tenantId: this.tenantId,
            isActive: true,
          },
          data: { isActive: false, releasedAt: new Date() },
        });
        if (meta.flowState !== target) {
          await this.updateFlowStateInTransaction(
            tx,
            params.conversationId,
            target,
            meta.version,
          );
        }
        await tx.conversationMeta.updateMany({
          where: { conversationId: params.conversationId, tenantId: this.tenantId },
          data: {
            lockedByUserId: null,
            lockedAt: null,
            departmentSlug: null,
            handoverAt: null,
          },
        });

        // Events received while a human owned the conversation are kept as
        // evidence but can never resume a wait after control returns. Returning
        // control must not replay the past.
        const parked = await tx.$executeRaw`
          UPDATE workflow_event_inbox
          SET status = 'rejected', rejected_at = clock_timestamp(),
              rejection_reason = 'human_control_returned'
          WHERE tenant_id = ${this.tenantId}::uuid
            AND status = 'pending'
            AND producer = 'inbound_provider'
            AND resource_kind = 'conversation'
            AND resource_id = ${params.conversationId}::uuid`;

        const occurredAt = new Date().toISOString();
        await tx.auditLog.create({
          data: {
            actorId: params.actorUserId,
            action: 'conversation.control_returned',
            targetType: 'Conversation',
            targetId: params.conversationId,
            metadata: {
              previousState: control.state,
              nextState: 'automated',
              previousFlowState: meta.flowState,
              nextFlowState: target,
              parkedInboundEvents: Number(parked),
              reason: params.reason?.slice(0, 200) ?? null,
            },
          },
        });

        if (this.realtimeNotifier) {
          const event: RealtimeDurableEvent = {
            eventId: randomUUID(),
            correlationId: `control-return-${params.conversationId}-${Date.now()}`,
            schemaVersion: 1,
            eventType: CriticalEventType.ConversationHandover,
            socketEventName: SocketEventName.ConversationHandover,
            occurredAt,
            source: 'conversation.repository',
            conversationId: params.conversationId,
            action: ConversationRealtimeAction.Handover,
            conversationPatch: {
              id: params.conversationId,
              flowState: target,
              assignedUserId: null,
              assignedDept: null,
              updatedAt: occurredAt,
            },
            inboxPatch: {
              flowState: target,
              assignedUserId: null,
              assignedDept: null,
            },
            notificationPatch: {
              type: 'conversation.control.returned',
              conversationId: params.conversationId,
            },
          };
          await this.realtimeNotifier.notifyCritical(
            tx as unknown as Parameters<RealtimeNotifier['notifyCritical']>[0],
            event,
          );
        }

        return {
          changed: true,
          previousState: control.state,
          currentState: evaluateConversationalControl({
            ...control.facts,
            attendanceMode: 'bot',
            botEnabled: true,
            flowState: target,
            handoverAt: null,
          }),
        };
      },
      PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
    );
  }

  /** Registra el origen del último handoff en ConversationMeta (trazabilidad). */
  async setHandoffKind(conversationId: string, handoffKind: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.setHandoffKindInTransaction(tx, conversationId, handoffKind);
    });
  }

  /**
   * Fija el modo de atención de una conversación (bot/human) y su kill-switch.
   * Independiente del flowState: un BOT_FLOW con attendance human silencia al bot.
   */
  async setAttendanceMode(
    conversationId: string,
    attendanceMode: AttendanceMode,
    botEnabled: boolean,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const result = await this.prisma.conversation.updateMany({
      where: { id: conversationId, tenantId: this.tenantId },
      data: { attendanceMode, botEnabled },
    });
    if (result.count === 0) {
      throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    }
  }

  async setHandoffKindInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    handoffKind: string,
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    await tx.conversationMeta.updateMany({
      where: { conversationId, tenantId: this.tenantId },
      data: { handoffKind },
    });
  }

  /** Actualiza la asignación del ticket activo (si existe) dentro de una transacción. */
  async updateActiveTicketInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    data: { userId?: string | null; departmentSlug?: string | null },
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const active = await tx.ticket.findFirst({
      where: {
        conversationId,
        conversation: { tenantId: this.tenantId },
        status: { in: ACTIVE_TICKET_STATUSES },
      },
      select: { id: true },
    });
    if (!active) return;
    await tx.ticket.update({
      where: { id: active.id },
      data: {
        ...(data.userId !== undefined ? { assignedUserId: data.userId } : {}),
        ...(data.departmentSlug !== undefined ? { departmentSlug: data.departmentSlug } : {}),
      },
    });
  }

  async closeActiveTickets(conversationId: string, reason: string): Promise<number> {
    return this.closeActiveTicketsInTransaction(this.prisma, conversationId, reason);
  }

  /** Tickets activos de una conversación, para emitir ticket.closed por ticket al cerrar. */
  async findActiveTicketsInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
  ): Promise<
    Array<{
      id: string;
      conversationId: string;
      assignedUserId: string | null;
      departmentSlug: string | null;
    }>
  > {
    requireMessagingRead(this.scope);
    return tx.ticket.findMany({
      where: {
        conversationId,
        conversation: { tenantId: this.tenantId },
        status: { in: ACTIVE_TICKET_STATUSES },
      },
      select: { id: true, conversationId: true, assignedUserId: true, departmentSlug: true },
    }) as Promise<
      Array<{
        id: string;
        conversationId: string;
        assignedUserId: string | null;
        departmentSlug: string | null;
      }>
    >;
  }

  async closeActiveTicketsInTransaction(
    tx: Prisma.TransactionClient,
    conversationId: string,
    reason: string,
  ): Promise<number> {
    requireMessagingWrite(this.scope);
    const result = await tx.ticket.updateMany({
      where: {
        conversationId,
        conversation: { tenantId: this.tenantId },
        status: { in: ACTIVE_TICKET_STATUSES },
      },
      data: {
        status: TicketStatus.CLOSED,
        closedAt: new Date(),
        closeReason: reason,
        assignedUserId: null,
        departmentSlug: null,
      },
    });
    return result.count;
  }

  /**
   * Cierra conversaciones inactivas (sin mensajes en N días).
   */
  async closeInactive(olderThanMs: number): Promise<number> {
    requireMessagingWrite(this.scope);
    const cutoff = new Date(Date.now() - olderThanMs);
    const result = await this.prisma.conversation.updateMany({
      where: {
        tenantId: this.tenantId,
        status: ConversationStatus.open,
        updatedAt: { lt: cutoff },
      },
      data: { status: ConversationStatus.closed },
    });
    return result.count;
  }

  /**
   * Concilia inconsistencias de atención (job periódico): si una conversación
   * tiene agente asignado pero quedó en `attendance_mode = 'bot'`, un agente
   * humano está atendiéndola y el bot no debe responder. Se corrige a human.
   * Devuelve la cantidad de filas corregidas.
   */
  async reconcileAttendanceMode(): Promise<number> {
    requireMessagingWrite(this.scope);
    const result = await this.prisma.conversation.updateMany({
      where: {
        tenantId: this.tenantId,
        assignedUserId: { not: null },
        attendanceMode: AttendanceMode.bot,
      },
      data: { attendanceMode: AttendanceMode.human, botEnabled: false },
    });
    return result.count;
  }

  /**
   * Detecta handoffs a departamento que, pasado el umbral, siguen con la IA
   * activa (attendance bot): el bot podría seguir respondiendo tras el transfer.
   * Devuelve las conversaciones afectadas para logging/alerta.
   */
  async findStuckDepartmentHandoffs(
    olderThanMs: number,
    limit = 100,
  ): Promise<{ id: string; transferredAt: Date | null }[]> {
    requireMessagingRead(this.scope);
    const cutoff = new Date(Date.now() - olderThanMs);
    return this.prisma.conversation.findMany({
      where: {
        tenantId: this.tenantId,
        transferReason: { not: null },
        attendanceMode: AttendanceMode.bot,
        transferredAt: { lt: cutoff },
      },
      select: { id: true, transferredAt: true },
      take: limit,
    });
  }

  async countUnreadByConversationIds(
    userId: string,
    conversationIds: string[],
  ): Promise<Map<string, number>> {
    requireMessagingRead(this.scope);
    const counts = new Map(conversationIds.map((id) => [id, 0]));
    if (conversationIds.length === 0) return counts;

    const reads = await this.prisma.conversationRead.findMany({
      where: {
        userId,
        conversationId: { in: conversationIds },
        conversation: { tenantId: this.tenantId },
      },
      select: { conversationId: true, lastReadAt: true },
    });
    const readAt = new Map(reads.map((row) => [row.conversationId, row.lastReadAt]));
    const oldestUnreadCursor =
      reads.length === conversationIds.length
        ? reads.reduce(
            (min, row) => (row.lastReadAt < min ? row.lastReadAt : min),
            reads[0]?.lastReadAt ?? new Date(0),
          )
        : new Date(0);

    const inbound = await this.prisma.message.findMany({
      where: {
        conversationId: { in: conversationIds },
        tenantId: this.tenantId,
        direction: MessageDirection.inbound,
        createdAt: { gt: oldestUnreadCursor },
      },
      select: { conversationId: true, createdAt: true },
    });

    for (const message of inbound) {
      const cursor = readAt.get(message.conversationId) ?? new Date(0);
      if (message.createdAt > cursor) {
        counts.set(message.conversationId, (counts.get(message.conversationId) ?? 0) + 1);
      }
    }

    return counts;
  }

  async markConversationRead(
    userId: string,
    conversationId: string,
    readAt = new Date(),
  ): Promise<void> {
    requireMessagingWrite(this.scope);
    const owned = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: this.tenantId },
      select: { id: true },
    });
    if (!owned) throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
    await this.prisma.conversationRead.upsert({
      where: {
        userId_conversationId: { userId, conversationId },
      },
      create: {
        userId,
        conversationId,
        lastReadAt: readAt,
      },
      update: {
        lastReadAt: readAt,
      },
    });
  }
}
