/**
 * Tenant-scoped domain adapters for private AI execution.
 *
 * Every adapter runs inside the caller's transaction (`AiExecutionAuthorization`
 * already opened one) using repositories/services bound to that transaction.
 * They must never open a nested/independent transaction, never call an external
 * provider, and never trust a tenant/actor/resource id supplied by the model.
 *
 * Scope is derived from the server-side execution binding (tenant, bound
 * conversation, bound citizen, bound line). The model may only name resources
 * that already belong to that binding.
 */
import { randomUUID } from 'node:crypto';
import { LeadStatus, Prisma } from '@prisma/client';
import type { ConversationFlowState } from '../../types/whatsapp.types';
import { VALID_TRANSITIONS } from '../../config/conversation-states';
import type { PrismaService } from '../../services/prisma.service';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { NeighborhoodRepository } from '../../repositories/neighborhood.repository';
import { ConversationRepository } from '../../repositories/conversation.repository';
import {
  TicketRepository,
  type TicketPrismaLike,
} from '../../repositories/ticket.repository';
import { TicketService } from '../../services/tickets/ticket.service';
import { verifiedTenantCrmScope } from '../../repositories/crm-scope';
import { verifiedTenantMessagingScope } from '../../repositories/messaging-scope';
import { verifiedTenantTicketScope } from '../../repositories/ticket-scope';
import { citizenHasCompleteRegistrationProfile } from '../../utils/citizen-profile';
import { TicketStatus } from '../../services/tickets/ticket.types';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import type { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';

export type TenantOperation =
  | 'createCitizen'
  | 'updateCitizenProfile'
  | 'confirmCitizenRegistration'
  | 'tagCitizen'
  | 'validateNeighborhood'
  | 'closeTicket'
  | 'closeConversation'
  | 'assignDepartment'
  | 'escalateToHuman';

/** Fields each operation may receive. Nothing else is forwarded to the adapter. */
export const TENANT_OPERATIONS: Readonly<Record<TenantOperation, readonly string[]>> = {
  createCitizen: ['phone', 'profileName', 'consentGiven'],
  updateCitizenProfile: ['citizenId', 'phone', 'name', 'neighborhood', 'email', 'interests'],
  confirmCitizenRegistration: ['citizenId', 'phone', 'conversationId'],
  tagCitizen: ['citizenId', 'tags', 'source'],
  validateNeighborhood: ['query'],
  closeTicket: ['ticketId', 'conversationId', 'reason', 'summary'],
  closeConversation: ['conversationId', 'reason', 'summary'],
  assignDepartment: ['conversationId', 'departmentSlug'],
  escalateToHuman: ['conversationId', 'reason'],
};

export const TENANT_OPERATION_KEYS = Object.keys(TENANT_OPERATIONS) as TenantOperation[];

export function isTenantOperation(value: string): value is TenantOperation {
  return (TENANT_OPERATION_KEYS as readonly string[]).includes(value);
}

export interface TenantAdapterBinding {
  tenantId: string;
  actorUserId: string;
  conversationId: string;
  citizenId: string;
  communicationLineId: string;
}

const CLOSE_REASONS = new Set([
  'resolved',
  'spam',
  'duplicate',
  'timeout',
  'user_request',
  'other',
]);

function textField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeNeighborhood(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeInterests(interests: unknown): string[] | undefined {
  if (!Array.isArray(interests)) return undefined;
  return [
    ...new Set(
      interests
        .filter((entry): entry is string => typeof entry === 'string')
        .map((value) => value.trim().toLowerCase().replace(/\s+/g, '_')),
    ),
  ].filter(Boolean);
}

function reasonValue(input: Record<string, unknown>): string | undefined {
  const reason = textField(input, 'reason');
  return reason && CLOSE_REASONS.has(reason) ? reason : undefined;
}

function denied(reason: string, message?: string): Record<string, unknown> {
  return { error: 'AI_TOOL_DENIED', reason, ...(message ? { message } : {}) };
}

/**
 * Runs only inside an existing transaction. `tx` is a Prisma.TransactionClient
 * that has no `$transaction`; repositories constructed with it therefore run
 * their work on the same transaction instead of opening a new one.
 */
export class TenantDomainAdapter {
  private readonly crmWrite;
  private readonly tickets: TicketService;
  private readonly conversations: ConversationRepository;
  private readonly citizens: CitizenRepository;
  private readonly neighborhoods: NeighborhoodRepository;

  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly binding: TenantAdapterBinding,
    realtimeNotifier?: RealtimeNotifier,
  ) {
    const db = tx as unknown as PrismaService;
    this.crmWrite = verifiedTenantCrmScope(binding.tenantId, 'ai.private.execution');
    this.citizens = new CitizenRepository(db);
    this.neighborhoods = new NeighborhoodRepository(db);
    this.conversations = new ConversationRepository(
      db,
      verifiedTenantMessagingScope(binding.tenantId, 'ai.private.execution', 'write'),
    );
    const ticketScope = verifiedTenantTicketScope(
      binding.tenantId,
      'ai.private.execution',
      'write',
    );
    // The notifier writes the ticket domain events in the SAME transaction as
    // the domain effect and the AI receipt. Without one (tests/legacy) no event
    // is invented, matching the HTTP path.
    this.tickets = new TicketService(
      new TicketRepository(tx as unknown as TicketPrismaLike, ticketScope),
      ticketScope,
      realtimeNotifier,
      // The adapter already owns a transaction: ticket effects and their
      // domain events must use it, never open a nested one.
      tx as unknown as PrismaService,
      true,
    );
  }

  async execute(
    operation: TenantOperation,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    switch (operation) {
      case 'createCitizen':
        return this.createCitizen(input);
      case 'updateCitizenProfile':
        return this.updateCitizenProfile(input);
      case 'confirmCitizenRegistration':
        return this.confirmCitizenRegistration(input);
      case 'tagCitizen':
        return this.tagCitizen(input);
      case 'validateNeighborhood':
        return this.validateNeighborhood(input);
      case 'closeTicket':
        return this.closeTicket(input);
      case 'closeConversation':
        return this.closeConversation(input);
      case 'assignDepartment':
        return this.assignDepartment(input);
      case 'escalateToHuman':
        return this.escalateToHuman(input);
    }
  }

  // ── CRM ────────────────────────────────────────────────────────────────────

  private async createCitizen(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (input.openConversation === true) {
      return denied('conversation_open_blocked');
    }
    const phone = textField(input, 'phone');
    if (!phone) return denied('invalid_parameters');
    // The run is bound to an existing citizen; creation can never target a
    // different phone than the bound conversation.
    const citizen = await this.citizens.findById(this.binding.citizenId, this.crmWrite);
    if (!citizen) return { error: 'CITIZEN_NOT_FOUND' };
    if (!citizen.phone || normalizePhoneForStorage(phone) !== citizen.phone) {
      return denied('resource_outside_execution');
    }
    if (input.consentGiven === true && !citizen.consentGiven) {
      await this.citizens.giveConsent(citizen.id, this.crmWrite);
    }
    return {
      citizenId: citizen.id,
      phone: citizen.phone,
      name: citizen.name ?? undefined,
      created: false,
      alreadyExists: true,
    };
  }

  private async updateCitizenProfile(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const citizenId = textField(input, 'citizenId');
    const citizen = await this.citizens.findById(this.binding.citizenId, this.crmWrite);
    if (!citizen || (citizenId !== undefined && citizenId.toLowerCase() !== citizen.id)) {
      return denied('resource_outside_execution');
    }

    let neighborhoodId: string | undefined;
    let neighborhoodName: string | null | undefined;
    const neighborhoodInput = textField(input, 'neighborhood');
    if (neighborhoodInput !== undefined) {
      const neighborhood = await this.neighborhoods.findByNameInsensitiveOrNameLower({
        name: neighborhoodInput,
        nameLower: normalizeNeighborhood(neighborhoodInput),
      });
      if (!neighborhood) {
        return { error: 'INVALID_NEIGHBORHOOD', query: neighborhoodInput };
      }
      neighborhoodId = neighborhood.id;
      neighborhoodName = neighborhood.name;
    }

    await this.citizens.updateCitizen(
      citizen.id,
      {
        ...(textField(input, 'name') !== undefined && { name: textField(input, 'name') }),
        ...(textField(input, 'email') !== undefined && { email: textField(input, 'email') }),
        ...(neighborhoodId !== undefined && { neighborhoodId }),
        ...(neighborhoodName !== undefined && { neighborhood: neighborhoodName }),
        ...(normalizeInterests(input.interests) !== undefined && {
          interests: normalizeInterests(input.interests),
        }),
      },
      this.crmWrite,
    );
    return { updated: true };
  }

  private async confirmCitizenRegistration(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const citizenId = textField(input, 'citizenId');
    if (citizenId !== undefined && citizenId.toLowerCase() !== this.binding.citizenId) {
      return denied('resource_outside_execution');
    }
    const conversationId = textField(input, 'conversationId');
    if (conversationId !== undefined && conversationId !== this.binding.conversationId) {
      return denied('resource_outside_execution');
    }

    const citizen = await this.citizens.findById(this.binding.citizenId, this.crmWrite);
    if (!citizen) return { error: 'CITIZEN_NOT_FOUND' };
    if (
      !citizenHasCompleteRegistrationProfile({
        name: citizen.name,
        phone: citizen.phone,
        neighborhoodId: citizen.neighborhoodId,
        neighborhood: citizen.neighborhood,
      })
    ) {
      return { confirmed: false, error: 'INCOMPLETE_PROFILE' };
    }

    const updated = await this.citizens.updateLeadStatus(
      citizen.id,
      LeadStatus.converted,
      this.crmWrite,
    );

    let ticketClosed = false;
    const activeTicket = await this.tickets.getActiveTicketByConversation(this.binding.conversationId);
    if (activeTicket) {
      await this.tickets.closeTicket(activeTicket.id, {
        reason: 'REGISTRATION_COMPLETED',
        summary: 'Registro ciudadano completado y confirmado.',
      });
      ticketClosed = true;
    }

    return {
      confirmed: true,
      ticketClosed,
      citizen: { id: updated.id, phone: updated.phone, leadStatus: updated.leadStatus },
    };
  }

  private async tagCitizen(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const citizenId = textField(input, 'citizenId');
    if (citizenId !== undefined && citizenId.toLowerCase() !== this.binding.citizenId) {
      return denied('resource_outside_execution');
    }
    const citizen = await this.citizens.findByIdMinimal(this.binding.citizenId, this.crmWrite);
    if (!citizen) return { error: 'CITIZEN_NOT_FOUND' };

    const rawTags = Array.isArray(input.tags) ? input.tags : [];
    const names = [
      ...new Set(
        rawTags
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    if (names.length === 0) return denied('invalid_parameters');

    const existing = await this.tx.tag.findMany({
      where: { tenantId: this.binding.tenantId, name: { in: names, mode: 'insensitive' } },
      select: { id: true, name: true },
    });
    const byName = new Map(existing.map((tag) => [tag.name.toLowerCase(), tag.id]));
    for (const name of names) {
      if (byName.has(name)) continue;
      try {
        const created = await this.tx.tag.create({
          data: { tenantId: this.binding.tenantId, name },
          select: { id: true },
        });
        byName.set(name, created.id);
      } catch (error) {
        if ((error as { code?: string }).code !== 'P2002') throw error;
        const concurrent = await this.tx.tag.findFirst({
          where: { tenantId: this.binding.tenantId, name: { equals: name, mode: 'insensitive' } },
          select: { id: true },
        });
        if (!concurrent) throw error;
        byName.set(name, concurrent.id);
      }
    }

    const tagIds = names.map((name) => byName.get(name)!).filter(Boolean);
    const already = await this.tx.citizenTag.findMany({
      where: { citizenId: citizen.id, tagId: { in: tagIds } },
      select: { tagId: true },
    });
    const present = new Set(already.map((row) => row.tagId));
    const missing = tagIds.filter((id) => !present.has(id));
    if (missing.length > 0) {
      await this.tx.citizenTag.createMany({
        data: missing.map((tagId) => ({
          id: randomUUID(),
          tenantId: this.binding.tenantId,
          citizenId: citizen.id,
          tagId,
          assignedById: this.binding.actorUserId,
        })),
        skipDuplicates: true,
      });
    }

    const nameById = new Map([...byName.entries()].map(([name, id]) => [id, name]));
    return {
      success: true,
      assigned: missing.map((id) => nameById.get(id) ?? id),
      skipped: tagIds.filter((id) => present.has(id)).map((id) => nameById.get(id) ?? id),
    };
  }

  private async validateNeighborhood(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const query = textField(input, 'query');
    if (!query) return denied('invalid_parameters');
    const normalized = normalizeNeighborhood(query);
    const exact = await this.neighborhoods.findByNameInsensitiveOrNameLower({
      name: query,
      nameLower: normalized,
    });
    if (exact) {
      return {
        valid: true,
        neighborhoodId: exact.id,
        neighborhoodName: exact.name,
        suggestions: [],
      };
    }
    const suggestions = await this.neighborhoods.listSuggestions({
      query,
      normalizedQuery: normalized,
      limit: 5,
    });
    return { valid: false, neighborhoodId: null, neighborhoodName: null, suggestions };
  }

  // ── Tickets / handover ─────────────────────────────────────────────────────

  private async closeTicket(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const conversationId = textField(input, 'conversationId');
    if (conversationId !== undefined && conversationId !== this.binding.conversationId) {
      return denied('resource_outside_execution');
    }
    const ticketId = textField(input, 'ticketId');
    if (ticketId !== undefined) {
      const owned = await this.tx.ticket.findFirst({
        where: {
          id: ticketId,
          tenantId: this.binding.tenantId,
          conversationId: this.binding.conversationId,
        },
        select: { id: true },
      });
      if (!owned) return denied('resource_outside_execution');
    }

    const result = await this.tickets.closeActiveTicketByRef(
      ticketId !== undefined
        ? { ticketId }
        : { conversationId: this.binding.conversationId },
      {
        ...(reasonValue(input) !== undefined && { reason: reasonValue(input) }),
        ...(textField(input, 'summary') !== undefined && { summary: textField(input, 'summary') }),
      },
    );
    return {
      ticketId: result.ticketId,
      conversationId: result.conversationId,
      folio: result.folio,
      closedAt: result.closedAt.toISOString(),
    };
  }

  private async closeConversation(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.ownsConversation(input)) return denied('resource_outside_execution');
    const activeTicket = await this.tickets.getActiveTicketByConversation(
      this.binding.conversationId,
    );
    if (activeTicket) {
      await this.tickets.closeTicket(activeTicket.id, {
        ...(reasonValue(input) !== undefined && { reason: reasonValue(input) }),
        ...(textField(input, 'summary') !== undefined && { summary: textField(input, 'summary') }),
      });
    }
    await this.transition('CLOSED');
    await this.tx.conversation.updateMany({
      where: { id: this.binding.conversationId, tenantId: this.binding.tenantId },
      data: { status: 'closed' },
    });
    return {
      conversationId: this.binding.conversationId,
      closed: true,
      reason: reasonValue(input),
    };
  }

  private async assignDepartment(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.ownsConversation(input)) return denied('resource_outside_execution');
    const departmentSlug = textField(input, 'departmentSlug');
    if (!departmentSlug) return denied('invalid_parameters');

    const activeTicket = await this.tickets.getActiveTicketByConversation(
      this.binding.conversationId,
    );
    if (activeTicket) {
      await this.tickets.assignTicket(activeTicket.id, { departmentSlug });
    }
    await this.transition('DEPARTMENT_ROUTING', { departmentSlug });
    await this.silenceBot();
    return {
      conversationId: this.binding.conversationId,
      assigned: true,
      departmentSlug,
      aiActive: false,
      flowState: 'DEPARTMENT_ROUTING',
    };
  }

  private async escalateToHuman(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.ownsConversation(input)) return denied('resource_outside_execution');
    const reason = textField(input, 'reason');
    const activeTicket = await this.tickets.getActiveTicketByConversation(
      this.binding.conversationId,
    );
    if (activeTicket) {
      if (activeTicket.status === TicketStatus.OPEN) {
        await this.tickets.updateStatus(activeTicket.id, TicketStatus.IN_PROGRESS, {
          ...(reason !== undefined && { escalationReason: reason }),
        });
      } else if (activeTicket.status !== TicketStatus.IN_PROGRESS) {
        return { error: 'INVALID_TICKET_TRANSITION', status: activeTicket.status };
      }
    }
    await this.transition('ESCALATED');
    await this.silenceBot();
    return {
      conversationId: this.binding.conversationId,
      escalated: true,
      flowState: 'ESCALATED',
      reason,
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private ownsConversation(input: Record<string, unknown>): boolean {
    const conversationId = textField(input, 'conversationId');
    return conversationId === undefined || conversationId === this.binding.conversationId;
  }

  private async transition(
    to: ConversationFlowState,
    opts?: { departmentSlug?: string },
  ): Promise<void> {
    const meta = await this.tx.conversationMeta.findFirst({
      where: { conversationId: this.binding.conversationId, tenantId: this.binding.tenantId },
      select: { flowState: true, version: true },
    });
    if (!meta) throw new Error('CONVERSATION_META_NOT_FOUND');
    const from = meta.flowState as ConversationFlowState;
    if (!VALID_TRANSITIONS[from]?.includes(to)) {
      throw new Error(`INVALID_TRANSITION:${from}->${to}`);
    }
    await this.conversations.updateFlowStateInTransaction(
      this.tx,
      this.binding.conversationId,
      to,
      meta.version,
      {
        ...(opts?.departmentSlug !== undefined && { departmentSlug: opts.departmentSlug }),
      },
    );
  }

  private async silenceBot(): Promise<void> {
    await this.tx.conversation.updateMany({
      where: { id: this.binding.conversationId, tenantId: this.binding.tenantId },
      data: { attendanceMode: 'human', botEnabled: false },
    });
  }
}
