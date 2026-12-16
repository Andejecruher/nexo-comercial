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
import { QuotationRepository } from '../../services/quotations/quotation.repository';
import {
  QUOTATION_ADAPTER_ID,
  QUOTATION_ADAPTER_VERSION,
  QUOTATION_LIMITS,
  findQuotationField,
  isTerminalStatus,
  type QuotationCaseStatus,
} from '../../services/quotations/quotation.contract';
import { hashJson, sha256Hex } from '../../services/quotations/quotation.canonical';
import {
  consolidateQuotationFields,
  type CaseFieldOverride,
  type ExtractionFieldSnapshot,
} from '../../services/quotations/quotation-field.consolidation';
import { evaluateQuotationReadiness } from '../../services/quotations/quotation-readiness';
import { validateQuotationValue } from '../../services/quotations/quotation-values';

export type TenantOperation =
  | 'createCitizen'
  | 'updateCitizenProfile'
  | 'confirmCitizenRegistration'
  | 'tagCitizen'
  | 'validateNeighborhood'
  | 'closeTicket'
  | 'closeConversation'
  | 'assignDepartment'
  | 'escalateToHuman'
  | 'readQuotationCase'
  | 'updateQuotationCaseField'
  | 'requestSimulatedQuotation';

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
  readQuotationCase: ['caseId'],
  updateQuotationCaseField: ['caseId', 'fieldName', 'value', 'reason'],
  requestSimulatedQuotation: ['caseId'],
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
      case 'readQuotationCase':
        return this.readQuotationCase(input);
      case 'updateQuotationCaseField':
        return this.updateQuotationCaseField(input);
      case 'requestSimulatedQuotation':
        return this.requestSimulatedQuotation(input);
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

  // ── Quotation case ─────────────────────────────────────────────────────────

  private quotationRepository(): QuotationRepository {
    return new QuotationRepository(this.tx as unknown as PrismaService);
  }

  /** A case is reachable only through the execution's tenant and conversation. */
  private async ownedQuotationCase(caseId: string) {
    const quotation = await this.quotationRepository().findCase(this.binding.tenantId, caseId);
    if (!quotation) return undefined;
    if (
      quotation.conversationId &&
      quotation.conversationId !== this.binding.conversationId
    ) {
      return undefined;
    }
    if (
      quotation.citizenId &&
      quotation.citizenId.toLowerCase() !== this.binding.citizenId.toLowerCase()
    ) {
      return undefined;
    }
    return quotation;
  }

  private async readQuotationCase(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const caseId = textField(input, 'caseId');
    if (!caseId) return denied('invalid_parameters');
    const quotation = await this.ownedQuotationCase(caseId);
    if (!quotation) return denied('resource_outside_execution');
    const readiness = (quotation.readiness ?? {}) as { ready?: unknown };
    const missing = Array.isArray(quotation.missingInformation)
      ? quotation.missingInformation.length
      : 0;
    return {
      caseId: quotation.id,
      status: quotation.status,
      version: quotation.version,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      readinessReady: readiness.ready === true,
      missingCount: missing,
    };
  }

  private async updateQuotationCaseField(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const caseId = textField(input, 'caseId');
    const fieldName = textField(input, 'fieldName');
    const reason = textField(input, 'reason');
    if (!caseId || !fieldName || !reason) return denied('invalid_parameters');
    const definition = findQuotationField(fieldName);
    if (!definition) return { error: 'QUOTATION_FIELD_NOT_FOUND' };
    const checked = validateQuotationValue(definition, input.value);
    if (!checked.ok) {
      return { error: 'QUOTATION_FIELD_VALUE_REJECTED', reason: checked.code };
    }
    const quotation = await this.ownedQuotationCase(caseId);
    if (!quotation) return denied('resource_outside_execution');
    if (isTerminalStatus(quotation.status as QuotationCaseStatus)) {
      return { error: 'QUOTATION_CASE_TERMINAL' };
    }
    const existing = quotation.fields.find((field) => field.fieldName === fieldName);
    if (existing?.state === 'confirmed') {
      return hashJson(existing.value) === hashJson(checked.normalized)
        ? { caseId, field: fieldName, state: 'confirmed', updated: false }
        : { error: 'QUOTATION_FIELD_ALREADY_CONFIRMED' };
    }
    const outcome = await this.quotationRepository().upsertField({
      tenantId: this.binding.tenantId,
      caseId,
      fieldName,
      fieldType: definition.type,
      state: 'operator_entered',
      sourceKind: 'operator',
      value: checked.normalized,
      normalizedValue: checked.normalized,
      ...(existing?.sourceExtractionResultId
        ? { sourceExtractionResultId: existing.sourceExtractionResultId }
        : {}),
      ...(existing?.sourceExtractionFieldId
        ? { sourceExtractionFieldId: existing.sourceExtractionFieldId }
        : {}),
      provenance: {
        source: 'workflow_domain_tool',
        reason,
        recordedAt: new Date().toISOString(),
        ...(existing
          ? {
              previous: {
                state: existing.state,
                valueHash: hashJson(existing.value),
                version: existing.version,
              },
            }
          : {}),
      },
      reviewRequired: true,
      reviewReason: 'FIELD_NOT_CONFIRMED',
      decidedByUserId: this.binding.actorUserId,
      decisionReason: reason,
    });
    if (outcome.kind !== 'upserted') return { error: `QUOTATION_FIELD_${outcome.kind.toUpperCase()}` };
    await this.quotationRepository().appendEvent({
      tenantId: this.binding.tenantId,
      caseId,
      eventType: 'field.updated_by_workflow',
      toStatus: quotation.status as QuotationCaseStatus,
      actorUserId: this.binding.actorUserId,
      payload: {
        field: fieldName,
        state: 'operator_entered',
        valueHash: hashJson(checked.normalized),
        reason,
      },
    });
    return { caseId, field: fieldName, state: 'operator_entered', updated: true, version: outcome.version };
  }

  /**
   * Creates one durable quotation request for an already-ready case. It does
   * not call the adapter: a worker does that outside any transaction. A
   * document confirmation alone cannot reach this branch because readiness is
   * re-evaluated from persisted facts.
   */
  private async requestSimulatedQuotation(
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const caseId = textField(input, 'caseId');
    if (!caseId) return denied('invalid_parameters');
    let quotation = await this.ownedQuotationCase(caseId);
    if (!quotation) return denied('resource_outside_execution');
    if (isTerminalStatus(quotation.status as QuotationCaseStatus)) {
      return { error: 'QUOTATION_CASE_TERMINAL' };
    }
    const storedReadiness = (quotation.readiness ?? {}) as { ready?: unknown };
    if (quotation.status !== 'ready_for_quotation' || storedReadiness.ready !== true) {
      return { error: 'QUOTATION_NOT_READY', status: quotation.status };
    }

    const extractionFields: ExtractionFieldSnapshot[] = [];
    for (const document of quotation.documents) {
      if (!document.extractionResultId) continue;
      const snapshot = await this.quotationRepository().readExtractionSnapshot(
        this.binding.tenantId,
        document.extractionResultId,
      );
      if (!snapshot) continue;
      if (
        snapshot.schemaId !== quotation.schemaId ||
        snapshot.schemaVersion !== quotation.schemaVersion ||
        snapshot.schemaDigest !== quotation.schemaDigest
      ) {
        continue;
      }
      for (const field of snapshot.fields) {
        extractionFields.push({
          extractionResultId: snapshot.extractionResultId,
          fieldId: field.fieldId,
          fieldName: field.fieldName,
          state: field.state,
          value: field.value,
          normalizedValue: field.normalizedValue,
          decisionValue: field.decisionValue,
          decisionNormalizedValue: field.decisionNormalizedValue,
          provenance: field.provenance,
          evidenceCount: field.evidenceCount,
        });
      }
    }
    const overrides: CaseFieldOverride[] = quotation.fields
      .filter((field) =>
        ['confirmed', 'operator_entered', 'customer_provided'].includes(field.state),
      )
      .map((field) => ({
        fieldName: field.fieldName,
        state: field.state as CaseFieldOverride['state'],
        sourceKind: field.sourceKind as CaseFieldOverride['sourceKind'],
        value: field.value,
        normalizedValue: field.normalizedValue,
        provenance: (field.provenance ?? {}) as Record<string, unknown>,
        version: field.version,
      }));
    const consolidated = consolidateQuotationFields({ extractionFields, overrides });
    const decision = evaluateQuotationReadiness({
      status: quotation.status as QuotationCaseStatus,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      schemaDigest: quotation.schemaDigest,
      fields: consolidated,
      evaluationDate: new Date(),
      canQuote: true,
    });
    if (!decision.ready) {
      return {
        error: 'QUOTATION_NOT_READY',
        reasons: decision.reasons.map((reason) => reason.code),
      };
    }

    const inputSnapshot = {
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      quotationType: quotation.quotationType,
      fields: consolidated
        .filter((field) => field.value !== null && field.value !== undefined)
        .map((field) => ({
          name: field.fieldName,
          value: field.value,
          state: field.state,
          source: field.sourceKind,
        })),
    };
    const inputHash = hashJson(inputSnapshot);
    const requestHash = hashJson({
      tenantId: this.binding.tenantId,
      caseId,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      schemaDigest: quotation.schemaDigest,
      adapterId: QUOTATION_ADAPTER_ID,
      adapterVersion: QUOTATION_ADAPTER_VERSION,
      inputHash,
    });
    const idempotencyKey = sha256Hex(`${this.binding.tenantId}:${caseId}:${requestHash}`);

    const transition = await this.quotationRepository().transitionCase({
      tenantId: this.binding.tenantId,
      caseId,
      fromStatus: 'ready_for_quotation',
      toStatus: 'quoting',
      expectedVersion: quotation.version,
      actorUserId: this.binding.actorUserId,
      reason: 'quotation_requested_by_workflow',
      readiness: decision,
      readinessHash: decision.decisionHash,
      missingInformation: decision.missingInformation,
    });
    if (transition.kind !== 'updated') {
      quotation = (await this.ownedQuotationCase(caseId))!;
      if (quotation.status !== 'quoting') {
        return { error: 'QUOTATION_CASE_CONFLICT' };
      }
    } else {
      quotation = transition.case;
    }

    const created = await this.quotationRepository().createRequest({
      tenantId: this.binding.tenantId,
      caseId,
      requestedByUserId: this.binding.actorUserId,
      principalKind: 'human_initiated',
      correlationId: quotation.correlationId,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      schemaDigest: quotation.schemaDigest,
      inputSnapshot,
      inputHash,
      requestHash,
      idempotencyKey,
      adapterId: QUOTATION_ADAPTER_ID,
      adapterVersion: QUOTATION_ADAPTER_VERSION,
      deadlineAt: new Date(
        Date.now() + QUOTATION_LIMITS.requestDeadlineSeconds * 1000,
      ),
    });
    switch (created.kind) {
      case 'created':
        return { requestId: created.request.id, status: created.request.status, replay: false };
      case 'replay':
        return { requestId: created.request.id, status: created.request.status, replay: true };
      case 'incompatible':
        return { error: 'QUOTATION_REPLAY_INCOMPATIBLE' };
      case 'case_not_found':
        return denied('resource_outside_execution');
      case 'case_not_quoting':
        return { error: 'QUOTATION_CASE_NOT_QUOTING' };
    }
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
