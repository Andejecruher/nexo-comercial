import {
  Prisma,
  type DepartmentDayOfWeek,
  type DepartmentExceptionRecurrenceType,
  type DepartmentScheduleExceptionType,
} from '@prisma/client';
import {
  InteractiveTransactionOptions,
  PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
} from '../database/transaction-options';
import { PrismaService } from '../services/prisma.service';
import {
  TicketRepositoryScope,
  assertTicketRepositoryScope,
  requireTicketRead,
  requireTicketWrite,
  ticketScopeTenantId,
} from './ticket-scope';
import { assertConversationId } from '../utils/conversation-id';
import { AppError } from '../utils/app-error';
import {
  resolveTenantMemberAuthorization,
  type TenantMemberAuthorization,
} from './tenant-membership.repository';
import {
  Ticket,
  TicketActorType,
  TicketMessage,
  TicketPriority,
  TicketSource,
  TicketStatus,
  type ListTicketFilters,
  type PageTicketFilters,
} from '../services/tickets/ticket.types';

type TicketTransaction = <T>(
  fn: (tx: TicketPrismaLike) => Promise<T>,
  options?: InteractiveTransactionOptions,
) => Promise<T>;

export interface TicketPrismaLike {
  $transaction?: TicketTransaction;
  $queryRawUnsafe?: (query: string, ...values: unknown[]) => Promise<unknown>;
  ticket: {
    create: (args: unknown) => Promise<Ticket>;
    findFirst: (args: unknown) => Promise<Ticket | null>;
    findMany: (args: unknown) => Promise<Ticket[]>;
    findUnique: (args: unknown) => Promise<Ticket | null>;
    update: (args: unknown) => Promise<Ticket>;
    count: (args: unknown) => Promise<number>;
  };
  ticketMessage: {
    create: (args: unknown) => Promise<TicketMessage>;
    findFirst: (args: unknown) => Promise<TicketMessage | null>;
  };
  message: {
    updateMany: (args: unknown) => Promise<unknown>;
    findFirst: (args: unknown) => Promise<{ id: string; tenantId?: string | null; conversationId?: string } | null>;
  };
  conversation: {
    findUnique: (args: unknown) => Promise<{
      id: string;
      citizenId: string;
      tenantId?: string | null;
      activeTicketId?: string | null;
      citizen?: { phone: string | null } | null;
      meta?: { communicationLine?: { phoneNumber: string | null } | null } | null;
    } | null>;
    update: (args: unknown) => Promise<unknown>;
  };
  citizen: {
    findUnique: (args: unknown) => Promise<{ id: string; tenantId?: string | null } | null>;
  };
  /** Assignment eligibility directory (2.5E). Optional for narrow mocks. */
  tenantMembership?: {
    findUnique: (args: unknown) => Promise<{
      id: string;
      status: string;
      user: { isActive: boolean };
      tenantRoles: Array<{
        tenantRole: { permissions: Array<{ permission: { slug: string } }> };
      }>;
    } | null>;
  };
  department?: {
    findFirst: (args: unknown) => Promise<{
      id: string;
      slug: string;
      name: string;
      isActive: boolean;
      serviceSchedule?: unknown;
      tenant?: { timezone: string | null } | null;
    } | null>;
  };
}

export interface ConversationContact {
  id: string;
  citizenId: string;
  userPhone: string | null;
  platformLine: string | null;
}

/** Contexto de conversación embebido en un ticket para la vista CRM. */
export interface TicketConversationContext {
  id: string;
  citizenId: string;
  status: string;
  channel: string;
  assignedDept: string | null;
  assignedUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
  meta: { flowState: string; departmentSlug: string | null } | null;
  citizen: { id: string; name: string | null; phone: string | null } | null;
}

/** Ticket con ciudadano y conversación resueltos (listado/detalle CRM). */
export interface TicketWithRelations extends Ticket {
  citizen: { id: string; name: string | null; phone: string | null } | null;
  conversation: TicketConversationContext | null;
}

/** Selección de relaciones compartida por listado y detalle de tickets. */
const TICKET_RELATIONS_INCLUDE = {
  citizen: { select: { id: true, name: true, phone: true } },
  conversation: {
    select: {
      id: true,
      citizenId: true,
      status: true,
      channel: true,
      assignedDept: true,
      assignedUserId: true,
      createdAt: true,
      updatedAt: true,
      meta: { select: { flowState: true, departmentSlug: true } },
      citizen: { select: { id: true, name: true, phone: true } },
    },
  },
} as const;

