import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { TenantContext } from '../tenants/tenant-context.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { AppError } from '../../utils/app-error';
import {
  STRUCTURED_EXTRACTION_LIMITS,
  STRUCTURED_EXTRACTION_PIPELINE_VERSION,
  STRUCTURED_EXTRACTION_PROFILE,
} from './structured-extraction.contract';
import {
  canonicalJson,
  sha256Hex,
} from './extraction-schema.contract';
import type { ExtractionSchemaRegistry } from './extraction-schema.registry';
import {
  validateScalarAgainstDefinition,
} from './extraction-output.validator';
import {
  toStructuredJobDto,
  toStructuredResultDto,
  type StructuredExtractionJobDto,
  type StructuredExtractionResultDto,
} from './structured-extraction.dto';
import {
  StructuredExtractionRepository,
  type StructuredResultDetailView,
} from './structured-extraction.repository';
import type { JsonScalar } from './extraction-field.contract';

export interface StructuredExtractionServiceOptions {
  repository: StructuredExtractionRepository;
  registry: ExtractionSchemaRegistry;
  /** Identity of the configured semantic provider; pinned into every job. */
  provider: { id: string; version: string };
  /** Outer kill switch for semantic extraction, default off. */
  gate: () => boolean;
  /** Declares an extraction worker is actually running somewhere. */
  consumerAvailable: () => boolean;
  now?: () => Date;
  deadlineSeconds?: number;
}

const authorityDenied = (): AppError =>
  new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
const capabilityDisabled = (): AppError =>
  new AppError('Tenant capability is not enabled', 403, 'TENANT_CAPABILITY_DISABLED');

/**
 * Authorized manual admission and inspection for structured extraction.
 * Every method rebuilds authority from the verified tenant context; a body
 * never names a tenant, actor, permission or capability.
 */
export class StructuredExtractionService {
  private readonly now: () => Date;

  constructor(private readonly options: StructuredExtractionServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private assertReadAuthority(context: TenantContext): void {
    if (context.kind !== 'tenant' || context.tenantStatus !== 'active') throw authorityDenied();
    if (
      !context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG) ||
      !context.permissions.includes(TENANT_AI_EXECUTION_PERMISSION_SLUG)
    ) {
      throw authorityDenied();
    }
  }

  private assertAdmissionAuthority(context: TenantContext): void {
    this.assertReadAuthority(context);
    // No new permission or capability is introduced: the same document media
    // availability, AI execution permission, tenant gate and declared consumer
    // are required. The extraction gate is separate from the parser gate.
    if (!context.capabilities.messagingMedia) throw capabilityDisabled();
    if (!this.options.gate()) {
      throw new AppError('Structured extraction is disabled', 503, 'EXTRACTION_DISABLED');
    }
    if (!this.options.consumerAvailable()) {
      throw new AppError(
        'No durable extraction consumer is configured',
        503,
        'EXECUTION_CONSUMER_UNAVAILABLE',
      );
    }
  }

