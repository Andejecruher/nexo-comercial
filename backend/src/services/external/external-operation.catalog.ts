/**
 * Phase 2.8F.3 - closed external operation catalogue.
 *
 * The model, a tenant configuration or a request body never names a provider,
 * endpoint, header or credential. Call sites pass a closed `operation` name;
 * this catalogue derives provider, purpose, credential operation, budget
 * operation, idempotency declaration, transport profile and destination policy.
 *
 * Every production entry is `blocked` and has no destination or output schema,
 * so even flipping a gate cannot dispatch a call. Enabling an operation needs
 * both a code change here and a migration for the mirrored database catalogue
 * (`provider_operation_catalog`), whose rows are immutable once seeded.
 */
import type {
  CredentialOperation,
  CredentialPurposeKey,
} from '../credentials/credential-catalog';
import { approvalPolicyFor } from './external-approval-reconciliation.policy';
import type {
  ResourceBudgetOperation,
  ResourceBudgetUnit,
} from '../budgets/resource-budget.catalog';

export const EXTERNAL_IDEMPOTENCY_MODES = [
  'internal_only',
  'provider_key',
  'provider_natural',
  'provider_status_query',
  'none',
] as const;
export type ExternalIdempotencyMode = (typeof EXTERNAL_IDEMPOTENCY_MODES)[number];

export const EXTERNAL_TRANSPORT_PROFILES = [
  'https_json',
  'managed_sdk',
  'smtp_client',
  'browser_session',
] as const;
export type ExternalTransportProfile = (typeof EXTERNAL_TRANSPORT_PROFILES)[number];

export const EXTERNAL_OPERATION_AVAILABILITY = ['blocked', 'enabled'] as const;
export type ExternalOperationAvailability =
  (typeof EXTERNAL_OPERATION_AVAILABILITY)[number];

export type ExternalAuthScheme = 'bearer' | 'api_key_header';

export interface ExternalBudgetUnitPlan {
  readonly unit: ResourceBudgetUnit;
  readonly quantity: number;
}

/** Server-resolved destination. Never derived from model or caller input. */
export interface ExternalDestinationPolicy {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly authScheme: ExternalAuthScheme;
  /** Only consulted for `api_key_header`; a fixed header name from config. */
  readonly authHeaderName: string | null;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  readonly timeoutMs: number;
}

/**
 * Closed structural schema for an untrusted provider response. Objects are
 * always closed (unknown keys rejected); there is no `additionalProperties`
 * escape hatch.
 */
export type ExternalOutputSchema =
  | { readonly type: 'string'; readonly maxLength: number }
  | { readonly type: 'number' }
  | { readonly type: 'boolean' }
  | { readonly type: 'array'; readonly items: ExternalOutputSchema; readonly maxItems: number }
  | {
      readonly type: 'object';
      readonly properties: Readonly<Record<string, ExternalOutputSchema>>;
      readonly required?: readonly string[];
    };

export interface ExternalOperationDefinition {
  readonly providerId: string;
  readonly operation: string;
  readonly purpose: CredentialPurposeKey;
  readonly credentialOperation: CredentialOperation;
  readonly budgetOperation: ResourceBudgetOperation;
  readonly budget: readonly ExternalBudgetUnitPlan[];
  readonly idempotencyMode: ExternalIdempotencyMode;
  readonly transportProfile: ExternalTransportProfile;
  readonly availability: ExternalOperationAvailability;
  readonly requiresHumanApproval: boolean;
  /**
   * Bounded request nesting for this operation. Defaults to the global policy
   * (8). A structured JSON schema legitimately needs more; it is declared per
   * operation, never widened globally.
   */
  readonly maxPayloadDepth?: number;
  readonly destination: ExternalDestinationPolicy | null;
  readonly outputSchema: ExternalOutputSchema | null;
}

export interface ExternalOperationCatalog {
  /** Production catalogue vs test catalogue; surfaced for honest reporting. */
  readonly kind: 'production' | 'test';
  findByOperation(operation: string): ExternalOperationDefinition | undefined;
  list(): readonly ExternalOperationDefinition[];
}

