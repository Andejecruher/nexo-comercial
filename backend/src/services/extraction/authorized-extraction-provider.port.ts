import type { CredentialOwner } from '../credentials/credential-ownership';
import type { CredentialPrincipal } from '../credentials/credential-authorization';
import type { ExtractionProviderInput, ExtractionProviderOutcome } from './extraction-provider.port';

/**
 * Phase 2.8F.5.4.1 - authority-carrying extraction port.
 *
 * The historical `StructuredExtractionProvider` port deliberately receives no
 * tenant, principal, credential or network. A provider-backed adapter needs
 * those to reach the external-effect boundary, so this is a SEPARATE port with
 * an explicit, server-built context. It is not a widening of the old port: the
 * fake/unavailable providers keep the narrow one.
 *
 * The context is built from the claimed job row, never from a document, a
 * model response or a request body.
 */
export interface AuthorizedExtractionContext {
  readonly tenantId: string;
  readonly principal: CredentialPrincipal;
  readonly credentialOwner: CredentialOwner;
  readonly jobId: string;
  readonly attemptOrdinal: number;
  readonly attemptToken: string;
  readonly correlationId: string;
  readonly deadlineAt: Date;
  readonly schemaDigest: string;
  readonly requestHash: string;
  readonly adapterVersion: string;
  readonly signal?: AbortSignal;
}

export interface AuthorizedExtractionReceipt {
  readonly tenantId: string;
  readonly bindingId: string;
  readonly jobId: string;
  readonly attemptOrdinal: number;
  readonly attemptToken: string;
  readonly adapterVersion: string;
  readonly providerId: string;
  readonly model: string;
  readonly requestHash: string;
  readonly requestDigest: string;
  readonly schemaDigest: string;
  readonly providerResponseId?: string;
  readonly providerRequestId?: string;
  readonly reportedModel?: string;
  readonly providerStatus?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  /** Breakdown only: already included in inputTokens. */
  readonly cachedInputTokens?: number;
  /** Breakdown only: already included in outputTokens. */
  readonly reasoningTokens?: number;
  readonly usageSource?: 'provider_reported' | 'local_verified' | 'missing';
  readonly outcome: 'dispatched' | 'confirmed' | 'semantic_rejected' | 'uncertain' | 'failed';
}

/**
 * Durable receipt sink. `recordDispatched` runs after the effect binding is
 * in_flight and before transport; `recordOutcome` records what the provider
 * reported. A receipt never contains a secret, header map or full response.
 */
export interface StructuredExtractionAttemptPort {
  recordDispatched(receipt: AuthorizedExtractionReceipt): Promise<void>;
  recordOutcome(receipt: AuthorizedExtractionReceipt): Promise<void>;
}

export interface AuthorizedExtractionOutcome {
  readonly outcome: ExtractionProviderOutcome;
  /** Present only when a durable binding was opened for this attempt. */
  readonly receipt?: Omit<AuthorizedExtractionReceipt, 'bindingId'>;
}

export interface AuthorizedStructuredExtractionProvider {
  readonly id: string;
  readonly version: string;
  extractAuthorized(
    input: ExtractionProviderInput,
    context: AuthorizedExtractionContext,
  ): Promise<AuthorizedExtractionOutcome>;
}