  async requestExtraction(
    context: TenantContext,
    sourceResultId: string,
    request: { schemaId: string; schemaVersion: number },
  ): Promise<{ job: StructuredExtractionJobDto; replay: boolean }> {
    this.assertAdmissionAuthority(context);

    const source = await this.options.repository.readSourceResult(
      context.tenantId,
      sourceResultId,
    );
    if (!source) throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
    if (source.jobStatus !== 'succeeded') {
      throw new AppError(
        'Document processing result is not confirmed',
        409,
        'DOCUMENT_RESULT_NOT_CONFIRMED',
      );
    }

    const schema = this.options.registry.getPublished(request.schemaId, request.schemaVersion);
    if (!schema) {
      throw new AppError(
        'Extraction schema version is not available',
        422,
        'EXTRACTION_SCHEMA_NOT_AVAILABLE',
      );
    }

    const configurationHash = sha256Hex(
      canonicalJson({
        profile: STRUCTURED_EXTRACTION_PROFILE,
        pipelineVersion: STRUCTURED_EXTRACTION_PIPELINE_VERSION,
        schemaId: schema.schemaId,
        schemaVersion: schema.version,
        schemaDigest: schema.digest,
        providerId: this.options.provider.id,
        providerVersion: this.options.provider.version,
      }),
    );
    const requestHash = sha256Hex(
      canonicalJson({
        sourceResultId: source.id,
        attachmentId: source.attachmentId,
        sourceContentSha256: source.sourceContentSha256,
        schemaId: schema.schemaId,
        schemaVersion: schema.version,
        schemaDigest: schema.digest,
        extractorId: this.options.provider.id,
        extractorVersion: this.options.provider.version,
        configurationHash,
      }),
    );
    const idempotencyKey = sha256Hex(
      [
        context.tenantId,
        source.id,
        source.sourceContentSha256,
        schema.schemaId,
        String(schema.version),
        schema.digest,
        this.options.provider.id,
        this.options.provider.version,
        configurationHash,
        requestHash,
      ].join(':'),
    );

    const existing = await this.options.repository.findByIdentity(
      context.tenantId,
      idempotencyKey,
    );
    if (existing) return { job: toStructuredJobDto(existing), replay: true };

    const conflict = await this.options.repository.findActiveConflict(
      context.tenantId,
      source.id,
    );
    if (conflict && conflict.idempotencyKey !== idempotencyKey) {
      throw new AppError(
        'An incompatible extraction is already active for this document',
        409,
        'EXTRACTION_REPLAY_INCOMPATIBLE',
      );
    }

    const active = await this.options.repository.countActive(context.tenantId);
    if (active >= STRUCTURED_EXTRACTION_LIMITS.maxActivePerTenant) {
      throw new AppError(
        'Structured extraction queue is full for this workspace',
        429,
        'EXTRACTION_BACKPRESSURE',
      );
    }

    const deadlineAt = new Date(
      this.now().getTime() +
        (this.options.deadlineSeconds ?? STRUCTURED_EXTRACTION_LIMITS.deadlineSeconds) * 1000,
    );
    try {
      const job = await this.options.repository.create({
        tenantId: context.tenantId,
        sourceResultId: source.id,
        attachmentId: source.attachmentId,
        actorUserId: context.userId,
        correlationId: randomUUID(),
        sourceContentSha256: source.sourceContentSha256,
        schemaId: schema.schemaId,
        schemaVersion: schema.version,
        schemaDigest: schema.digest,
        extractorId: this.options.provider.id,
        extractorVersion: this.options.provider.version,
        configurationHash,
        requestHash,
        idempotencyKey,
        deadlineAt,
      });
      return { job: toStructuredJobDto(job), replay: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.options.repository.findByIdentity(
          context.tenantId,
          idempotencyKey,
        );
        if (raced) return { job: toStructuredJobDto(raced), replay: true };
        throw new AppError(
          'An incompatible extraction is already active for this document',
          409,
          'EXTRACTION_REPLAY_INCOMPATIBLE',
        );
      }
      throw error;
    }
  }

  async getExtraction(
    context: TenantContext,
    extractionId: string,
  ): Promise<StructuredExtractionJobDto> {
    this.assertReadAuthority(context);
    const job = await this.options.repository.findForTenant(context.tenantId, extractionId);
    if (!job) throw new AppError('Extraction not found', 404, 'EXTRACTION_NOT_FOUND');
    return toStructuredJobDto(job);
  }

  async getResult(
    context: TenantContext,
    extractionId: string,
  ): Promise<StructuredExtractionResultDto> {
    this.assertReadAuthority(context);
    const job = await this.options.repository.findForTenant(context.tenantId, extractionId);
    if (!job?.result) throw new AppError('Extraction result not found', 404, 'EXTRACTION_RESULT_NOT_FOUND');
    const result = await this.options.repository.findResultForTenant(
      context.tenantId,
      job.result.id,
    );
    if (!result) throw new AppError('Extraction result not found', 404, 'EXTRACTION_RESULT_NOT_FOUND');
    return toStructuredResultDto(result);
  }

