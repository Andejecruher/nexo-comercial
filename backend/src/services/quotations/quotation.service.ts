import { randomUUID } from 'node:crypto';
import type { TenantContext } from '../tenants/tenant-context.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { AppError } from '../../utils/app-error';
import {
  QUOTATION_ADAPTER_ID,
  QUOTATION_ADAPTER_VERSION,
  QUOTATION_LIMITS,
  QUOTATION_SCHEMA_DIGEST,
  QUOTATION_SCHEMA_ID,
  QUOTATION_SCHEMA_VERSION,
  QUOTATION_TYPE_VEHICLE,
  canTransition,
  findQuotationField,
  isTerminalStatus,
  type QuotationCaseStatus,
} from './quotation.contract';
import { hashJson, sha256Hex } from './quotation.canonical';
import {
  consolidateQuotationFields,
  type CaseFieldOverride,
  type ConsolidatedField,
  type ExtractionFieldSnapshot,
} from './quotation-field.consolidation';
import { evaluateQuotationReadiness, type ReadinessDecision } from './quotation-readiness';
import {
  EXTRACTION_QUOTATION_MAPPING_REGISTRY,
  applyExtractionQuotationMapping,
} from './quotation-extraction.mapping';
import {
  QuotationAdapterRecoverableError,
  QuotationAdapterTimeoutError,
  type QuotationAdapter,
  type QuotationAdapterResponse,
} from './quotation-adapter.port';
import {
  QuotationRepository,
  type QuotationCaseView,
} from './quotation.repository';
import {
  toQuotationCaseDto,
  toQuotationRequestDto,
  type QuotationCaseDto,
  type QuotationRequestDto,
  type QuotationResultDto,
} from './quotation.dto';
import { validateQuotationValue } from './quotation-values';

export interface QuotationServiceOptions {
  repository: QuotationRepository;
  adapter: QuotationAdapter;
  /** Outer kill switch for the quotation case surface. Default off. */
  gate: () => boolean;
  /** Separate switch for invoking the simulated adapter. Default off. */
  simulatedAdapterGate: () => boolean;
  /** Declares a durable quotation consumer exists. */
  consumerAvailable: () => boolean;
  now?: () => Date;
  /**
   * Reads the persisted conversational-control state. Human attention blocks
   * automated quotation; it never blocks a manual, authorized case edit.
   */
  controlReader?: (conversationId: string) => Promise<string | undefined>;
  adapterTimeoutMs?: number;
}

const authorityDenied = (): AppError =>
  new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
const capabilityDisabled = (): AppError =>
  new AppError('Tenant capability is not enabled', 403, 'TENANT_CAPABILITY_DISABLED');
const caseNotFound = (): AppError =>
  new AppError('Quotation case not found', 404, 'QUOTATION_CASE_NOT_FOUND');
const requestNotFound = (): AppError =>
  new AppError('Quotation request not found', 404, 'QUOTATION_REQUEST_NOT_FOUND');

export class QuotationService {
  private readonly now: () => Date;

  constructor(private readonly options: QuotationServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  // ── Authority ────────────────────────────────────────────────────────────

  private assertReadAuthority(context: TenantContext): void {
    if (context.kind !== 'tenant' || context.tenantStatus !== 'active') throw authorityDenied();
    if (
      !context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG) ||
      !context.permissions.includes(TENANT_AI_EXECUTION_PERMISSION_SLUG)
    ) {
      throw authorityDenied();
    }
  }

  private assertManageAuthority(context: TenantContext): void {
    this.assertReadAuthority(context);
    if (!context.capabilities.aiExecution) throw capabilityDisabled();
    if (!this.options.gate()) {
      throw new AppError('Quotation cases are disabled', 503, 'QUOTATION_CASES_DISABLED');
    }
  }

  private canQuote(context: TenantContext): boolean {
    return (
      context.permissions.includes(TENANT_AI_EXECUTION_PERMISSION_SLUG) &&
      context.capabilities.aiExecution
    );
  }

  private async ownedCase(context: TenantContext, caseId: string): Promise<QuotationCaseView> {
    const found = await this.options.repository.findCase(context.tenantId, caseId);
    if (!found) throw caseNotFound();
    return found;
  }

