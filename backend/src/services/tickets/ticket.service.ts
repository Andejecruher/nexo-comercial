import { Prisma, TenantMembershipStatus } from '@prisma/client';
import { buildTicketCreatedEvent } from '../realtime/message-event.builder';
import { withRealtimeTransaction } from '../realtime/realtime-transaction';
/**
 * TicketService — Gestión del ciclo de vida de tickets ciudadanos.
 *
 * Reglas de negocio:
 * - Una conversación puede tener múltiples tickets históricos.
 * - Solo puede haber 1 ticket activo (OPEN | IN_PROGRESS) por conversación.
 * - Las transiciones de estado siguen la FSM: OPEN → IN_PROGRESS → RESOLVED → CLOSED.
 * - No se permiten duplicados en TicketMessage (idempotencia por (ticketId, messageId)).
 */
import { PRISMA_INTERACTIVE_TRANSACTION_OPTIONS } from '../../database/transaction-options';
import {
  TicketPrismaLike,
  TicketRepository,
  type TicketWithRelations,
} from '../../repositories/ticket.repository';
import { AppError } from '../../utils/app-error';
import { PrismaService } from '../prisma.service';
import {
  TicketRepositoryScope,
  assertTicketRepositoryScope,
  requireTicketRead,
  requireTicketWrite,
  ticketScopeTenantId,
} from '../../repositories/ticket-scope';
import { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import {
  buildTicketAssignedEvent,
  buildTicketClosedEvent,
  buildTicketUpdatedEvent,
} from '../realtime/ticket-event.builder';
import { buildFolio } from './folio.generator';
import {
  AssignTicketInput,
  CloseTicketOptions,
  CloseTicketRef,
  CloseTicketResult,
  ConversationTicketSummary,
  CreateTicketInput,
  Ticket,
  TicketActorType,
  TicketMessage,
  TicketPriority,
  TicketSource,
  TicketStatus,
  TransferTicketInput,
  VALID_TICKET_TRANSITIONS,
  type AssigneeEligibility,
  type AssigneeEligibilityReason,
  type ListTicketFilters,
  type PageTicketFilters,
} from './ticket.types';
import { getCachedTotal, invalidateTotalCache, setCachedTotal, totalCacheKey } from './ticket-total-cache';
import {
  DEFAULT_DEPARTMENT_TIMEZONE,
  isOpenInStructuredSchedule,
  type StructuredScheduleDay,
  type StructuredScheduleException,
} from '../../utils/department-schedule';
import { isOpenAt, parseServiceSchedule } from '../../utils/department-hours';
import type { TenantMemberAuthorization } from '../../repositories/tenant-membership.repository';

// ─── Logger estructurado ──────────────────────────────────────────────────────

function log(
  level: 'info' | 'warn' | 'error',
  event: string,
  data?: Record<string, unknown>,
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'TicketService',
    event,
    ...data,
  };
  // eslint-disable-next-line no-console
  console[level](JSON.stringify(entry));
}

// ─── Paginación ───────────────────────────────────────────────────────────────

/**
 * Techo duro de tamaño de página. Es una decisión de producto y de coste:
 * 50 filas × 8 columnas es el máximo razonable para reconciliar la tabla.
 */
export const MAX_PAGE_SIZE = 50;

/** Techo de página: 500 × 50 = 25 000 filas de OFFSET máximo. */
export const MAX_PAGE = 500;