  async cancelExtraction(
    context: TenantContext,
    extractionId: string,
  ): Promise<StructuredExtractionJobDto> {
    this.assertReadAuthority(context);
    const outcome = await this.options.repository.cancel({
      tenantId: context.tenantId,
      jobId: extractionId,
    });
    if (outcome.kind === 'not_found') {
      throw new AppError('Extraction not found', 404, 'EXTRACTION_NOT_FOUND');
    }
    if (outcome.kind === 'terminal') {
      throw new AppError('Extraction is already terminal', 409, 'EXTRACTION_TERMINAL');
    }
    return toStructuredJobDto(outcome.job);
  }

  /**
   * Records a human confirmation. It changes one field's decision columns; it
   * never starts a quotation, a workflow or a tool.
   */
  async confirmField(
    context: TenantContext,
    extractionId: string,
    fieldName: string,
    request: { reason: string; value?: JsonScalar },
  ): Promise<{ field: string; state: string }> {
    this.assertReadAuthority(context);
    const job = await this.options.repository.findForTenant(context.tenantId, extractionId);
    if (!job?.result) {
      throw new AppError('Extraction result not found', 404, 'EXTRACTION_RESULT_NOT_FOUND');
    }
    const result: StructuredResultDetailView | null =
      await this.options.repository.findResultForTenant(context.tenantId, job.result.id);
    if (!result) {
      throw new AppError('Extraction result not found', 404, 'EXTRACTION_RESULT_NOT_FOUND');
    }
    const field = result.fields.find((candidate) => candidate.fieldName === fieldName);
    if (!field) throw new AppError('Extraction field not found', 404, 'EXTRACTION_FIELD_NOT_FOUND');

    const schema = this.options.registry.getPublished(result.schemaId, result.schemaVersion);
    if (!schema || schema.digest !== result.schemaDigest) {
      throw new AppError(
        'Extraction schema version is not available',
        409,
        'EXTRACTION_SCHEMA_NOT_AVAILABLE',
      );
    }
    const definition = schema.fields.find((candidate) => candidate.name === fieldName);
    if (!definition) {
      throw new AppError('Extraction field not found', 404, 'EXTRACTION_FIELD_NOT_FOUND');
    }

    let decisionNormalizedValue: JsonScalar | undefined;
    if (field.state === 'confirmed') {
      return { field: fieldName, state: 'confirmed' };
    }
    if (!['candidate', 'validated', 'ambiguous', 'contradictory'].includes(field.state)) {
      throw new AppError('Extraction field is not confirmable', 409, 'EXTRACTION_FIELD_NOT_CONFIRMABLE', {
        state: field.state,
      });
    }
    if (request.value === undefined && field.value === null) {
      // An unresolved field (ambiguous/contradictory) needs an explicit value;
      // a confirmation never invents one.
      throw new AppError('Extraction field value required', 422, 'EXTRACTION_FIELD_VALUE_REQUIRED');
    }
    if (request.value !== undefined) {
      const checked = validateScalarAgainstDefinition(definition, request.value);
      if (!checked.ok) {
        throw new AppError('Extraction field value rejected', 422, 'EXTRACTION_FIELD_VALUE_REJECTED', {
          reason: checked.code,
        });
      }
      decisionNormalizedValue = checked.normalized;
    }

    const outcome = await this.options.repository.confirmField({
      tenantId: context.tenantId,
      resultId: result.id,
      fieldName,
      actorUserId: context.userId,
      reason: request.reason,
      decisionValue: request.value,
      decisionNormalizedValue,
    });
    if (outcome.kind === 'not_found') {
      throw new AppError('Extraction field not found', 404, 'EXTRACTION_FIELD_NOT_FOUND');
    }
    if (outcome.kind === 'already_confirmed') {
      return { field: fieldName, state: 'confirmed' };
    }
    if (outcome.kind === 'not_confirmable') {
      throw new AppError('Extraction field is not confirmable', 409, 'EXTRACTION_FIELD_NOT_CONFIRMABLE', {
        state: outcome.state,
      });
    }
    return { field: fieldName, state: 'confirmed' };
  }
}
