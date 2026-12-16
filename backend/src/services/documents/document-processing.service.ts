import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { TenantContext } from '../tenants/tenant-context.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { AppError } from '../../utils/app-error';
import {
  DOCUMENT_LIMITS,
  DOCUMENT_PIPELINE_VERSION,
  DOCUMENT_PROCESSING_PROFILE,
  DocumentProcessingError,
} from './document-processing.contract';
import { validateDocumentContent } from './document-content.validator';
import {
  toDocumentProcessingJobDto,
  type DocumentProcessingJobDto,
  type DocumentProcessingResultMetadataDto,
} from './document-processing.dto';
import {
  DocumentProcessingRepository,
  type DocumentJobView,
} from './document-processing.repository';
import { AttachmentDocumentSourceReader } from './document-source.reader';

export interface DocumentProcessingServiceOptions {
  reader: AttachmentDocumentSourceReader;
  repository: DocumentProcessingRepository;
  /** Outer kill switch, default off. */
  gate: () => boolean;
  /** Declares a worker is actually running somewhere. */
  consumerAvailable: () => boolean;
  now?: () => Date;
  deadlineSeconds?: number;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const authorityDenied = (): AppError =>
  new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
const capabilityDisabled = (): AppError =>
  new AppError('Tenant capability is not enabled', 403, 'TENANT_CAPABILITY_DISABLED');

function mapProcessingError(error: DocumentProcessingError): AppError {
  if (error.kind === 'revoked') {
    return new AppError('Document processing authority revoked', 403, 'DOCUMENT_AUTHORITY_REVOKED');
  }
  if (error.kind === 'retryable') {
    return new AppError('Document processing temporarily unavailable', 503, error.code);
  }
  if (
    [
      'document_attachment_not_available',
      'document_ownership_invalid',
      'document_message_missing',
      'document_storage_key_invalid',
      'document_storage_namespace_mismatch',
      'document_storage_key_mismatch',
    ].includes(error.code)
  ) {
    // Absence, foreign ownership and unusable state share one opaque answer.
    return new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
  }
  return new AppError('Document rejected', 422, 'DOCUMENT_REJECTED', { reason: error.code });
}

async function withMappedErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof DocumentProcessingError) throw mapProcessingError(error);
    throw error;
  }
}

/**
 * Authorized manual admission and inspection. Every method rebuilds authority
 * from the verified tenant context; a body/header never names a tenant, actor,
 * permission or capability.
 */
export class DocumentProcessingService {
  private readonly now: () => Date;

  constructor(private readonly options: DocumentProcessingServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Reading/cancelling admitted work never depends on the execution gate. */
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
    // A capability is availability, not authorization, but both are required.
    // `messaging_media` alone never authorizes document processing: the AI
    // execution permission, the document gate and a declared consumer are also
    // required, and no new capability/grant is introduced.
    if (!context.capabilities.messagingMedia) {
      throw capabilityDisabled();
    }
    if (!this.options.gate()) {
      throw new AppError('Document processing is disabled', 503, 'DOCUMENT_PROCESSING_DISABLED');
    }
    if (!this.options.consumerAvailable()) {
      throw new AppError(
        'No durable document consumer is configured',
        503,
        'EXECUTION_CONSUMER_UNAVAILABLE',
      );
    }
  }