export interface PaginatedTickets {
  rows: TicketWithRelations[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
  itemsPerPage: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/**
 * Ownership is derived from persisted parents, never from request input.
 * Both parents must agree; a partial match is ambiguous and never silently
 * becomes a historical ticket.
 */
export function resolveTicketOwnerTenant(
  conversationTenant: string | null | undefined,
  citizenTenant: string | null | undefined,
): string | null {
  const conversation = conversationTenant ?? null;
  const citizen = citizenTenant ?? null;
  if (conversation === null && citizen === null) return null;
  if (conversation !== null && citizen !== null && conversation === citizen) return conversation;
  throw new AppError(
    'Ticket ownership cannot be resolved unambiguously',
    409,
    'TICKET_OWNERSHIP_AMBIGUOUS',
  );
}

/**
 * Derives assignee eligibility from persisted authorization. A ticket may keep
 * an assigned user whose membership was later suspended (traceability), but
 * that user is reported as ineligible and never receives new assignments.
 */
export function evaluateAssigneeEligibility(
  authorization: TenantMemberAuthorization | null,
): AssigneeEligibility {
  let reason: AssigneeEligibilityReason | null = null;
  if (authorization === null) reason = 'NOT_A_MEMBER';
  else if (!authorization.userActive) reason = 'USER_INACTIVE';
  else if (authorization.status !== TenantMembershipStatus.active) reason = 'MEMBERSHIP_INACTIVE';
  return { eligible: reason === null, reason };
}

function assertAssigneeEligible(
  authorization: TenantMemberAuthorization | null,
  role: 'target' | 'current',
): void {
  const eligibility = evaluateAssigneeEligibility(authorization);
  if (eligibility.eligible) return;
  if (role === 'current') {
    throw new AppError(
      'The current assignee is no longer eligible; reassign or unassign before transferring',
      409,
      'TICKET_CURRENT_ASSIGNEE_INELIGIBLE',
      { reason: eligibility.reason },
    );
  }
  const code =
    eligibility.reason === 'NOT_A_MEMBER'
      ? 'TICKET_ASSIGNEE_NOT_MEMBER'
      : eligibility.reason === 'USER_INACTIVE'
        ? 'TICKET_ASSIGNEE_USER_INACTIVE'
        : 'TICKET_ASSIGNEE_MEMBERSHIP_INACTIVE';
  throw new AppError('The target assignee is not eligible for this tenant', 409, code, {
    reason: eligibility.reason,
  });
}

// ─── TicketService ────────────────────────────────────────────────────────────

export class TicketService {
  private readonly repository: TicketRepository;
  private readonly realtimeNotifier?: RealtimeNotifier;
  private readonly prisma?: PrismaService;

  constructor(
    repositoryOrPrisma: TicketRepository | TicketPrismaLike,
    private readonly scope: TicketRepositoryScope,
    realtimeNotifier?: RealtimeNotifier,
    prisma?: PrismaService,
    private readonly inExistingTransaction = false,
    private readonly transactionCorrelationId?: string,
  ) {
    // Runtime validation: a plain object cannot impersonate an authorized scope.
    assertTicketRepositoryScope(scope);
    this.repository =
      repositoryOrPrisma instanceof TicketRepository
        ? repositoryOrPrisma
        : new TicketRepository(repositoryOrPrisma, scope);
    this.realtimeNotifier = realtimeNotifier;
    this.prisma = prisma;
  }

  /** New service for another authorized partition; the receiver is unchanged. */
  forScope(scope: TicketRepositoryScope): TicketService {
    return new TicketService(
      this.repository.withScope(scope),
      scope,
      this.realtimeNotifier,
      this.prisma,
      this.inExistingTransaction,
      this.transactionCorrelationId,
    );
  }

  private tenantId(): string | null {
    return ticketScopeTenantId(this.scope);
  }

  private invalidateTotals(): void {
    invalidateTotalCache(this.tenantId() ?? 'historical');
  }

  private async runInTransaction<T>(fn: (repo: TicketRepository) => Promise<T>): Promise<T> {
    if (
      this.prisma &&
      typeof this.prisma.$transaction === 'function' &&
      this.realtimeNotifier?.isEnabled()
    ) {
      return withRealtimeTransaction(
        this.prisma,
        this.realtimeNotifier,
        (tx) => fn(new TicketRepository(tx as unknown as TicketPrismaLike, this.scope)),
        PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
      );
    }
    return this.repository.runInTransaction(fn);
  }

  /**
   * Writes a ticket durable event in the caller's transaction. The realtime
   * envelope derives its tenant from the conversation row; the notification
   * recipient is resolved from the persisted ticket assignee by the projector.
   * No event is written when no notifier is wired (tests/legacy composition).
   */
  private async emitTicketEvent(
    repository: TicketRepository,
    event: Parameters<RealtimeNotifier['notifyCritical']>[1],
  ): Promise<void> {
    if (!this.realtimeNotifier?.isEnabled()) return;
    const tx = repository.transactionClient() as unknown as Prisma.TransactionClient;
    await this.realtimeNotifier.notifyCritical(
      tx as unknown as Parameters<RealtimeNotifier['notifyCritical']>[0],
      event,
    );
  }

  inTransaction(tx: Prisma.TransactionClient, correlationId?: string): TicketService {
    return new TicketService(
      new TicketRepository(tx as unknown as TicketPrismaLike, this.scope),
      this.scope,
      this.realtimeNotifier,
      tx as unknown as PrismaService,
      true,
      correlationId,
    );
  }

  private isActiveTicketUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== 'object') {
      return false;
    }

    const code = 'code' in err ? err.code : undefined;
    const message = 'message' in err ? String(err.message) : '';

    return (
      code === 'P2002' &&
      (message.includes('uq_tickets_one_active_per_conversation') ||
        message.includes('tickets_conversation_id') ||
        message.includes('conversation_id'))
    );
  }

