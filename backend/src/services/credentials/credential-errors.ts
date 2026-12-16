/** Phase 2.8F.1 - bounded, non-secret credential errors. */

export type CredentialDenialReason =
  | 'invalid_request'
  | 'operation_unknown'
  | 'owner_scope_not_allowed'
  | 'owner_resource_mismatch'
  | 'unauthorized'
  | 'gate_disabled'
  | 'no_active_credential'
  | 'version_not_active'
  | 'credential_kind_not_allowed'
  | 'legacy_backend_not_resolvable'
  | 'owner_inactive'
  | 'backend_unavailable'
  | 'secret_unavailable'
  | 'lease_expired'
  | 'lease_disposed';

export class CredentialResolutionError extends Error {
  constructor(
    readonly reason: CredentialDenialReason,
    message: string,
  ) {
    super(message);
    this.name = 'CredentialResolutionError';
  }
}

export class CredentialLifecycleError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'invalid_state'
      | 'conflict'
      | 'unauthorized'
      | 'invalid_reference'
      | 'backend_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'CredentialLifecycleError';
  }
}
