/**
 * Phase 2.8F.4 - closed policies for external effect reconciliation and human
 * approval.
 *
 * A reconciliation decision is never inferred by a model and never taken from
 * free text. The evidence sources that can support each outcome are declared
 * per catalogued operation; an operator attestation is recorded as evidence but
 * is not, in this phase, sufficient to confirm execution or non-execution of
 * any production operation.
 *
 * An approval policy pins the versions and the validity window that one
 * approval is bound to. It never enables a capability, a gate or a provider.
 */
import { createHash } from 'node:crypto';
import type { ExternalEffectKind } from './external-effect.contracts';
import { canonicalizeJson } from './external-transport.policy';

export const RECONCILIATION_EVIDENCE_SOURCES = [
  'provider_status_response',
  'provider_receipt',
  'local_checkpoint',
  'operator_attestation',
  'unavailable',
] as const;

export type ReconciliationEvidenceSource = (typeof RECONCILIATION_EVIDENCE_SOURCES)[number];

export const RECONCILIATION_OUTCOMES = [
  'confirmed_executed',
  'confirmed_not_executed',
  'insufficient_evidence',
  'contradictory_evidence',
] as const;

export type ReconciliationOutcome = (typeof RECONCILIATION_OUTCOMES)[number];

export const DECISIVE_RECONCILIATION_OUTCOMES: readonly ReconciliationOutcome[] = [
  'confirmed_executed',
  'confirmed_not_executed',
];

export interface ReconciliationEvidencePolicy {
  readonly providerPolicyVersion: number;
  readonly evidencePolicyVersion: number;
  /** Sources accepted as evidence at all for this operation. */
  readonly admissibleSources: readonly ReconciliationEvidenceSource[];
  /** Sources sufficient to confirm that the effect executed. */
  readonly executionConfirmationSources: readonly ReconciliationEvidenceSource[];
  /** Sources sufficient to confirm that the effect did not execute. */
  readonly nonExecutionConfirmationSources: readonly ReconciliationEvidenceSource[];
  /** Whether two contradictory sources may be recorded as such. */
  readonly allowsContradictoryResolution: boolean;
}

export interface ExternalOperationApprovalPolicy {
  readonly providerPolicyVersion: number;
  readonly approvalPolicyVersion: number;
  /** The requester cannot be the approver when true. */
  readonly separationRequired: boolean;
  readonly validityMinutes: number;
}

const conservativeReconciliation = (): ReconciliationEvidencePolicy => ({
  providerPolicyVersion: 1,
  evidencePolicyVersion: 1,
  admissibleSources: [
    'provider_status_response',
    'provider_receipt',
    'local_checkpoint',
    'operator_attestation',
    'unavailable',
  ],
  executionConfirmationSources: ['provider_receipt', 'provider_status_response'],
  nonExecutionConfirmationSources: ['provider_status_response', 'local_checkpoint'],
  allowsContradictoryResolution: true,
});

/**
 * Closed per-operation reconciliation policy. Every production operation is
 * catalogued here with the same conservative evidence rules; an operation with
 * no policy is not reconcilable.
 */
export const EXTERNAL_RECONCILIATION_POLICIES: Readonly<
  Record<string, ReconciliationEvidencePolicy>
> = Object.freeze({
  'multicotizador:quotation.request': Object.freeze(conservativeReconciliation()),
  'smtp:email.send': Object.freeze(conservativeReconciliation()),
  'gcp_pubsub:pubsub.publish': Object.freeze(conservativeReconciliation()),
  'gcp_cloud_tasks:cloud_tasks.enqueue': Object.freeze(conservativeReconciliation()),
  'browser_session:browser.session': Object.freeze(conservativeReconciliation()),
  'google_document_ai:ocr.document.process': Object.freeze(conservativeReconciliation()),
  'google_cloud_storage:storage.object.read': Object.freeze(conservativeReconciliation()),
  'google_drive:drive.file.export': Object.freeze(conservativeReconciliation()),
  'openai:llm.generate': Object.freeze(conservativeReconciliation()),
  'openai:openai.responses.structured_extract': Object.freeze(conservativeReconciliation()),
  'anthropic:llm.anthropic.generate': Object.freeze(conservativeReconciliation()),
  'nvidia:llm.nvidia.generate': Object.freeze(conservativeReconciliation()),
});

const conservativeApproval = (): ExternalOperationApprovalPolicy => ({
  providerPolicyVersion: 1,
  approvalPolicyVersion: 1,
  separationRequired: true,
  validityMinutes: 15,
});

export const EXTERNAL_OPERATION_APPROVAL_POLICIES: Readonly<
  Record<string, ExternalOperationApprovalPolicy>