  private isFolioUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== 'object') {
      return false;
    }

    const code = 'code' in err ? err.code : undefined;
    const message = 'message' in err ? String(err.message) : '';
    const meta = 'meta' in err ? (err as { meta?: { target?: unknown } }).meta : undefined;
    const target = meta?.target;
    const targetStr = Array.isArray(target)
      ? target.filter((t): t is string => typeof t === 'string').join(',')
      : typeof target === 'string'
        ? target
        : '';

    return (
      code === 'P2002' &&
      (message.includes('uq_tickets_tenant_folio') ||
        message.includes('uq_tickets_historical_folio') ||
        message.includes('uq_tickets_folio') ||
        message.includes('folio') ||
        targetStr.toLowerCase().includes('folio'))
    );
  }

  /**
   * Crea un nuevo ticket para una conversación.
   * Valida que la conversación y el citizen existan, y que no haya ticket activo.
   * Genera un folio único (reintenta con timestamp +1s ante colisión).
   */
  async createTicket(input: CreateTicketInput): Promise<Ticket> {
    requireTicketWrite(this.scope);
    // Keep validation reads outside the interactive transaction. On Cloud SQL
    // these round-trips can collectively exceed Prisma's transaction timeout.
    const conversation = await this.repository.findConversationById(input.conversationId);
    if (!conversation) {
      throw AppError.notFound(`Conversación no encontrada: ${input.conversationId}`);
    }

    const citizen = await this.repository.findCitizenById(input.citizenId);
    if (!citizen) {
      throw AppError.notFound(`Ciudadano no encontrado: ${input.citizenId}`);
    }

    // Ownership comes from the persisted parents. A mismatch is never turned
    // into a historical ticket. Derivation does not replace authorization: the
    // result must be exactly the partition authorized by the scope.
    const tenantId = resolveTicketOwnerTenant(conversation.tenantId, citizen.tenantId);
    if (tenantId !== this.tenantId()) {
      throw new AppError(
        'Ticket owner does not match the authorized scope',
        403,
        'TICKET_SCOPE_OWNERSHIP_MISMATCH',
      );
    }

    const activeTicket = await this.repository.findActiveTicketByConversation(input.conversationId);
    if (activeTicket) {
      throw new AppError(
        `Ya existe un ticket activo (${activeTicket.id}) en la conversación ${input.conversationId}`,
        409,
        'TICKET_ALREADY_ACTIVE',
      );
    }

    const contact = await this.repository.findConversationContact(input.conversationId);
    const createdAt = new Date();
    const maxAttempts = 5;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const folio = buildFolio(
        new Date(createdAt.getTime() + attempt * 1000),
        contact?.platformLine,
        contact?.userPhone,
      );

      // A known collision must be skipped before INSERT in an existing PG
      // transaction: a unique violation would abort the whole transaction.
      // The unique index still handles races; ingress retries the whole TX.
      if (
        this.inExistingTransaction &&
        (await this.repository
          .transactionClient()
          .ticket.findFirst({ where: { folio, tenantId } }))
      ) {
        continue;
      }

      try {
        // The partial unique index (one active ticket per conversation) and the
        // folio unique index remain the concurrency authority. The get-or-create
        // caller recovers the winner when this create gets P2002.
        const ticket = await this.runInTransaction(async (repo) => {
          const created = await repo.createTicket({
            conversationId: input.conversationId,
            citizenId: input.citizenId,
            tenantId,
            folio,
            status: TicketStatus.OPEN,
            priority: input.priority ?? TicketPriority.MEDIUM,
            source: input.source ?? TicketSource.WHATSAPP,
            title: input.title,
            description: input.description,
            departmentSlug: input.departmentSlug,
            createdAt,
          });
          await repo.setConversationActiveTicket(input.conversationId, created.id);
          if (this.realtimeNotifier?.isEnabled()) {
            const tx = repo.transactionClient() as unknown as Prisma.TransactionClient;
            const context = await tx.conversation.findUnique({
              where: { id: input.conversationId },
              include: { citizen: true, meta: true },
            });
            await this.realtimeNotifier.notifyCritical(
              tx as unknown as Parameters<RealtimeNotifier['notifyCritical']>[0],
              buildTicketCreatedEvent(
                input.conversationId,
                this.transactionCorrelationId ?? 'ticket:' + created.id,
                createdAt.toISOString(),
                {
                  contactName: context?.citizen.name ?? undefined,
                  phone: context?.citizen.phone ?? undefined,
                  flowState: context?.meta?.flowState,
                  channel: context?.channel,
                  departmentSlug: created.departmentSlug ?? undefined,
                  communicationLineId: context?.meta?.communicationLineId ?? undefined,
                },
                { ...created, updatedAt: created.updatedAt.toISOString() },
              ),
            );
          }
          return created;
        });

        log('info', 'ticket.created', {
          ticketId: ticket.id,
          conversationId: input.conversationId,
          citizenId: input.citizenId,
          folio: ticket.folio,
        });

        this.invalidateTotals();
        return ticket;
      } catch (err: unknown) {
        if (
          !this.inExistingTransaction &&
          this.isFolioUniqueViolation(err) &&
          attempt < maxAttempts - 1
        ) {
          continue;
        }
        throw err;
      }
    }

    throw new Error(
      `No se pudo generar un folio único para la conversación ${input.conversationId}`,
    );
  }

  /**
   * Retorna el ticket activo (OPEN | IN_PROGRESS) de una conversación, o undefined si no existe.
   */
  async getActiveTicketByConversation(
    conversationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<Ticket | undefined> {
    requireTicketRead(this.scope);
    const ticket = await this.repository.findActiveTicketByConversation(conversationId, tx);
    return ticket ?? undefined;
  }

  /** Retorna el detalle de un ticket por id, o undefined si no existe en el scope. */
  async getTicketById(ticketId: string): Promise<Ticket | undefined> {
    requireTicketRead(this.scope);
    const ticket = await this.repository.findTicketById(ticketId);
    return ticket ?? undefined;
  }

  /**
   * Lista tickets (casos) con su contexto de conversación/ciudadano resuelto,
   * paginado por cursor. Vista principal del módulo CRM.
   */
  async listTickets(
    filters: ListTicketFilters,
  ): Promise<{ rows: TicketWithRelations[]; hasNextPage: boolean }> {
    requireTicketRead(this.scope);
    const limit = Math.min(Math.max(Math.trunc(filters.limit), 1), 100);
    return this.repository.listTickets({ ...filters, limit });
  }

  /**
   * Listado CRM paginado por offset con metadata de paginación.
   *
   * Clampa `page`/`limit` (defensa en profundidad: el controller valida, pero
   * este método es público y otros callers podrían olvidarlo) y cachea el
   * total 30 s para no repetir el `COUNT(*)` en cada cambio de página.
   *
   * Si `page` excede `totalPages` se devuelve la página vacía con el total
   * real, de modo que el cliente pueda clampear la UI en lugar de mostrar
   * "0 resultados" sobre una lista que sí tiene datos.
   */
  async listTicketsPage(filters: PageTicketFilters): Promise<PaginatedTickets> {
    requireTicketRead(this.scope);
    const itemsPerPage = Math.min(Math.max(Math.trunc(filters.limit), 1), MAX_PAGE_SIZE);
    const requestedPage = Math.min(Math.max(Math.trunc(filters.page), 1), MAX_PAGE);

    // The partition is part of the key: a tenant never reads another tenant's
    // total, and the historical partition is independent.
    const cacheKey = totalCacheKey(this.tenantId() ?? 'historical', filters);
    const cachedTotal = getCachedTotal(cacheKey);

    const { rows, totalItems: freshTotal } = await this.repository.listTicketsPage(
      {
        ...filters,
        page: requestedPage,
        limit: itemsPerPage,
      },
      cachedTotal,
    );

    const totalItems = cachedTotal ?? freshTotal;
    if (cachedTotal === undefined) setCachedTotal(cacheKey, totalItems);

    const totalPages = Math.max(1, Math.ceil(totalItems / itemsPerPage));
    const currentPage = Math.min(requestedPage, totalPages);

    return {
      rows,
      totalItems,
      totalPages,
      currentPage,
      itemsPerPage,
      hasNextPage: currentPage < totalPages,
      hasPrevPage: currentPage > 1,
    };
  }

  /** Detalle CRM de un ticket (con ciudadano y conversación), o undefined. */
  async getTicketDetail(ticketId: string): Promise<TicketWithRelations | undefined> {
    requireTicketRead(this.scope);
    const row = await this.repository.findTicketWithRelations(ticketId);
    return row ?? undefined;
  }

  /**
   * Obtiene el ticket activo de la conversación o crea uno nuevo si no existe.
   * Idempotente: llamadas repetidas retornan el mismo ticket.
   *
   * `created` es true solo cuando ESTE caller creó el ticket; permite al
   * orchestrator emitir ticket.created cuando nace un ticket sin ciclo nuevo
   * (p. ej. recontacto tras despedida).
   */
  async getOrCreateActiveTicket(
    conversationId: string,
    citizenId: string,
  ): Promise<{ ticket: Ticket; created: boolean }> {
    requireTicketWrite(this.scope);
    const existing = await this.getActiveTicketByConversation(conversationId);
    if (existing) {
      if ((existing.tenantId ?? null) !== this.tenantId()) {
        throw new AppError(
          'Active ticket ownership does not match the authorized scope',
          409,
          'TICKET_OWNERSHIP_MISMATCH',
        );
      }
      return { ticket: existing, created: false };
    }

    try {
      return { ticket: await this.createTicket({ conversationId, citizenId }), created: true };
    } catch (err: unknown) {
      if (!this.inExistingTransaction && this.isActiveTicketUniqueViolation(err)) {
        const current = await this.getActiveTicketByConversation(conversationId);
        if (current) {
          return { ticket: current, created: false };
        }
      }
      throw err;
    }
  }

  /**
   * Atomic composition of "get or create the active ticket" and "attach the
   * message". Both writes represent one intention, so standalone callers get a
   * single transaction: a failed attach rolls back a ticket created by this
   * call, and a retry is idempotent (active-ticket uniqueness + ticket/message
   * association uniqueness).
   *
   * Callers already inside a transaction keep it; the method never opens a
   * nested interactive transaction.
   */
  async getOrCreateActiveTicketAndAttachMessage(
    conversationId: string,
    citizenId: string,
    messageId: string,
  ): Promise<{ ticket: Ticket; ticketMessage: TicketMessage }> {
    requireTicketWrite(this.scope);
    if (this.inExistingTransaction) {
      const { ticket } = await this.getOrCreateActiveTicket(conversationId, citizenId);
      const ticketMessage = await this.attachMessageToTicket(ticket.id, messageId);
      return { ticket, ticketMessage };
    }

    return this.runInTransaction(async (repository) => {
      // The transaction client owns every write: no nested $transaction.
      const scoped = new TicketService(
        repository,
        this.scope,
        this.realtimeNotifier,
        repository.transactionClient() as unknown as PrismaService,
        true,
        this.transactionCorrelationId,
      );
      const { ticket } = await scoped.getOrCreateActiveTicket(conversationId, citizenId);
      const ticketMessage = await scoped.attachMessageToTicket(ticket.id, messageId);
      return { ticket, ticketMessage };
    });
  }

  /**
   * Asocia un mensaje al ticket.
   * Idempotente: si ya existe la asociación, retorna el registro existente.
   * Además fija `messages.ticket_id` (fuente de lectura del detalle por ticket)
   * sin reasignar mensajes que ya tienen ticket.
   */
  async attachMessageToTicket(ticketId: string, messageId: string): Promise<TicketMessage> {
    requireTicketWrite(this.scope);
    // Both association mechanisms are written together. Callers already inside
    // a transaction keep it; standalone callers get one shared transaction.
    if (this.inExistingTransaction) {
      return this.attachMessageInRepository(this.repository, ticketId, messageId);
    }
    return this.repository.runInTransaction((repo) =>
      this.attachMessageInRepository(repo, ticketId, messageId),
    );
  }

  private async attachMessageInRepository(
    repository: TicketRepository,
    ticketId: string,
    messageId: string,
  ): Promise<TicketMessage> {
    // 1. Verificar idempotencia
    const existing = await repository.findTicketMessage(ticketId, messageId);
    if (existing) {
      await repository.setMessageTicketId(messageId, ticketId);
      return existing;
    }

    // 2. Verificar que el ticket existe en el scope
    const ticket = await repository.findTicketById(ticketId);
    if (!ticket) {
      throw AppError.notFound(`Ticket no encontrado: ${ticketId}`);
    }

    // 3. Crear asociación
    const ticketMessage = await repository.createTicketMessage({
      ticketId,
      messageId,
      actorType: TicketActorType.CITIZEN,
    });

    // 4. Fijar messages.ticket_id (no-op si ya estaba seteado).
    await repository.setMessageTicketId(messageId, ticketId);

    return ticketMessage;
  }

  /**
   * Assigns or reassigns a user and/or department to a ticket.
   *
   * Tenant-scoped operations verify the target user is active AND has an
   * active membership in the ticket tenant, and that the department belongs to
   * that same tenant and is active/open. Historical scopes keep their previous
   * behavior: a historical ticket has no tenant to validate against.
   */
  async assignTicket(ticketId: string, input: AssignTicketInput): Promise<Ticket> {
    requireTicketWrite(this.scope);
    if (input.userId === undefined && input.departmentSlug === undefined) {
      throw AppError.badRequest('Se requiere userId o departmentSlug');
    }

    return this.repository.runInTransaction(async (repository) => {
      await repository.lockTicketForAssignment(ticketId);
      const current = await repository.findTicketById(ticketId);
      if (!current) {
        throw AppError.notFound('Ticket no encontrado');
      }
      if (current.status === TicketStatus.CLOSED) {
        throw new AppError('Ticket is closed', 409, 'TICKET_CLOSED');
      }

      const tenantScoped = ticketScopeTenantId(this.scope) !== null;
      if (tenantScoped) {
        if (input.departmentSlug !== undefined) {
          const department = await repository.findDepartmentAssignmentTarget(input.departmentSlug);
          if (!department) {
            throw new AppError('Department not found', 404, 'DEPARTMENT_NOT_FOUND');
          }
          if (!department.isActive) {
            throw new AppError('Department is inactive', 409, 'DEPARTMENT_INACTIVE');
          }
          this.assertDepartmentOpen(department);
        }
        if (input.userId) {
          assertAssigneeEligible(await repository.findAssigneeAuthorization(input.userId), 'target');
        }
      }

      const ticket = await repository.updateTicketForAssignment(ticketId, {
        ...(input.userId !== undefined && { assignedUserId: input.userId }),
        ...(input.departmentSlug !== undefined && { departmentSlug: input.departmentSlug }),
      });
      if (input.departmentSlug !== undefined) {
        await repository.setConversationDepartment(current.conversationId, input.departmentSlug);
      }

      await this.emitTicketEvent(
        repository,
        buildTicketAssignedEvent(
          ticket,
          `ticket-assign-${ticketId}-${Date.now()}`,
          new Date().toISOString(),
          'ticket.service',
        ),
      );

      log('info', 'ticket.assigned', {
        ticketId,
        userId: input.userId,
        departmentSlug: input.departmentSlug,
      });

      this.invalidateTotals();
      return ticket;
    });
  }

  /**
   * Moves a ticket to another department of the same tenant.
   *
   * Policy for a no-longer-eligible assignee: the transfer is REJECTED
   * (`TICKET_CURRENT_ASSIGNEE_INELIGIBLE`). Traceability is preserved and the
   * actor must explicitly reassign or unassign first; nothing is cleared
   * silently. The ticket and its conversation are updated in one transaction.
   */
  async transferTicket(ticketId: string, input: TransferTicketInput): Promise<Ticket> {
    requireTicketWrite(this.scope);

    return this.repository.runInTransaction(async (repository) => {
      await repository.lockTicketForAssignment(ticketId);
      const current = await repository.findTicketById(ticketId);
      if (!current) {
        throw AppError.notFound('Ticket no encontrado');
      }
      if (current.status === TicketStatus.CLOSED) {
        throw new AppError('Ticket is closed', 409, 'TICKET_CLOSED');
      }

      if (ticketScopeTenantId(this.scope) !== null) {
        const department = await repository.findDepartmentAssignmentTarget(input.departmentSlug);
        if (!department) {
          throw new AppError('Department not found', 404, 'DEPARTMENT_NOT_FOUND');
        }
        if (!department.isActive) {
          throw new AppError('Department is inactive', 409, 'DEPARTMENT_INACTIVE');
        }
        this.assertDepartmentOpen(department);
        if (current.assignedUserId) {
          assertAssigneeEligible(
            await repository.findAssigneeAuthorization(current.assignedUserId),
            'current',
          );
        }
      }

      const ticket = await repository.updateTicketForAssignment(ticketId, {
        departmentSlug: input.departmentSlug,
      });
      await repository.setConversationDepartment(current.conversationId, input.departmentSlug);

      await this.emitTicketEvent(
        repository,
        buildTicketUpdatedEvent(
          ticket,
          `ticket-transfer-${ticketId}-${Date.now()}`,
          new Date().toISOString(),
          'ticket.service',
          'transfer',
        ),
      );

      log('info', 'ticket.transferred', {
        ticketId,
        fromDepartment: current.departmentSlug,
        toDepartment: input.departmentSlug,
      });

      this.invalidateTotals();
      return ticket;
    });
  }

  /**
   * Derived (not persisted) eligibility of the current assignee. Used by the
   * detail projection so a suspended member is visible without granting them
   * any access: appearing as `assignedUserId` is never an authorization.
   */
  async getAssigneeEligibility(ticketId: string): Promise<AssigneeEligibility | null> {
    requireTicketRead(this.scope);
    if (ticketScopeTenantId(this.scope) === null) return null;
    const ticket = await this.repository.findTicketById(ticketId);
    if (!ticket?.assignedUserId) return null;
    return evaluateAssigneeEligibility(
      await this.repository.findAssigneeAuthorization(ticket.assignedUserId),
    );
  }

  private assertDepartmentOpen(department: {
    name: string;
    serviceSchedule: unknown;
    tenantTimezone: string | null;
    schedules?: StructuredScheduleDay[];
    scheduleExceptions?: StructuredScheduleException[];
  }): void {
    const fallbackTimezone = department.tenantTimezone ?? DEFAULT_DEPARTMENT_TIMEZONE;
    // The structured rows are authoritative when configured; the legacy JSON
    // mirror never carries exceptions, so it is only a fallback.
    let open: boolean;
    if (department.schedules && department.schedules.length > 0) {
      open = isOpenInStructuredSchedule({
        schedules: department.schedules,
        exceptions: department.scheduleExceptions ?? [],
        at: new Date(),
        timezone: fallbackTimezone,
      });
    } else {
      const schedule = parseServiceSchedule(department.serviceSchedule);
      open = isOpenAt(schedule, new Date(), schedule?.timezone ?? fallbackTimezone);
    }
    if (!open) {
      throw new AppError(
        `Department "${department.name}" is outside its service hours`,
        409,
        'DEPARTMENT_OUTSIDE_HOURS',
      );
    }
  }

  /**
   * Cierra un ticket directamente (transition → CLOSED).
   * Acepta trazabilidad opcional (motivo y resumen) que queda persistida.
   * Limpia `conversations.active_ticket_id`. No reabre tickets.
   */
  async closeTicket(ticketId: string, options?: CloseTicketOptions): Promise<Ticket> {
    requireTicketWrite(this.scope);
    const current = await this.repository.findTicketById(ticketId);
    if (!current) {
      throw AppError.notFound('Ticket no encontrado');
    }

    if (this.realtimeNotifier?.isEnabled()) {
      const closed = await this.closeTicketDurable(ticketId, options);
      this.invalidateTotals();
      return closed;
    }

    const ticket = await this.repository.updateTicket(ticketId, {
      status: TicketStatus.CLOSED,
      closedAt: new Date(),
      ...(options?.reason !== undefined && { closeReason: options.reason }),
      ...(options?.summary !== undefined && { closeSummary: options.summary }),
    });

    await this.repository.setConversationActiveTicket(ticket.conversationId, null);

    log('info', 'ticket.closed', {
      ticketId,
      folio: ticket.folio,
      ...(options?.reason !== undefined && { reason: options.reason }),
    });

    this.invalidateTotals();
    return ticket;
  }

  /**
   * Resuelve y cierra el ticket activo a partir de un id de ticket o de
   * conversación. Valida que esté abierto (OPEN | IN_PROGRESS) y nunca reabre.
   */
  async closeActiveTicketByRef(
    ref: CloseTicketRef,
    options?: CloseTicketOptions,
  ): Promise<CloseTicketResult> {
    requireTicketWrite(this.scope);
    if (!ref.ticketId && !ref.conversationId) {
      throw AppError.badRequest('Se requiere ticketId o conversationId');
    }

    let ticket: Ticket | undefined;
    if (ref.ticketId) {
      ticket = (await this.repository.findTicketById(ref.ticketId)) ?? undefined;
    } else if (ref.conversationId) {
      ticket = await this.getActiveTicketByConversation(ref.conversationId);
    }

    if (!ticket) {
      throw AppError.notFound('Ticket no encontrado');
    }

    if (ticket.status === TicketStatus.CLOSED) {
      throw AppError.conflict(`El ticket ${ticket.folio} ya está cerrado`);
    }

    const closed = await this.closeTicket(ticket.id, options);

    return {
      ticketId: closed.id,
      conversationId: closed.conversationId,
      folio: closed.folio,
      closedAt: closed.closedAt ?? new Date(),
    };
  }

  /**
   * Variante durable: cierra ticket y emite `ticket.closed` en la misma
   * transacción (outbox), garantizando fan-out realtime vía el pipeline durable.
   */
  private async closeTicketDurable(
    ticketId: string,
    options?: CloseTicketOptions,
  ): Promise<Ticket> {
    if (!this.prisma) {
      throw new Error('TicketService requires PrismaService for durable realtime');
    }

    // A caller already inside a transaction keeps it: the event is written in
    // that same transaction and the outbox relay publishes after commit. No
    // nested interactive transaction is opened.
    if (this.inExistingTransaction) {
      return this.closeTicketInTransaction(
        this.prisma as unknown as Prisma.TransactionClient,
        ticketId,
        options,
      );
    }

    return withRealtimeTransaction(
      this.prisma,
      this.realtimeNotifier,
      async (tx) => this.closeTicketInTransaction(tx, ticketId, options),
      PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
    );
  }

  private async closeTicketInTransaction(
    tx: Prisma.TransactionClient,
    ticketId: string,
    options?: CloseTicketOptions,
  ): Promise<Ticket> {
        const closedAt = new Date();
        const tenantId = this.tenantId();
        const ticket = await tx.ticket.update({
          where: { id: ticketId, tenantId },
          data: {
            status: TicketStatus.CLOSED,
            closedAt,
            ...(options?.reason !== undefined && { closeReason: options.reason }),
            ...(options?.summary !== undefined && { closeSummary: options.summary }),
          },
        });

        await tx.conversation.updateMany({
          where: { activeTicketId: ticketId, tenantId },
          data: { activeTicketId: null },
        });

        const occurredAt = closedAt.toISOString();
        const correlationId = `ticket-close-${ticketId}-${Date.now()}`;

        await this.realtimeNotifier!.notifyCritical(
          tx as unknown as Parameters<RealtimeNotifier['notifyCritical']>[0],
          buildTicketClosedEvent(ticket, correlationId, occurredAt, 'ticket.service'),
        );

        log('info', 'ticket.closed', {
          ticketId,
          folio: ticket.folio,
          ...(options?.reason !== undefined && { reason: options.reason }),
        });

    return ticket as Ticket;
  }

  /**
   * Actualiza el estado del ticket validando la transición.
   * Transiciones válidas: OPEN → IN_PROGRESS → RESOLVED → CLOSED
   */
  async updateStatus(
    ticketId: string,
    newStatus: TicketStatus,
    options?: { escalationReason?: string },
  ): Promise<Ticket> {
    requireTicketWrite(this.scope);
    const updated = await this.runInTransaction(async (repository) => {
      // 1. Leer estado actual
      const current = await repository.findTicketById(ticketId);
      if (!current) {
        throw AppError.notFound(`Ticket no encontrado: ${ticketId}`);
      }

      // 2. Validar transición
      const allowedTargets = VALID_TICKET_TRANSITIONS[current.status] ?? [];
      if (!allowedTargets.includes(newStatus)) {
        throw new AppError(
          `Transición de estado inválida: ${current.status} → ${newStatus}. Permitidas: ${allowedTargets.join(', ') || 'ninguna'}`,
          409,
          'INVALID_TICKET_TRANSITION',
        );
      }

      // 3. Aplicar
      const ticket = await repository.updateTicket(ticketId, {
        status: newStatus,
        ...(newStatus === TicketStatus.CLOSED && { closedAt: new Date() }),
        ...(options?.escalationReason !== undefined && {
          escalationReason: options.escalationReason,
        }),
      });

      if (newStatus === TicketStatus.CLOSED) {
        await repository.setConversationActiveTicket(current.conversationId, null);
      }

      // 4. Evento durable en la misma transacción: el estado y su intención
      // de notificación no pueden divergir. Sin notifier no se escribe nada.
      const occurredAt = new Date().toISOString();
      await this.emitTicketEvent(
        repository,
        newStatus === TicketStatus.CLOSED
          ? buildTicketClosedEvent(
              ticket,
              `ticket-status-close-${ticketId}-${Date.now()}`,
              occurredAt,
              'ticket.service',
            )
          : buildTicketUpdatedEvent(
              ticket,
              `ticket-status-${ticketId}-${Date.now()}`,
              occurredAt,
              'ticket.service',
              'status',
            ),
      );

      log('info', 'ticket.status_updated', {
        ticketId,
        from: current.status,
        to: newStatus,
      });

      return ticket;
    });

    this.invalidateTotals();
    return updated;
  }

  /** Últimos tickets del ciudadano, más recientes primero (máximo 5). */
  async listRecentByCitizen(citizenId: string, limit = 5): Promise<Ticket[]> {
    requireTicketRead(this.scope);
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 5);
    return this.repository.findRecentByCitizen(citizenId, safeLimit);
  }

  /**
   * Lista los tickets de una conversación con su historial resumido
   * (para la vista "Detalles del Ticket").
   */
  async listByConversation(
    conversationId: string,
    limit = 50,
  ): Promise<ConversationTicketSummary[]> {
    requireTicketRead(this.scope);
    const conversation = await this.repository.findConversationById(conversationId);
    if (!conversation) {
      throw new AppError('Conversación no encontrada', 404);
    }

    const rows = await this.repository.listByConversation(conversationId, limit);
    return rows.map((ticket) => ({
      id: ticket.id,
      folio: ticket.folio,
      title: ticket.title,
      status: ticket.status,
      priority: ticket.priority,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      closedAt: ticket.closedAt,
      closeReason: ticket.closeReason,
      messageCount:
        (ticket as unknown as { _count?: { ticketMessages?: number } })._count?.ticketMessages ?? 0,
    }));
  }
}