const VALID_IDEMPOTENCY = new Set<string>(
  EXTERNAL_IDEMPOTENCY_MODES.filter((mode) => mode !== 'internal_only'),
);
const VALID_TRANSPORT = new Set<string>(EXTERNAL_TRANSPORT_PROFILES);
const VALID_AVAILABILITY = new Set<string>(EXTERNAL_OPERATION_AVAILABILITY);
const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function assertDefinition(
  definition: ExternalOperationDefinition,
  kind: 'production' | 'test',
): void {
  if (!ID_RE.test(definition.providerId)) {
    throw new Error(`Invalid external provider id: ${definition.providerId}`);
  }
  if (!ID_RE.test(definition.operation)) {
    throw new Error(`Invalid external operation: ${definition.operation}`);
  }
  if (!VALID_IDEMPOTENCY.has(definition.idempotencyMode)) {
    throw new Error(
      `External operation ${definition.operation} cannot declare idempotency ${definition.idempotencyMode}`,
    );
  }
  if (!VALID_TRANSPORT.has(definition.transportProfile)) {
    throw new Error(`Unknown transport profile: ${definition.transportProfile}`);
  }
  if (!VALID_AVAILABILITY.has(definition.availability)) {
    throw new Error(`Unknown availability: ${definition.availability}`);
  }
  if (definition.budget.length === 0) {
    throw new Error(`External operation ${definition.operation} must plan a budget hold`);
  }
  if (
    definition.maxPayloadDepth !== undefined &&
    (!Number.isSafeInteger(definition.maxPayloadDepth) ||
      definition.maxPayloadDepth < 1 ||
      definition.maxPayloadDepth > 32)
  ) {
    throw new Error(`Invalid payload depth for ${definition.operation}`);
  }
  for (const plan of definition.budget) {
    if (!Number.isSafeInteger(plan.quantity) || plan.quantity <= 0) {
      throw new Error(`Invalid budget quantity for ${definition.operation}`);
    }
  }
  if (definition.availability === 'enabled') {
    if (definition.transportProfile !== 'https_json') {
      throw new Error(
        `External operation ${definition.operation} enabled without the controlled https_json transport`,
      );
    }
    if (!definition.destination || !definition.outputSchema) {
      throw new Error(
        `External operation ${definition.operation} enabled without destination and output schema`,
      );
    }
    // Phase 2.8F.4 implements operation-specific human approval, so an enabled
    // operation may require it. What stays forbidden is requiring approval
    // without a closed approval policy: an enabled production operation must
    // be covered, otherwise the gateway would be unable to honour it.
    if (
      definition.requiresHumanApproval &&
      kind === 'production' &&
      approvalPolicyFor(definition.providerId, definition.operation) === undefined
    ) {
      throw new Error(
        `External operation ${definition.operation} requires human approval without an approval policy`,
      );
    }
  }
}

/**
 * Builds a validated, immutable catalogue. Used by the production constant and
 * by tests so both obey the same closed rules.
 */
export function createExternalOperationCatalog(
  kind: 'production' | 'test',
  definitions: readonly ExternalOperationDefinition[],
): ExternalOperationCatalog {
  const byOperation = new Map<string, ExternalOperationDefinition>();
  for (const definition of definitions) {
    assertDefinition(definition, kind);
    if (byOperation.has(definition.operation)) {
      throw new Error(`Duplicate external operation: ${definition.operation}`);
    }
    byOperation.set(definition.operation, Object.freeze(definition));
  }
  const frozen = Object.freeze([...byOperation.values()]);
  return Object.freeze({
    kind,
    findByOperation: (operation: string) => byOperation.get(operation),
    list: () => frozen,
  });
}

const blocked = (
  providerId: string,
  operation: string,
  purpose: CredentialPurposeKey,
  credentialOperation: CredentialOperation,
  budgetOperation: ResourceBudgetOperation,
  budget: readonly ExternalBudgetUnitPlan[],
  idempotencyMode: ExternalIdempotencyMode,
  transportProfile: ExternalTransportProfile,
  maxPayloadDepth?: number,
): ExternalOperationDefinition => ({
  providerId,
  operation,
  purpose,
  credentialOperation,
  budgetOperation,
  budget,
  idempotencyMode,
  transportProfile,
  availability: 'blocked',
  requiresHumanApproval: true,
  ...(maxPayloadDepth === undefined ? {} : { maxPayloadDepth }),
  destination: null,
  outputSchema: null,
});