/**
 * WHERE compartido por el listado cursor-based (legacy) y el offset-based.
 * Centralizarlo evita que ambas rutas diverjan en filtros.
 *
 * 2.5B containment: until TicketRepositoryScope exists (2.5C), every legacy
 * read is restricted to the historical partition. A ticket with an owner is
 * never returned by an unscoped consumer.
 */
function buildTicketListWhere(
  filters: ListTicketFilters,
  tenantId: string | null,
): Prisma.TicketWhereInput {
  const search = filters.search?.trim();

  return {
    tenantId,
    // Existing cross-linked rows must not leak a private parent through the
    // historical surface either.
    conversation: { tenantId },
    citizen: { tenantId },
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.priority ? { priority: filters.priority } : {}),
    ...(filters.departmentSlug ? { departmentSlug: filters.departmentSlug } : {}),
    ...(filters.assignedUserId ? { assignedUserId: filters.assignedUserId } : {}),
    ...(filters.citizenId ? { citizenId: filters.citizenId } : {}),
    ...(search
      ? {
          OR: [
            { folio: { contains: search, mode: 'insensitive' } },
            {
              citizen: {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { phone: { contains: search } },
                ],
              },
            },
          ],
        }
      : {}),
  };
}

/**
 * Orden determinista para paginación por OFFSET.
 *
 * `id` actúa como tiebreaker: sin él, dos tickets con el mismo `updatedAt`
 * pueden aparecer en dos páginas distintas o desaparecer del recorrido.
 * Es la causa raíz de que el scroll actual duplique filas.
 */
function buildTicketOrderBy(
  sortBy: PageTicketFilters['sortBy'] = 'updatedAt',
  sort: 'asc' | 'desc' = 'desc',
): Prisma.TicketOrderByWithRelationInput[] {
  const direction = sort === 'asc' ? 'asc' : 'desc';

  switch (sortBy) {
    case 'priority':
      return [{ priority: direction }, { updatedAt: 'desc' }, { id: 'desc' }];
    case 'createdAt':
      return [{ createdAt: direction }, { id: direction }];
    case 'updatedAt':
    default:
      return [{ updatedAt: direction }, { id: direction }];
  }
}

export class TicketRepository {
  private readonly tenantId: string | null;

  constructor(
    private readonly prisma: PrismaService | TicketPrismaLike,
    private readonly scope: TicketRepositoryScope,
  ) {
    assertTicketRepositoryScope(scope);
    // Infrastructure scopes only resolve routing metadata; every record method
    // rejects them, so they never get a usable tenant filter.
    this.tenantId = scope.kind === 'infrastructure' ? null : ticketScopeTenantId(scope);
  }

  withScope(scope: TicketRepositoryScope): TicketRepository {
    return new TicketRepository(this.prisma, scope);
  }

  transactionClient(): TicketPrismaLike {
    return this.prisma as TicketPrismaLike;
  }

  async runInTransaction<T>(fn: (repo: TicketRepository) => Promise<T>): Promise<T> {
    const transaction = this.prisma.$transaction as TicketTransaction | undefined;
    if (transaction) {
      return transaction.call(
        this.prisma,
        (tx: TicketPrismaLike) => fn(new TicketRepository(tx, this.scope)),
        PRISMA_INTERACTIVE_TRANSACTION_OPTIONS,
      ) as Promise<T>;
    }
    return fn(this);
  }

  async findConversationById(
    conversationId: string,
  ): Promise<{ id: string; citizenId: string; tenantId: string | null } | null> {
    requireTicketRead(this.scope);
    assertConversationId(conversationId);
    const row = (await this.prisma.conversation.findUnique({
      where: { id: conversationId, tenantId: this.tenantId },
      select: { id: true, citizenId: true, tenantId: true },
    })) as { id: string; citizenId: string; tenantId: string | null } | null;
    return row ? { id: row.id, citizenId: row.citizenId, tenantId: row.tenantId ?? null } : null;
  }

  async findCitizenById(citizenId: string): Promise<{ id: string; tenantId: string | null } | null> {
    requireTicketRead(this.scope);
    const row = (await this.prisma.citizen.findUnique({
      where: { id: citizenId, tenantId: this.tenantId },
      select: { id: true, tenantId: true },
    })) as { id: string; tenantId: string | null } | null;
    return row ? { id: row.id, tenantId: row.tenantId ?? null } : null;
  }

