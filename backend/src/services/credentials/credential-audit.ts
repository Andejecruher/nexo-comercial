/**
 * Phase 2.8F.1 - credential audit without secret material.
 *
 * Every resolution and lifecycle transition records identity, owner, provider,
 * operation, actor, result, bounded reason, correlation id and timestamp. It
 * never records a value, header, token, password, private key or backend
 * response containing secret material.
 */

import type { CredentialOwnerScopeKey } from './credential-catalog';
import type { CredentialPrincipalKind } from './credential-authorization';

export type CredentialResolutionResult = 'resolved' | 'denied' | 'unavailable';

export interface CredentialResolutionAuditEvent {
  readonly event: 'credential.resolution';
  readonly referenceId: string | null;
  readonly version: number | null;
  readonly ownerScope: CredentialOwnerScopeKey;
  readonly tenantId: string | null;
  readonly lineId: string | null;
  readonly providerId: string;
  readonly purpose: string;
  readonly operation: string;
  readonly principalKind: CredentialPrincipalKind;
  readonly principalId: string;
  readonly correlationId: string;
  readonly result: CredentialResolutionResult;
  /** Bounded machine reason; never a value or a backend message. */
  readonly reason?: string;
  readonly timestamp: string;
}

export type CredentialLifecycleAuditAction =
  | 'registered'
  | 'verified'
  | 'activated'
  | 'rotated'
  | 'suspended'
  | 'resumed'
  | 'revoked'
  | 'retired';

export interface CredentialLifecycleAuditEvent {
  readonly event: 'credential.lifecycle';
  readonly credentialId: string;
  readonly versionId: string | null;
  readonly version: number | null;
  readonly ownerScope: CredentialOwnerScopeKey;
  readonly tenantId: string | null;
  readonly lineId: string | null;
  readonly providerId: string;
  readonly purpose: string;
  readonly action: CredentialLifecycleAuditAction;
  readonly principalKind: CredentialPrincipalKind;
  readonly principalId: string;
  readonly correlationId: string;
  readonly result: 'succeeded' | 'denied' | 'failed';
  readonly reason?: string;
  readonly timestamp: string;
}

export type CredentialAuditEvent = CredentialResolutionAuditEvent | CredentialLifecycleAuditEvent;

export interface CredentialAuditSink {
  record(event: CredentialAuditEvent): void | Promise<void>;
}

/** Test sink: keeps events so a test can assert redaction and outcomes. */
export class RecordingCredentialAuditSink implements CredentialAuditSink {
  readonly events: CredentialAuditEvent[] = [];

  record(event: CredentialAuditEvent): void {
    this.events.push(event);
  }
}

/**
 * Structured sink. It serializes only the typed event; callers cannot inject
 * arbitrary fields such as a secret value.
 */
export class JsonCredentialAuditSink implements CredentialAuditSink {
  constructor(private readonly write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)) {}

  record(event: CredentialAuditEvent): void {
    this.write(JSON.stringify(event));
  }
}