/**
 * Production catalogue. Mirrors the rows seeded by migration 104 and is
 * immutable; every entry stays blocked.
 */
export const PRODUCTION_EXTERNAL_OPERATIONS: readonly ExternalOperationDefinition[] = [
  blocked(
    'multicotizador',
    'quotation.request',
    'quotation',
    'quotation.request',
    'quotation.request',
    [{ unit: 'quotation_requests', quantity: 1 }],
    'provider_key',
    'https_json',
  ),
  blocked(
    'smtp',
    'email.send',
    'external_tool',
    'email.send',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'none',
    'smtp_client',
  ),
  blocked(
    'gcp_pubsub',
    'pubsub.publish',
    'external_tool',
    'pubsub.publish',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'provider_key',
    'managed_sdk',
  ),
  blocked(
    'gcp_cloud_tasks',
    'cloud_tasks.enqueue',
    'external_tool',
    'cloud_tasks.enqueue',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'provider_key',
    'managed_sdk',
  ),
  blocked(
    'browser_session',
    'browser.session',
    'browser',
    'browser.session',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'provider_natural',
    'browser_session',
  ),
  blocked(
    'google_document_ai',
    'ocr.document.process',
    'ocr',
    'ocr.document_ai.process',
    'document.process',
    [{ unit: 'document_pages', quantity: 1 }],
    'provider_status_query',
    'managed_sdk',
  ),
  blocked(
    'google_cloud_storage',
    'storage.object.read',
    'storage',
    'storage.object.read',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'provider_key',
    'https_json',
  ),
  blocked(
    'google_drive',
    'drive.file.export',
    'storage',
    'drive.file.export',
    'ai.tool',
    [{ unit: 'requests', quantity: 1 }],
    'provider_key',
    'https_json',
  ),
  blocked(
    'openai',
    'llm.generate',
    'llm',
    'llm.generate',
    'ai.generate',
    [
      { unit: 'input_tokens', quantity: 1 },
      { unit: 'output_tokens', quantity: 1 },
    ],
    'provider_key',
    'https_json',
  ),
  /**
   * Phase 2.8F.5.4.1 - OpenAI Responses structured extraction. It is a
   * separate operation from llm.generate: its own credential operation,
   * extraction budget and measured-usage settlement. It stays blocked until a
   * separately approved activation; the local contract tests use a test
   * catalogue, never this row.
   */
  blocked(
    'openai',
    'openai.responses.structured_extract',
    'llm',
    'llm.openai.structured_extract',
    'extraction.structured',
    [
      { unit: 'input_tokens', quantity: 1 },
      { unit: 'output_tokens', quantity: 1 },
      { unit: 'requests', quantity: 1 },
    ],
    'none',
    'https_json',
    // A strict JSON Schema is legitimately deeper than a flat authority
    // payload; the bound is declared per operation, not widened globally.
    16,
  ),
  blocked(
    'anthropic',
    'llm.anthropic.generate',
    'llm',
    'llm.anthropic.generate',
    'ai.generate',
    [
      { unit: 'input_tokens', quantity: 1 },
      { unit: 'output_tokens', quantity: 1 },
    ],
    'provider_key',
    'https_json',
  ),
  blocked(
    'nvidia',
    'llm.nvidia.generate',
    'llm',
    'llm.nvidia.generate',
    'ai.generate',
    [
      { unit: 'input_tokens', quantity: 1 },
      { unit: 'output_tokens', quantity: 1 },
    ],
    'provider_key',
    'https_json',
  ),
];

export const PRODUCTION_EXTERNAL_OPERATION_CATALOG: ExternalOperationCatalog =
  createExternalOperationCatalog('production', PRODUCTION_EXTERNAL_OPERATIONS);

/** Closed set of operation names known to production. */
export type ProductionExternalOperation = (typeof PRODUCTION_EXTERNAL_OPERATIONS)[number]['operation'];

export function isProductionExternalOperation(value: unknown): value is ProductionExternalOperation {
  return (
    typeof value === 'string' &&
    PRODUCTION_EXTERNAL_OPERATION_CATALOG.findByOperation(value) !== undefined
  );
}