  /**
   * Datos de contacto de la conversación para el folio: teléfono del ciudadano
   * y teléfono de la línea de plataforma (vía conversation_meta.communication_line).
   */
  async findConversationContact(conversationId: string): Promise<ConversationContact | null> {
    requireTicketRead(this.scope);
    assertConversationId(conversationId);
    const row = (await this.prisma.conversation.findUnique({
      where: { id: conversationId, tenantId: this.tenantId },
      select: {
        id: true,
        citizenId: true,
        citizen: { select: { phone: true } },
        meta: { select: { communicationLine: { select: { phoneNumber: true } } } },
      },
    })) as {
      id: string;
      citizenId: string;
      citizen?: { phone: string | null } | null;
      meta?: { communicationLine?: { phoneNumber: string | null } | null } | null;
    } | null;

    if (!row) return null;
    return {
      id: row.id,
      citizenId: row.citizenId,
      userPhone: row.citizen?.phone ?? null,
      platformLine: row.meta?.communicationLine?.phoneNumber ?? null,
    };
  }

  async findActiveTicketByConversation(
    conversationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<Ticket | null> {
    requireTicketRead(this.scope);
    assertConversationId(conversationId);
    const conv = tx
      ? await tx.conversation.findUnique({
          where: { id: conversationId, tenantId: this.tenantId },
          select: { activeTicketId: true },
        })
      : ((await this.prisma.conversation.findUnique({
          where: { id: conversationId, tenantId: this.tenantId },
          select: { activeTicketId: true },
        })) as { activeTicketId?: string | null } | null);

    if (conv?.activeTicketId) {
      const byId = tx
        ? ((await tx.ticket.findUnique({
            where: {
              id: conv.activeTicketId,
              tenantId: this.tenantId,
              conversationId,
            },
          })) as unknown as Ticket | null)
        : ((await this.prisma.ticket.findUnique({
            where: {
              id: conv.activeTicketId,
              tenantId: this.tenantId,
              conversationId,
            },
          })) as Ticket | null);
      if (byId && (byId.status === TicketStatus.OPEN || byId.status === TicketStatus.IN_PROGRESS)) {
        return byId;
      }
    }

    const activeWhere = {
      conversationId,
      tenantId: this.tenantId,
      conversation: { tenantId: this.tenantId },
      status: { in: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS] },
    };
    return tx
      ? (tx.ticket.findFirst({
          where: activeWhere,
        }) as unknown as Promise<Ticket | null>)
      : (this.prisma.ticket.findFirst({
          where: activeWhere,
        }) as Promise<Ticket | null>);
  }

  async createTicket(data: {
    conversationId: string;
    citizenId: string;
    folio: string;
    status: TicketStatus;
    priority: TicketPriority;
    source: TicketSource;
    title?: string;
    description?: string;
    departmentSlug?: string;
    tenantId?: string | null;
    createdAt?: Date;
  }): Promise<Ticket> {
    requireTicketWrite(this.scope);
    const { tenantId: requestedTenant, ...rest } = data;
    if (requestedTenant !== undefined && (requestedTenant ?? null) !== this.tenantId) {
      throw new AppError(
        'Ticket owner does not match the authorized scope',
        403,
        'TICKET_SCOPE_OWNERSHIP_MISMATCH',
      );
    }
    return (await this.prisma.ticket.create({
      data: { ...rest, tenantId: this.tenantId },
    })) as Ticket;
  }

  /** Marca el ticket activo de la conversación (o lo limpia con null). */
  setConversationActiveTicket(conversationId: string, ticketId: string | null): Promise<unknown> {
    requireTicketWrite(this.scope);
    return this.prisma.conversation.update({
      where: { id: conversationId, tenantId: this.tenantId },
      data: { activeTicketId: ticketId },
    }) as Promise<unknown>;
  }

  /**
   * Fija messages.ticket_id SOLO si aún no tiene ticket, para no reasignar
   * mensajes históricos a un ticket nuevo.
   */
  setMessageTicketId(messageId: string, ticketId: string): Promise<unknown> {
    requireTicketWrite(this.scope);
    return this.prisma.message.updateMany({
      where: { id: messageId, ticketId: null, tenantId: this.tenantId },
      data: { ticketId },
    }) as Promise<unknown>;
  }