  async requestProcessing(
    context: TenantContext,
    attachmentId: string,
  ): Promise<{ job: DocumentProcessingJobDto; replay: boolean }> {
    return withMappedErrors(async () => {
      this.assertAdmissionAuthority(context);

      // Ownership is rebuilt from rows before the private bytes are read.
      const source = await this.options.reader.read({
        tenantId: context.tenantId,
        attachmentId,
      });
      // Validate before admitting durable work: a rejected file never becomes a
      // pending job.
      await validateDocumentContent({
        bytes: source.bytes,
        declaredMimeType: source.declaredMimeType,
        expectedSha256: source.sha256,
      });

      const requestHash = sha256(
        JSON.stringify({
          attachmentId,
          profile: DOCUMENT_PROCESSING_PROFILE,
          extractorVersion: DOCUMENT_PIPELINE_VERSION,
        }),
      );
      const idempotencyKey = sha256(
        [
          context.tenantId,
          attachmentId,
          source.sha256,
          DOCUMENT_PROCESSING_PROFILE,
          DOCUMENT_PIPELINE_VERSION,
          requestHash,
        ].join(':'),
      );

      const existing = await this.options.repository.findByIdentity(
        context.tenantId,
        idempotencyKey,
      );
      if (existing) return { job: toDocumentProcessingJobDto(existing), replay: true };

      const conflict = await this.options.repository.findActiveConflict(
        context.tenantId,
        attachmentId,
        DOCUMENT_PROCESSING_PROFILE,
      );
      if (conflict && conflict.idempotencyKey !== idempotencyKey) {
        throw new AppError(
          'An incompatible processing is already active for this document',
          409,
          'DOCUMENT_PROCESSING_REPLAY_INCOMPATIBLE',
        );
      }

      const active = await this.options.repository.countActive(context.tenantId);
      if (active >= DOCUMENT_LIMITS.maxActivePerTenant) {
        throw new AppError(
          'Document processing queue is full for this workspace',
          429,
          'DOCUMENT_PROCESSING_BACKPRESSURE',
        );
      }

      const deadlineAt = new Date(
        this.now().getTime() +
          (this.options.deadlineSeconds ?? DOCUMENT_LIMITS.deadlineSeconds) * 1000,
      );
      try {
        const job = await this.options.repository.create({
          tenantId: context.tenantId,
          attachmentId,
          actorUserId: context.userId,
          correlationId: randomUUID(),
          sourceContentSha256: source.sha256,
          processingProfile: DOCUMENT_PROCESSING_PROFILE,
          extractorVersion: DOCUMENT_PIPELINE_VERSION,
          requestHash,
          idempotencyKey,
          deadlineAt,
        });
        return { job: toDocumentProcessingJobDto(job), replay: false };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const raced = await this.options.repository.findByIdentity(
            context.tenantId,
            idempotencyKey,
          );
          if (raced) return { job: toDocumentProcessingJobDto(raced), replay: true };
          throw new AppError(
            'An incompatible processing is already active for this document',
            409,
            'DOCUMENT_PROCESSING_REPLAY_INCOMPATIBLE',
          );
        }
        throw error;
      }
    });
  }

  async getProcessing(context: TenantContext, jobId: string): Promise<DocumentProcessingJobDto> {
    this.assertReadAuthority(context);
    return toDocumentProcessingJobDto(await this.requireJob(context, jobId));
  }

  async getResultMetadata(
    context: TenantContext,
    jobId: string,
  ): Promise<DocumentProcessingResultMetadataDto> {
    this.assertReadAuthority(context);
    const job = await this.requireJob(context, jobId);
    if (!job.result) {
      throw new AppError('Document result not found', 404, 'DOCUMENT_RESULT_NOT_FOUND');
    }
    return toDocumentProcessingJobDto(job).result!;
  }

  async cancelProcessing(context: TenantContext, jobId: string): Promise<DocumentProcessingJobDto> {
    this.assertReadAuthority(context);
    const outcome = await this.options.repository.cancel({ tenantId: context.tenantId, jobId });
    if (outcome.kind === 'not_found') {
      throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
    }
    if (outcome.kind === 'terminal') {
      throw new AppError(
        'Document processing is already terminal',
        409,
        'DOCUMENT_PROCESSING_TERMINAL',
      );
    }
    return toDocumentProcessingJobDto(outcome.job);
  }

  private async requireJob(context: TenantContext, jobId: string): Promise<DocumentJobView> {
    const job = await this.options.repository.findForTenant(context.tenantId, jobId);
    if (!job) throw new AppError('Document not found', 404, 'DOCUMENT_NOT_FOUND');
    return job;
  }
}
