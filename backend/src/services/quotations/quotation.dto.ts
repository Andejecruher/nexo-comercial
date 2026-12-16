import type { QuotationCaseView, QuotationRequestView } from './quotation.repository';

/**
 * Allowlist DTOs. They deliberately omit input snapshots, idempotency keys,
 * attempt tokens, leases, storage keys, document text and internal evidence
 * payloads.
 */

export interface QuotationFieldDto {
  name: string;
  type: string;
  state: string;
  source: string;
  value: unknown;
  reviewRequired: boolean;
  reviewReason?: string;
  decidedAt?: string;
  decisionReason?: string;
  version: number;
}

export interface QuotationDocumentReferenceDto {
  attachmentId: string;
  processingResultId?: string;
  extractionResultId?: string;
}

export interface QuotationCaseDto {
  id: string;
  status: string;
  statusReason?: string;
  quotationType: string;
  schemaId: string;
  schemaVersion: number;
  correlationId: string;
  version: number;
  missingInformation: unknown;
  readiness: unknown;
  createdAt: string;
  updatedAt: string;
  documents: QuotationDocumentReferenceDto[];
  fields: QuotationFieldDto[];
  requests: Array<{
    id: string;
    status: string;
    adapterId: string;
    adapterVersion: string;
    attempts: number;
    createdAt: string;
    finishedAt?: string;
    errorCode?: string;
  }>;
}

export interface QuotationRequestDto {
  id: string;
  caseId: string;
  status: string;
  schemaId: string;
  schemaVersion: number;
  adapterId: string;
  adapterVersion: string;
  attempts: number;
  deadlineAt: string;
  createdAt: string;
  updatedAt: string;
  requestHash: string;
  replay: boolean;
}

export interface QuotationResultDto {
  id: string;
  requestId: string;
  status: string;
  simulated: true;
  adapterId: string;
  adapterVersion: string;
  options: unknown;
  amounts: unknown;
  warnings: unknown;
  createdAt: string;
}

export function toQuotationCaseDto(view: QuotationCaseView): QuotationCaseDto {
  return {
    id: view.id,
    status: view.status,
    ...(view.statusReason ? { statusReason: view.statusReason } : {}),
    quotationType: view.quotationType,
    schemaId: view.schemaId,
    schemaVersion: view.schemaVersion,
    correlationId: view.correlationId,
    version: view.version,
    missingInformation: view.missingInformation,
    readiness: view.readiness,
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
    documents: view.documents.map((document) => ({
      attachmentId: document.attachmentId,
      ...(document.processingResultId
        ? { processingResultId: document.processingResultId }
        : {}),
      ...(document.extractionResultId
        ? { extractionResultId: document.extractionResultId }
        : {}),
    })),
    fields: view.fields.map((field) => ({
      name: field.fieldName,
      type: field.fieldType,
      state: field.state,
      source: field.sourceKind,
      value: field.value,
      reviewRequired: field.reviewRequired,
      ...(field.reviewReason ? { reviewReason: field.reviewReason } : {}),
      ...(field.decidedAt ? { decidedAt: field.decidedAt.toISOString() } : {}),
      ...(field.decisionReason ? { decisionReason: field.decisionReason } : {}),
      version: field.version,
    })),
    requests: view.requests.map((request) => ({
      id: request.id,
      status: request.status,
      adapterId: request.adapterId,
      adapterVersion: request.adapterVersion,
      attempts: request.attempts,
      createdAt: request.createdAt.toISOString(),
      ...(request.finishedAt ? { finishedAt: request.finishedAt.toISOString() } : {}),
      ...(request.errorCode ? { errorCode: request.errorCode } : {}),
    })),
  };
}

export function toQuotationRequestDto(
  view: QuotationRequestView,
  replay: boolean,
): QuotationRequestDto {
  return {
    id: view.id,
    caseId: view.caseId,
    status: view.status,
    schemaId: view.schemaId,
    schemaVersion: view.schemaVersion,
    adapterId: view.adapterId,
    adapterVersion: view.adapterVersion,
    attempts: view.attempts,
    deadlineAt: view.deadlineAt.toISOString(),
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
    requestHash: view.requestHash,
    replay,
  };
}