  findTicketMessage(ticketId: string, messageId: string): Promise<TicketMessage | null> {
    requireTicketRead(this.scope);
    return this.prisma.ticketMessage.findFirst({
      where: { ticketId, messageId, ticket: { tenantId: this.tenantId } },
    }) as Promise<TicketMessage | null>;
  }

  findTicketById(ticketId: string): Promise<Ticket | null> {
    requireTicketRead(this.scope);
    return this.prisma.ticket.findFirst({
      where: { id: ticketId, tenantId: this.tenantId },
    }) as Promise<Ticket | null>;
  }

  findRecentByCitizen(citizenId: string, limit: number): Promise<Ticket[]> {
    requireTicketRead(this.scope);
    return this.prisma.ticket.findMany({
      where: { citizenId, tenantId: this.tenantId, citizen: { tenantId: this.tenantId } },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      take: limit,
    }) as Promise<Ticket[]>;
  }

  async createTicketMessage(data: {
    ticketId: string;
    messageId: string;
    actorType: TicketActorType;
  }): Promise<TicketMessage> {
    requireTicketWrite(this.scope);
    const [ticket, message] = await Promise.all([
      this.findTicketById(data.ticketId),
      this.prisma.message.findFirst({
        where: { id: data.messageId, tenantId: this.tenantId },
      }),
    ]);
    if (
      !ticket ||
      !message ||
      (message.conversationId && message.conversationId !== ticket.conversationId)
    ) {
      throw new AppError(
        'Ticket or message not found in the authorized scope',
        404,
        'TICKET_SCOPE_RESOURCE_NOT_FOUND',
      );
    }
    return this.prisma.ticketMessage.create({ data }) as Promise<TicketMessage>;
  }