> = Object.freeze({
  'multicotizador:quotation.request': Object.freeze(conservativeApproval()),
  'smtp:email.send': Object.freeze(conservativeApproval()),
  'gcp_pubsub:pubsub.publish': Object.freeze(conservativeApproval()),
  'gcp_cloud_tasks:cloud_tasks.enqueue': Object.freeze(conservativeApproval()),
  'browser_session:browser.session': Object.freeze(conservativeApproval()),
  'google_document_ai:ocr.document.process': Object.freeze(conservativeApproval()),
  'google_cloud_storage:storage.object.read': Object.freeze(conservativeApproval()),
  'google_drive:drive.file.export': Object.freeze(conservativeApproval()),
  'openai:llm.generate': Object.freeze(conservativeApproval()),
  'openai:openai.responses.structured_extract': Object.freeze(conservativeApproval()),
  'anthropic:llm.anthropic.generate': Object.freeze(conservativeApproval()),
  'nvidia:llm.nvidia.generate': Object.freeze(conservativeApproval()),
});

export function reconciliationPolicyFor(
  providerId: string,
  operation: string,
): ReconciliationEvidencePolicy | undefined {
  return EXTERNAL_RECONCILIATION_POLICIES[`${providerId}:${operation}`];
}

export function approvalPolicyFor(
  providerId: string,
  operation: string,
): ExternalOperationApprovalPolicy | undefined {
  return EXTERNAL_OPERATION_APPROVAL_POLICIES[`${providerId}:${operation}`];
}

export type EvidenceEvaluation =
  | { readonly sufficient: true }
  | { readonly sufficient: false; readonly reason: string };

/**
 * Deterministic sufficiency evaluation. It is intentionally independent from
 * any model: only the recorded provenance and the closed policy decide.
 */
export function evaluateReconciliationEvidence(input: {
  readonly policy: ReconciliationEvidencePolicy;
  readonly outcome: ReconciliationOutcome;
  readonly sources: readonly ReconciliationEvidenceSource[];
}): EvidenceEvaluation {
  const sources = input.sources;
  if (sources.length === 0) return { sufficient: false, reason: 'no_evidence' };
  if (sources.some((source) => !input.policy.admissibleSources.includes(source))) {
    return { sufficient: false, reason: 'inadmissible_source' };
  }
  switch (input.outcome) {
    case 'insufficient_evidence':
      return { sufficient: true };
    case 'contradictory_evidence': {
      if (!input.policy.allowsContradictoryResolution) {
        return { sufficient: false, reason: 'contradictory_not_allowed' };
      }
      const distinct = new Set(sources);
      return distinct.size >= 2
        ? { sufficient: true }
        : { sufficient: false, reason: 'contradiction_requires_two_sources' };
    }
    case 'confirmed_executed':
      return sources.some((source) => input.policy.executionConfirmationSources.includes(source))
        ? { sufficient: true }
        : { sufficient: false, reason: 'execution_not_supported' };
    case 'confirmed_not_executed':
      return sources.some((source) =>
        input.policy.nonExecutionConfirmationSources.includes(source),
      )
        ? { sufficient: true }
        : { sufficient: false, reason: 'non_execution_not_supported' };
    default:
      return { sufficient: false, reason: 'unknown_outcome' };
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface ExternalOperationBindingInput {
  readonly tenantId: string;
  readonly effectKind: ExternalEffectKind;
  readonly effectId: string;
  readonly providerId: string;
  readonly operation: string;
  readonly providerPolicyVersion: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface ExternalOperationIdentity {
  readonly inputDigest: string;
  readonly requestHash: string;
}

/**
 * The single canonical computation shared by the approval surface and the
 * execution gateway. A changed payload, effect, operation, provider, tenant or
 * provider policy version produces a different hash and therefore invalidates
 * the approval.
 */
export function computeExternalOperationIdentity(
  input: ExternalOperationBindingInput,
): ExternalOperationIdentity {
  const inputDigest = sha256Hex(canonicalizeJson(input.payload));
  const requestHash = sha256Hex(
    canonicalizeJson({
      effectKind: input.effectKind,
      effectId: input.effectId,
      inputDigest,
      operation: input.operation,
      providerId: input.providerId,
      providerPolicyVersion: input.providerPolicyVersion,
      tenantId: input.tenantId,
    }),
  );
  return { inputDigest, requestHash };
}

/**
 * Dedicated permission slugs for the Phase 2.8F.4 surfaces. They are separate
 * from `tenant.tools.external.execute`: reconciliation and approval never reuse
 * execution authority, and no role or Owner receives them automatically.
 */
export const EXTERNAL_EFFECT_RECONCILIATION_PERMISSIONS = Object.freeze({
  read: 'tenant.tools.external.read',
  request: 'tenant.tools.external.request',
  approve: 'tenant.tools.external.approve',
  reconcile: 'tenant.tools.external.reconcile',
});

export const EXTERNAL_EFFECT_APPROVAL_PERMISSIONS = Object.freeze({
  read: 'tenant.tools.external.read',
  request: 'tenant.tools.external.request',
  approve: 'tenant.tools.external.approve',
});