  /**
   * An extraction result is compatible with a case when either it is pinned to
   * the very same schema identity (legacy exact pin) or a closed, versioned
   * mapping contract connects the extraction schema to the case's quotation
   * schema. A digest is never ignored: the mapping registry compares the
   * persisted source digest with the published extraction schema digest.
   */
  private extractionSchemaCompatible(
    quotation: QuotationCaseView,
    snapshot: { schemaId: string; schemaVersion: number; schemaDigest: string },
  ): boolean {
    if (
      snapshot.schemaId === quotation.schemaId &&
      snapshot.schemaVersion === quotation.schemaVersion &&
      snapshot.schemaDigest === quotation.schemaDigest
    ) {
      return true;
    }
    return (
      EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
        sourceSchemaId: snapshot.schemaId,
        sourceSchemaVersion: snapshot.schemaVersion,
        sourceSchemaDigest: snapshot.schemaDigest,
        targetSchemaId: quotation.schemaId,
        targetSchemaVersion: quotation.schemaVersion,
        targetSchemaDigest: quotation.schemaDigest,
      }) !== null
    );
  }

  // ── Admission ────────────────────────────────────────────────────────────

  async createCase(
    context: TenantContext,
    input: {
      quotationType?: string;
      citizenId?: string;
      conversationId?: string;
      schemaVersion?: number;
    },
  ): Promise<QuotationCaseDto> {
    this.assertManageAuthority(context);
    const quotationType = input.quotationType ?? QUOTATION_TYPE_VEHICLE;
    if (quotationType !== QUOTATION_TYPE_VEHICLE) {
      throw new AppError('Quotation type is not supported', 422, 'QUOTATION_TYPE_UNSUPPORTED');
    }
    if ((input.schemaVersion ?? QUOTATION_SCHEMA_VERSION) !== QUOTATION_SCHEMA_VERSION) {
      throw new AppError(
        'Quotation schema version is not available',
        422,
        'QUOTATION_SCHEMA_NOT_AVAILABLE',
      );
    }
    const active = await this.options.repository.countActive(context.tenantId);
    if (active >= QUOTATION_LIMITS.maxActiveCasesPerTenant) {
      throw new AppError('Quotation queue is full', 429, 'QUOTATION_BACKPRESSURE');
    }
    const requestHash = hashJson({
      tenantId: context.tenantId,
      quotationType,
      schemaId: QUOTATION_SCHEMA_ID,
      schemaVersion: QUOTATION_SCHEMA_VERSION,
      schemaDigest: QUOTATION_SCHEMA_DIGEST,
      citizenId: input.citizenId,
      conversationId: input.conversationId,
      createdByUserId: context.userId,
    });
    const created = await this.options.repository.createCase({
      tenantId: context.tenantId,
      ...(input.citizenId !== undefined ? { citizenId: input.citizenId } : {}),
      ...(input.conversationId !== undefined
        ? { conversationId: input.conversationId }
        : {}),
      createdByUserId: context.userId,
      correlationId: randomUUID(),
      quotationType,
      schemaId: QUOTATION_SCHEMA_ID,
      schemaVersion: QUOTATION_SCHEMA_VERSION,
      schemaDigest: QUOTATION_SCHEMA_DIGEST,
      requestHash,
    });
    return toQuotationCaseDto(created);
  }

  async getCase(context: TenantContext, caseId: string): Promise<QuotationCaseDto> {
    this.assertReadAuthority(context);
    return toQuotationCaseDto(await this.ownedCase(context, caseId));
  }

  async listCases(
    context: TenantContext,
    input: { status?: QuotationCaseStatus; limit?: number },
  ): Promise<QuotationCaseDto[]> {
    this.assertReadAuthority(context);
    const rows = await this.options.repository.listCases({
      tenantId: context.tenantId,
      ...(input.status ? { status: input.status } : {}),
      limit: Math.min(Math.max(input.limit ?? 20, 1), 100),
    });
    return rows.map(toQuotationCaseDto);
  }

  // ── Documents and fields ─────────────────────────────────────────────────

  async linkDocument(
    context: TenantContext,
    caseId: string,
    input: {
      attachmentId: string;
      processingResultId?: string;
      extractionResultId?: string;
    },
  ): Promise<QuotationCaseDto> {
    this.assertManageAuthority(context);
    const quotation = await this.ownedCase(context, caseId);
    if (isTerminalStatus(quotation.status as QuotationCaseStatus)) {
      throw new AppError('Quotation case is terminal', 409, 'QUOTATION_CASE_TERMINAL');
    }
    if (quotation.documents.length >= QUOTATION_LIMITS.maxDocumentsPerCase) {
      throw new AppError('Document limit reached', 429, 'QUOTATION_DOCUMENT_LIMIT');
    }

    let mappingProvenance: Record<string, unknown> | undefined;
    if (input.extractionResultId !== undefined) {
      const snapshot = await this.options.repository.readExtractionSnapshot(
        context.tenantId,
        input.extractionResultId,
      );
      if (!snapshot) {
        throw new AppError('Extraction not found', 404, 'EXTRACTION_NOT_FOUND');
      }
      if (!this.extractionSchemaCompatible(quotation, snapshot)) {
        throw new AppError(
          'Extraction schema is incompatible with the case',
          422,
          'QUOTATION_SCHEMA_INCOMPATIBLE',
        );
      }
      if (
        !['succeeded', 'partial'].includes(snapshot.resultStatus) ||
        snapshot.jobStatus !== 'succeeded'
      ) {
        throw new AppError(
          'Extraction result is not usable as evidence',
          409,
          'EXTRACTION_NOT_USABLE',
        );
      }
      if (snapshot.attachmentId !== input.attachmentId) {
        throw new AppError(
          'Document chain does not match the attachment',
          422,
          'DOCUMENT_CHAIN_MISMATCH',
        );
      }
      if (
        input.processingResultId !== undefined &&
        snapshot.sourceResultId !== input.processingResultId
      ) {
        throw new AppError(
          'Document chain does not match the processing result',
          422,
          'DOCUMENT_CHAIN_MISMATCH',
        );
      }
      const mapping = EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
        sourceSchemaId: snapshot.schemaId,
        sourceSchemaVersion: snapshot.schemaVersion,
        sourceSchemaDigest: snapshot.schemaDigest,
        targetSchemaId: quotation.schemaId,
        targetSchemaVersion: quotation.schemaVersion,
        targetSchemaDigest: quotation.schemaDigest,
      });
      if (mapping) {
        // Durable provenance: the exact mapping contract is recorded in the
        // append-only case event, not only in memory.
        mappingProvenance = {
          mappingId: mapping.mappingId,
          mappingVersion: mapping.mappingVersion,
          mappingDigest: mapping.digest,
          sourceSchemaId: mapping.sourceSchemaId,
          sourceSchemaVersion: mapping.sourceSchemaVersion,
          sourceSchemaDigest: mapping.sourceSchemaDigest,
          targetSchemaId: mapping.targetSchemaId,
          targetSchemaVersion: mapping.targetSchemaVersion,
          targetSchemaDigest: mapping.targetSchemaDigest,
        };
      }
    } else if (input.processingResultId !== undefined) {
      const processing = await this.options.repository.readProcessingResultOwner(
        context.tenantId,
        input.processingResultId,
      );
      if (!processing) {
        throw new AppError('Document result not found', 404, 'DOCUMENT_NOT_FOUND');
      }
      if (
        processing.attachmentId !== input.attachmentId ||
        processing.jobStatus !== 'succeeded'
      ) {
        throw new AppError(
          'Document result is not usable as evidence',
          409,
          'DOCUMENT_RESULT_NOT_CONFIRMED',
        );
      }
    }

    const linked = await this.options.repository.linkDocument({
      tenantId: context.tenantId,
      caseId,
      attachmentId: input.attachmentId,
      ...(input.processingResultId !== undefined
        ? { processingResultId: input.processingResultId }
        : {}),
      ...(input.extractionResultId !== undefined
        ? { extractionResultId: input.extractionResultId }
        : {}),
      linkedByUserId: context.userId,
    });
    if (linked.kind === 'case_not_found') throw caseNotFound();

    await this.options.repository.appendEvent({
      tenantId: context.tenantId,
      caseId,
      eventType: 'document.linked',
      toStatus: quotation.status as QuotationCaseStatus,
      actorUserId: context.userId,
      payload: {
        attachmentId: input.attachmentId,
        processingResultId: input.processingResultId,
        extractionResultId: input.extractionResultId,
        ...(mappingProvenance ? { mapping: mappingProvenance } : {}),
      },
    });
    return toQuotationCaseDto(await this.refresh(context, caseId));
  }

  async updateField(
    context: TenantContext,
    caseId: string,
    fieldName: string,
    input: {
      value: unknown;
      source: 'operator' | 'customer' | 'confirm';
      reason: string;
      expectedVersion?: number;
    },
  ): Promise<QuotationCaseDto> {
    this.assertManageAuthority(context);
    const quotation = await this.ownedCase(context, caseId);
    if (isTerminalStatus(quotation.status as QuotationCaseStatus)) {
      throw new AppError('Quotation case is terminal', 409, 'QUOTATION_CASE_TERMINAL');
    }
    const definition = findQuotationField(fieldName);
    if (!definition) {
      throw new AppError('Quotation field not found', 404, 'QUOTATION_FIELD_NOT_FOUND');
    }
    const checked = validateQuotationValue(definition, input.value);
    if (!checked.ok) {
      throw new AppError('Quotation field value rejected', 422, 'QUOTATION_FIELD_VALUE_REJECTED', {
        reason: checked.code,
      });
    }
    const existing = quotation.fields.find((field) => field.fieldName === fieldName);
    if (existing?.state === 'confirmed') {
      if (hashJson(existing.value) === hashJson(checked.normalized)) {
        return toQuotationCaseDto(quotation);
      }
      throw new AppError(
        'Quotation field is already confirmed with another value',
        409,
        'QUOTATION_FIELD_ALREADY_CONFIRMED',
      );
    }
    if (input.source === 'confirm' && input.reason.trim().length === 0) {
      throw new AppError('A confirmation reason is required', 422, 'QUOTATION_REASON_REQUIRED');
    }

    const state =
      input.source === 'confirm'
        ? 'confirmed'
        : input.source === 'customer'
          ? 'customer_provided'
          : 'operator_entered';
    const provenance = {
      source: input.source,
      recordedAt: this.now().toISOString(),
      ...(existing
        ? {
            previous: {
              state: existing.state,
              valueHash: hashJson(existing.value),
              version: existing.version,
            },
          }
        : {}),
      ...(existing?.sourceExtractionResultId
        ? { extractionResultId: existing.sourceExtractionResultId }
        : {}),
      ...(existing?.sourceExtractionFieldId
        ? { extractionFieldId: existing.sourceExtractionFieldId }
        : {}),
    };
    const outcome = await this.options.repository.upsertField({
      tenantId: context.tenantId,
      caseId,
      fieldName,
      fieldType: definition.type,
      state,
      sourceKind: input.source === 'confirm' ? 'operator' : input.source,
      value: checked.normalized,
      normalizedValue: checked.normalized,
      ...(existing?.sourceExtractionResultId
        ? { sourceExtractionResultId: existing.sourceExtractionResultId }
        : {}),
      ...(existing?.sourceExtractionFieldId
        ? { sourceExtractionFieldId: existing.sourceExtractionFieldId }
        : {}),
      provenance,
      reviewRequired: input.source !== 'confirm',
      ...(input.source !== 'confirm' ? { reviewReason: 'FIELD_NOT_CONFIRMED' } : {}),
      ...(input.source === 'confirm' ? { decidedByUserId: context.userId } : {}),
      decisionReason: input.reason,
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    });
    if (outcome.kind === 'case_not_found') throw caseNotFound();
    if (outcome.kind === 'case_terminal') {
      throw new AppError('Quotation case is terminal', 409, 'QUOTATION_CASE_TERMINAL');
    }
    if (outcome.kind === 'conflict') {
      throw new AppError('Quotation field changed concurrently', 409, 'QUOTATION_FIELD_CONFLICT');
    }
    await this.options.repository.appendEvent({
      tenantId: context.tenantId,
      caseId,
      eventType: input.source === 'confirm' ? 'field.confirmed' : 'field.updated',
      toStatus: quotation.status as QuotationCaseStatus,
      actorUserId: context.userId,
      payload: {
        field: fieldName,
        state,
        valueHash: hashJson(checked.normalized),
        reason: input.reason,
      },
    });
    return toQuotationCaseDto(await this.refresh(context, caseId));
  }

  async missingInformation(
    context: TenantContext,
    caseId: string,
  ): Promise<{ missingInformation: unknown; readinessHash: string }> {
    this.assertReadAuthority(context);
    const quotation = await this.ownedCase(context, caseId);
    const decision = await this.evaluate(context, quotation, { canQuote: true });
    return {
      missingInformation: decision.missingInformation,
      readinessHash: decision.decisionHash,
    };
  }

  // ── Readiness ────────────────────────────────────────────────────────────

  private async readConsolidated(
    context: TenantContext,
    quotation: QuotationCaseView,
  ): Promise<ConsolidatedField[]> {
    const extractionFields: ExtractionFieldSnapshot[] = [];
    for (const document of quotation.documents) {
      if (!document.extractionResultId) continue;
      const snapshot = await this.options.repository.readExtractionSnapshot(
        context.tenantId,
        document.extractionResultId,
      );
      if (!snapshot) continue;
      if (!this.extractionSchemaCompatible(quotation, snapshot)) continue;
      const sourceFields: ExtractionFieldSnapshot[] = snapshot.fields.map((field) => ({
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
      }));
      const mapping = EXTRACTION_QUOTATION_MAPPING_REGISTRY.resolve({
        sourceSchemaId: snapshot.schemaId,
        sourceSchemaVersion: snapshot.schemaVersion,
        sourceSchemaDigest: snapshot.schemaDigest,
        targetSchemaId: quotation.schemaId,
        targetSchemaVersion: quotation.schemaVersion,
        targetSchemaDigest: quotation.schemaDigest,
      });
      if (mapping) {
        extractionFields.push(...applyExtractionQuotationMapping(mapping, sourceFields).fields);
      } else {
        extractionFields.push(...sourceFields);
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
    return consolidateQuotationFields({ extractionFields, overrides });
  }

  private async evaluate(
    context: TenantContext,
    quotation: QuotationCaseView,
    options: { canQuote?: boolean } = {},
  ): Promise<ReadinessDecision> {
    const fields = await this.readConsolidated(context, quotation);
    return evaluateQuotationReadiness({
      status: quotation.status as QuotationCaseStatus,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      schemaDigest: quotation.schemaDigest,
      fields,
      evaluationDate: this.now(),
      canQuote: options.canQuote ?? this.canQuote(context),
    });
  }

  /**
   * Recomputes readiness and moves the case along the closed state machine.
   * It never declares `ready_for_quotation` from a model output: the decision
   * is the deterministic function above.
   */
  private async refresh(context: TenantContext, caseId: string): Promise<QuotationCaseView> {
    let quotation = await this.ownedCase(context, caseId);
    if (['quoting', 'quoted', 'completed', 'cancelled'].includes(quotation.status)) {
      return quotation;
    }
    const decision = await this.evaluate(context, quotation);
    const reviewCodes = new Set([
      'FIELD_AMBIGUOUS',
      'FIELD_CONTRADICTORY',
      'FIELD_NOT_CONFIRMED',
      'CATALOG_AMBIGUOUS',
      'INVOICE_VALUE_REQUIRED',
      'PRIVATE_USE_NOT_CONFIRMED',
      'CONFIGURATION_NOT_DECLARED',
      'SCHEMA_DIGEST_MISMATCH',
      'SCHEMA_VERSION_UNSUPPORTED',
      'SCHEMA_NOT_PINNED',
      'FIELD_VALUE_INVALID',
    ]);
    const desired: QuotationCaseStatus = decision.ready
      ? 'ready_for_quotation'
      : decision.reasons.some((reason) => reviewCodes.has(reason.code))
        ? 'review_required'
        : 'collecting_information';

    for (let guard = 0; guard < 3; guard += 1) {
      const current = quotation.status as QuotationCaseStatus;
      if (current === desired) break;
      if (canTransition(current, desired)) {
        const outcome = await this.options.repository.transitionCase({
          tenantId: context.tenantId,
          caseId,
          fromStatus: current,
          toStatus: desired,
          expectedVersion: quotation.version,
          actorUserId: context.userId,
          reason: decision.ready ? 'readiness_satisfied' : 'readiness_incomplete',
          readiness: decision,
          readinessHash: decision.decisionHash,
          missingInformation: decision.missingInformation,
        });
        if (outcome.kind !== 'updated') {
          quotation = await this.ownedCase(context, caseId);
          break;
        }
        quotation = outcome.case;
        continue;
      }
      if (current === 'draft') {
        const outcome = await this.options.repository.transitionCase({
          tenantId: context.tenantId,
          caseId,
          fromStatus: 'draft',
          toStatus: 'collecting_information',
          expectedVersion: quotation.version,
          actorUserId: context.userId,
          reason: 'case_opened',
          readiness: decision,
          readinessHash: decision.decisionHash,
          missingInformation: decision.missingInformation,
        });
        if (outcome.kind !== 'updated') break;
        quotation = outcome.case;
        continue;
      }
      break;
    }

    if (!['quoting', 'quoted', 'completed', 'cancelled'].includes(quotation.status)) {
      const recorded = await this.options.repository.recordReadiness({
        tenantId: context.tenantId,
        caseId,
        expectedVersion: quotation.version,
        readiness: decision,
        readinessHash: decision.decisionHash,
        missingInformation: decision.missingInformation,
        actorUserId: context.userId,
      });
      if (recorded.kind === 'recorded') quotation = recorded.case;
    }
    return quotation;
  }

  // ── Quotation requests ───────────────────────────────────────────────────

  async requestQuotation(
    context: TenantContext,
    caseId: string,
  ): Promise<QuotationRequestDto> {
    this.assertManageAuthority(context);
    if (!this.options.simulatedAdapterGate()) {
      throw new AppError('Simulated quotation is disabled', 503, 'QUOTATION_ADAPTER_DISABLED');
    }
    if (!this.options.consumerAvailable()) {
      throw new AppError(
        'No durable quotation consumer is configured',
        503,
        'EXECUTION_CONSUMER_UNAVAILABLE',
      );
    }
    let quotation = await this.ownedCase(context, caseId);
    if (isTerminalStatus(quotation.status as QuotationCaseStatus)) {
      throw new AppError('Quotation case is terminal', 409, 'QUOTATION_CASE_TERMINAL');
    }
    let decision: ReadinessDecision | undefined;
    if (quotation.status !== 'quoting') {
      decision = await this.evaluate(context, quotation);
      if (!decision.ready) {
        throw new AppError('Quotation case is not ready', 409, 'QUOTATION_NOT_READY', {
          reasons: decision.reasons.map((reason) => reason.code),
        });
      }
      if (this.options.controlReader && quotation.conversationId) {
        const control = await this.options.controlReader(quotation.conversationId);
        if (control !== 'automated') {
          throw new AppError(
            'Conversation is not under automated control',
            409,
            'WORKFLOW_HUMAN_CONTROL_ACTIVE',
          );
        }
      }
    }

    const fields = await this.readConsolidated(context, quotation);
    const inputSnapshot = {
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      quotationType: quotation.quotationType,
      fields: fields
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
      tenantId: context.tenantId,
      caseId,
      schemaId: quotation.schemaId,
      schemaVersion: quotation.schemaVersion,
      schemaDigest: quotation.schemaDigest,
      adapterId: QUOTATION_ADAPTER_ID,
      adapterVersion: QUOTATION_ADAPTER_VERSION,
      inputHash,
    });
    const idempotencyKey = sha256Hex(
      `${context.tenantId}:${caseId}:${requestHash}`,
    );

    if (quotation.status === 'quoting') {
      const active = await this.options.repository.findActiveRequest(context.tenantId, caseId);
      if (active) {
        if (active.requestHash !== requestHash) {
          throw new AppError(
            'An incompatible quotation request is active',
            409,
            'QUOTATION_REPLAY_INCOMPATIBLE',
          );
        }
        return toQuotationRequestDto(active, true);
      }
    } else if (quotation.status === 'ready_for_quotation') {
      const readyDecision = decision;
      if (!readyDecision) {
        throw new AppError('Quotation case is not ready', 409, 'QUOTATION_NOT_READY');
      }
      const transition = await this.options.repository.transitionCase({
        tenantId: context.tenantId,
        caseId,
        fromStatus: 'ready_for_quotation',
        toStatus: 'quoting',
        expectedVersion: quotation.version,
        actorUserId: context.userId,
        reason: 'quotation_requested',
        readiness: readyDecision,
        readinessHash: readyDecision.decisionHash,
        missingInformation: readyDecision.missingInformation,
      });
      if (transition.kind === 'updated') {
        quotation = transition.case;
      } else {
        quotation = await this.ownedCase(context, caseId);
        if (quotation.status !== 'quoting') {
          throw new AppError('Quotation case changed concurrently', 409, 'QUOTATION_CASE_CONFLICT');
        }
      }
    } else {
      throw new AppError('Quotation case is not ready', 409, 'QUOTATION_NOT_READY');
    }

    // The deadline is a real-time budget, not the reproducible readiness date.
    const deadlineAt = new Date(
      Date.now() + QUOTATION_LIMITS.requestDeadlineSeconds * 1000,
    );
    const created = await this.options.repository.createRequest({
      tenantId: context.tenantId,
      caseId,
      requestedByUserId: context.userId,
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
      deadlineAt,
    });
    switch (created.kind) {
      case 'created':
        return toQuotationRequestDto(created.request, false);
      case 'replay':
        return toQuotationRequestDto(created.request, true);
      case 'incompatible':
        throw new AppError(
          'An incompatible quotation request exists',
          409,
          'QUOTATION_REPLAY_INCOMPATIBLE',
        );
      case 'case_not_found':
        throw caseNotFound();
      case 'case_not_quoting':
        throw new AppError('Quotation case is not quoting', 409, 'QUOTATION_CASE_NOT_QUOTING');
    }
  }

  async getRequest(context: TenantContext, requestId: string): Promise<QuotationRequestDto> {
    this.assertReadAuthority(context);
    const request = await this.options.repository.findRequestForTenant(
      context.tenantId,
      requestId,
    );
    if (!request) throw requestNotFound();
    return toQuotationRequestDto(request, false);
  }

  async getResult(context: TenantContext, requestId: string): Promise<QuotationResultDto> {
    this.assertReadAuthority(context);
    const request = await this.options.repository.findRequestForTenant(
      context.tenantId,
      requestId,
    );
    if (!request) throw requestNotFound();
    const result = await this.options.repository.findResultForTenant(
      context.tenantId,
      requestId,
    );
    if (!result) throw requestNotFound();
    return {
      id: result.id,
      requestId: result.requestId,
      status: result.status,
      simulated: true,
      adapterId: result.adapterId,
      adapterVersion: result.adapterVersion,
      options: result.options,
      amounts: result.amounts,
      warnings: result.warnings,
      createdAt: result.createdAt.toISOString(),
    };
  }

  async cancelCase(context: TenantContext, caseId: string): Promise<QuotationCaseDto> {
    this.assertManageAuthority(context);
    const outcome = await this.options.repository.cancelCase({
      tenantId: context.tenantId,
      caseId,
      actorUserId: context.userId,
    });
    if (outcome.kind === 'not_found') throw caseNotFound();
    if (outcome.kind === 'terminal') {
      throw new AppError('Quotation case is terminal', 409, 'QUOTATION_CASE_TERMINAL');
    }
    if (outcome.kind === 'conflict') {
      throw new AppError('Quotation case changed concurrently', 409, 'QUOTATION_CASE_CONFLICT');
    }
    return toQuotationCaseDto(outcome.case);
  }

  async cancelRequest(context: TenantContext, requestId: string): Promise<QuotationRequestDto> {
    this.assertManageAuthority(context);
    const outcome = await this.options.repository.cancelRequest({
      tenantId: context.tenantId,
      requestId,
      actorUserId: context.userId,
    });
    if (outcome.kind === 'not_found') throw requestNotFound();
    if (outcome.kind === 'terminal') {
      throw new AppError('Quotation request is terminal', 409, 'QUOTATION_REQUEST_TERMINAL');
    }
    const request = await this.options.repository.findRequestForTenant(
      context.tenantId,
      requestId,
    );
    if (!request) throw requestNotFound();
    return toQuotationRequestDto(request, false);
  }

  // ── Durable simulated processing ─────────────────────────────────────────

  /**
   * Claims one request, calls the adapter OUTSIDE the claim transaction, then
   * settles under the attempt token. A stale worker cannot write.
   */
  async processNext(workerId: string): Promise<{
    processed: boolean;
    requestId?: string;
    status?: string;
  }> {
    const claim = await this.options.repository.claimNext({
      workerId,
      leaseSeconds: QUOTATION_LIMITS.requestLeaseSeconds,
    });
    if (!claim) return { processed: false };

    try {
      const response = await this.withTimeout(
        this.options.adapter.quote({
          tenantId: claim.tenantId,
          quotationCaseId: claim.caseId,
          requestId: claim.requestId,
          idempotencyKey: claim.idempotencyKey,
          schemaId: claim.schemaId,
          schemaVersion: claim.schemaVersion,
          inputSnapshot: claim.inputSnapshot,
          requestHash: claim.requestHash,
          correlationId: claim.correlationId,
        }),
      );
      await this.settleResponse(claim.requestId, claim.attemptToken, response);
      return { processed: true, requestId: claim.requestId, status: response.status };
    } catch (error) {
      if (error instanceof QuotationAdapterTimeoutError) {
        await this.settleUncertain(
          claim.requestId,
          claim.attemptToken,
          'adapter_timeout',
          { timeout: true, adapterId: error.adapterId },
        );
        return { processed: true, requestId: claim.requestId, status: 'uncertain' };
      }
      if (error instanceof QuotationAdapterRecoverableError) {
        if (claim.attempts < claim.maxAttempts) {
          await this.options.repository.releaseForRetry({
            requestId: claim.requestId,
            attemptToken: claim.attemptToken,
            errorCode: error.code,
          });
          return { processed: true, requestId: claim.requestId, status: 'pending' };
        }
        await this.settleFailure(
          claim.requestId,
          claim.attemptToken,
          'adapter_retry_exhausted',
        );
        return { processed: true, requestId: claim.requestId, status: 'failed' };
      }
      await this.settleFailure(claim.requestId, claim.attemptToken, 'adapter_error');
      return { processed: true, requestId: claim.requestId, status: 'failed' };
    }
  }

  private async settleResponse(
    requestId: string,
    attemptToken: string,
    response: QuotationAdapterResponse,
  ): Promise<void> {
    const result = {
      status: response.status,
      simulated: true,
      options: response.options,
      amounts: response.amounts,
      warnings: response.warnings,
      evidence: response.evidence,
      adapterId: response.adapterId,
      adapterVersion: response.adapterVersion,
    };
    await this.options.repository.settle({
      requestId,
      attemptToken,
      settlement: {
        status: response.status,
        result,
        resultHash: hashJson(result),
        outcome: {
          options: response.options,
          amounts: response.amounts,
          warnings: response.warnings,
          evidence: response.evidence,
          adapterId: response.adapterId,
          adapterVersion: response.adapterVersion,
        },
      },
    });
  }

  private async settleUncertain(
    requestId: string,
    attemptToken: string,
    reason: string,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    const result = {
      status: 'uncertain',
      simulated: true,
      reason,
      evidence,
      mayHaveProducedOffer: true,
    };
    await this.options.repository.settle({
      requestId,
      attemptToken,
      settlement: {
        status: 'uncertain',
        result,
        resultHash: hashJson(result),
        outcome: {
          options: [],
          amounts: {},
          warnings: ['SIMULATED_RESULT', 'UNCERTAIN_NO_AUTOMATIC_RESEND'],
          evidence,
          adapterId: this.options.adapter.id,
          adapterVersion: this.options.adapter.version,
        },
      },
    });
  }

  private async settleFailure(
    requestId: string,
    attemptToken: string,
    errorCode: string,
  ): Promise<void> {
    await this.options.repository.settle({
      requestId,
      attemptToken,
      settlement: { status: 'failed', errorCode, stopReason: errorCode },
    });
  }

  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    const timeoutMs = this.options.adapterTimeoutMs ?? 5_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new QuotationAdapterTimeoutError(this.options.adapter.id));
      }, timeoutMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error('quotation adapter failed'));
        },
      );
    });
  }
}