  async updateTicket(ticketId: string, data: Record<string, unknown>): Promise<Ticket> {
    requireTicketWrite(this.scope);
    try {
      return (await this.prisma.ticket.update({
        where: { id: ticketId, tenantId: this.tenantId },
        data,
      })) as Ticket;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw AppError.notFound('Ticket no encontrado');
      }
      throw error;
    }
  }

  /**
   * Serializes assignment/transfer operations on one ticket row.
   *
   * Two concurrent operations must not interleave the ticket and conversation
   * updates (which would leave `tickets.department_slug` and
   * `conversations.assigned_dept` disagreeing). The row lock is taken inside
   * the caller's transaction. Narrow mocks without raw SQL simply skip it.
   */
  async lockTicketForAssignment(ticketId: string): Promise<void> {
    requireTicketWrite(this.scope);
    const raw = this.prisma.$queryRawUnsafe;
    if (!raw) return;
    if (this.tenantId === null) {
      await raw.call(
        this.prisma,
        'SELECT id FROM tickets WHERE id = $1::uuid AND tenant_id IS NULL FOR UPDATE',
        ticketId,
      );
      return;
    }
    await raw.call(
      this.prisma,
      'SELECT id FROM tickets WHERE id = $1::uuid AND tenant_id = $2::uuid FOR UPDATE',
      ticketId,
      this.tenantId,
    );
  }

  /**
   * Minimal tenant-scoped department projection used only to decide whether a
   * ticket may be assigned/transferred. It does not expose CRM fields and does
   * not require `tenant.crm.read`: the ticket module reads exactly what it
   * needs from its own authorized tenant partition.
   */
  async findDepartmentAssignmentTarget(slug: string): Promise<{
    id: string;
    slug: string;
    name: string;
    isActive: boolean;
    serviceSchedule: unknown;
    tenantTimezone: string | null;
    schedules: Array<{
      dayOfWeek: DepartmentDayOfWeek;
      isOpen: boolean;
      intervals: Array<{ startTime: string; endTime: string }>;
    }>;
    scheduleExceptions: Array<{
      type: DepartmentScheduleExceptionType;
      recurrenceType: DepartmentExceptionRecurrenceType;
      startDate: Date | null;
      endDate: Date | null;
      recurrenceStartsOn: Date | null;
      recurrenceEndsOn: Date | null;
      yearlyStartMonth: number | null;
      yearlyStartDay: number | null;
      yearlyEndMonth: number | null;
      yearlyEndDay: number | null;
      weeklyAnchorDate: Date | null;
      weekdays: DepartmentDayOfWeek[];
      intervals: Array<{ startTime: string; endTime: string }>;
    }>;
  } | null> {
    requireTicketRead(this.scope);
    if (this.tenantId === null || !this.prisma.department) return null;
    const row = await this.prisma.department.findFirst({
      where: { tenantId: this.tenantId, slug },
      select: {
        id: true,
        slug: true,
        name: true,
        isActive: true,
        serviceSchedule: true,
        tenant: { select: { timezone: true } },
      },
    });
    if (!row) return null;
    // Authoritative structured schedule: the ticket assignment must apply the
    // same exception precedence as the CRM availability endpoint. Narrow the
    // union client; stubs without these delegates simply have no schedule.
    const structured = this.prisma as Partial<
      Pick<PrismaService, 'departmentSchedule' | 'departmentScheduleException'>
    >;
    const [schedules, scheduleExceptions] = await Promise.all([
      structured.departmentSchedule
        ? structured.departmentSchedule.findMany({
            where: { departmentId: row.id, tenantId: this.tenantId },
            select: {
              dayOfWeek: true,
              isOpen: true,
              intervals: { select: { startTime: true, endTime: true } },
            },
          })
        : [],
      structured.departmentScheduleException
        ? structured.departmentScheduleException.findMany({
            where: { departmentId: row.id, tenantId: this.tenantId },
            select: {
              type: true,
              recurrenceType: true,
              startDate: true,
              endDate: true,
              recurrenceStartsOn: true,
              recurrenceEndsOn: true,
              yearlyStartMonth: true,
              yearlyStartDay: true,
              yearlyEndMonth: true,
              yearlyEndDay: true,
              weeklyAnchorDate: true,
              weekdays: true,
              intervals: { select: { startTime: true, endTime: true } },
            },
          })
        : [],
    ]);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      isActive: row.isActive,
      serviceSchedule: row.serviceSchedule,
      tenantTimezone: row.tenant?.timezone ?? null,
      schedules: schedules.map((schedule) => ({
        dayOfWeek: schedule.dayOfWeek,
        isOpen: schedule.isOpen,
        intervals: schedule.intervals.map((interval) => ({
          startTime: interval.startTime,
          endTime: interval.endTime,
        })),
      })),
      scheduleExceptions: scheduleExceptions.map((exception) => ({
        type: exception.type,
        recurrenceType: exception.recurrenceType,
        startDate: exception.startDate,
        endDate: exception.endDate,
        recurrenceStartsOn: exception.recurrenceStartsOn,
        recurrenceEndsOn: exception.recurrenceEndsOn,
        yearlyStartMonth: exception.yearlyStartMonth,
        yearlyStartDay: exception.yearlyStartDay,
        yearlyEndMonth: exception.yearlyEndMonth,
        yearlyEndDay: exception.yearlyEndDay,
        weeklyAnchorDate: exception.weeklyAnchorDate,
        weekdays: exception.weekdays,
        intervals: exception.intervals.map((interval) => ({
          startTime: interval.startTime,
          endTime: interval.endTime,
        })),
      })),
    };
  }

  /**
   * Rebuilds the target user's effective authorization in the ticket tenant
   * from persisted rows. Returns null when there is no membership at all.
   */
  async findAssigneeAuthorization(userId: string): Promise<TenantMemberAuthorization | null> {
    requireTicketRead(this.scope);
    if (this.tenantId === null || !this.prisma.tenantMembership) return null;
    return resolveTenantMemberAuthorization(
      this.prisma as Parameters<typeof resolveTenantMemberAuthorization>[0],
      this.tenantId,
      userId,
    );
  }

  /**
   * Conditional assignment update: the FSM terminal state is enforced in the
   * same statement as the write, so an assignment racing a close can never
   * resurrect a CLOSED ticket.
   */
  async updateTicketForAssignment(
    ticketId: string,
    data: Record<string, unknown>,
  ): Promise<Ticket> {
    requireTicketWrite(this.scope);
    try {
      return (await this.prisma.ticket.update({
        where: { id: ticketId, tenantId: this.tenantId, status: { not: TicketStatus.CLOSED } },
        data,
      })) as Ticket;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new AppError('Ticket is closed or not found', 409, 'TICKET_CLOSED');
      }
      throw error;
    }
  }

  /** Keeps the conversation department projection aligned with the ticket. */
  async setConversationDepartment(conversationId: string, departmentSlug: string): Promise<void> {
    requireTicketWrite(this.scope);
    try {
      await this.prisma.conversation.update({
        where: { id: conversationId, tenantId: this.tenantId },
        data: { assignedDept: departmentSlug },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw AppError.notFound('Conversación no encontrada');
      }
      throw error;
    }
  }

  async closeActiveByConversation(
    conversationId: string,
    options?: { reason?: string; summary?: string },
  ): Promise<Ticket | null> {
    const active = await this.findActiveTicketByConversation(conversationId);
    if (!active) {
      return null;
    }

    const closed = await this.updateTicket(active.id, {
      status: TicketStatus.CLOSED,
      closedAt: new Date(),
      assignedUserId: null,
      departmentSlug: null,
      ...(options?.reason !== undefined ? { closeReason: options.reason } : {}),
      ...(options?.summary !== undefined ? { closeSummary: options.summary } : {}),
    });
    await this.setConversationActiveTicket(conversationId, null);
    return closed;
  }

  listByConversation(conversationId: string, limit = 50): Promise<Ticket[]> {
    requireTicketRead(this.scope);
    return this.prisma.ticket.findMany({
      where: {
        conversationId,
        tenantId: this.tenantId,
        conversation: { tenantId: this.tenantId },
        citizen: { tenantId: this.tenantId },
      },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      take: limit,
      include: { _count: { select: { ticketMessages: true } } },
    }) as unknown as Promise<Ticket[]>;
  }

  /**
   * Listado CRM de tickets (entidades ticket reales, no conversaciones).
   * Paginación por cursor (id) y filtros por estado, prioridad, departamento,
   * agente y búsqueda por folio/nombre/teléfono del ciudadano.
   *
   * @deprecated Este cursor es inestable porque el orden usa `updatedAt`
   * (columna mutable). Usar {@link listTicketsPage}.
   */
  async listTickets(
    filters: ListTicketFilters,
  ): Promise<{ rows: TicketWithRelations[]; hasNextPage: boolean }> {
    requireTicketRead(this.scope);
    const rows = (await this.prisma.ticket.findMany({
      where: buildTicketListWhere(filters, this.tenantId),
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      take: filters.limit + 1,
      ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
      include: TICKET_RELATIONS_INCLUDE,
    })) as unknown as TicketWithRelations[];

    const hasNextPage = rows.length > filters.limit;
    return { rows: hasNextPage ? rows.slice(0, filters.limit) : rows, hasNextPage };
  }

  /**
   * Listado CRM paginado por OFFSET con total de filas.
   *
   * Ejecuta `findMany` y `count` en paralelo. Preferimos dos consultas antes
   * que `COUNT(*) OVER()` porque una página fuera de rango devolvería cero
   * filas y perderíamos el total, imposibilitando clampear la UI.
   *
   * `count` puede resolverse con un index-only scan cuando los índices
   * compuestos (status, updated_at, id) están presentes.
   *
   * @param knownTotal total ya calculado (caché). Cuando se provee, se omite
   * el `COUNT(*)`, que es la parte cara de la paginación.
   */
  async listTicketsPage(
    filters: PageTicketFilters,
    knownTotal?: number,
  ): Promise<{ rows: TicketWithRelations[]; totalItems: number }> {
    requireTicketRead(this.scope);
    const where = buildTicketListWhere(filters, this.tenantId);
    const skip = (filters.page - 1) * filters.limit;

    const [rows, totalItems] = await Promise.all([
      this.prisma.ticket.findMany({
        where,
        orderBy: buildTicketOrderBy(filters.sortBy, filters.sort),
        skip,
        take: filters.limit,
        include: TICKET_RELATIONS_INCLUDE,
      }) as unknown as Promise<TicketWithRelations[]>,
      knownTotal !== undefined ? Promise.resolve(knownTotal) : this.countTickets(where),
    ]);

    return { rows, totalItems };
  }

  /** Total de tickets que matchean el WHERE del listado. */
  countTickets(where: Prisma.TicketWhereInput): Promise<number> {
    requireTicketRead(this.scope);
    return this.prisma.ticket.count({ where: { ...where, tenantId: this.tenantId } });
  }

  /** Detalle de un ticket con ciudadano y conversación resueltos. */
  async findTicketWithRelations(ticketId: string): Promise<TicketWithRelations | null> {
    requireTicketRead(this.scope);
    return (await this.prisma.ticket.findFirst({
      where: {
        id: ticketId,
        tenantId: this.tenantId,
        conversation: { tenantId: this.tenantId },
        citizen: { tenantId: this.tenantId },
      },
      include: TICKET_RELATIONS_INCLUDE,
    })) as unknown as TicketWithRelations | null;
  }
}
