/* eslint-disable @typescript-eslint/require-await -- the port is Promise-based
   by contract; the in-process implementations have nothing to await. */
/**
 * Phase 2.8F.1 - authorization port for credential resolution and
 * administration.
 *
 * Recognizing an operation or holding a database role never grants it. The
 * default port denies everything; a real implementation must rebuild the
 * actor's current membership/permission and the target owner's status.
 */

import type { CredentialOwner } from './credential-ownership';

export type CredentialPrincipalKind = 'user' | 'service' | 'ai' | 'system';

export interface CredentialPrincipal {
  readonly kind: CredentialPrincipalKind;
  /** Stable identity of the actor/workload. Never a secret or a token. */
  readonly id: string;
  /** Present only for a human actor; never inferred from a header alone. */
  readonly userId?: string;
}

export type CredentialAdministrationAction =
  | 'register'
  | 'verify'
  | 'activate'
  | 'rotate'
  | 'suspend'
  | 'resume'
  | 'revoke'
  | 'retire';

export interface CredentialAuthorizationRequest {
  readonly principal: CredentialPrincipal;
  readonly owner: CredentialOwner;
  readonly permission: string;
  readonly operation?: string;
  readonly action?: CredentialAdministrationAction;
  readonly correlationId: string;
}

export interface CredentialAuthorizationDecision {
  readonly authorized: boolean;
  readonly reason?: string;
}

export interface CredentialAuthorizationPort {
  authorize(request: CredentialAuthorizationRequest): Promise<CredentialAuthorizationDecision>;
}

/** Fail-closed default: no principal is implicitly authorized. */
export const DENY_ALL_CREDENTIAL_AUTHORIZATION: CredentialAuthorizationPort = Object.freeze({
  async authorize(): Promise<CredentialAuthorizationDecision> {
    return { authorized: false, reason: 'no_authorization_port_configured' };
  },
});

/**
 * Explicit test/local authorization. It grants only an exact
 * (principal id, permission, owner key) tuple; it never wildcard-matches.
 */
export class FixedCredentialAuthorization implements CredentialAuthorizationPort {
  private readonly grants = new Set<string>();

  grant(input: {
    principalId: string;
    permission: string;
    ownerKey: string;
    action?: CredentialAdministrationAction;
  }): void {
    this.grants.add(this.key(input.principalId, input.permission, input.ownerKey, input.action));
  }

  async authorize(request: CredentialAuthorizationRequest): Promise<CredentialAuthorizationDecision> {
    const owner = ownerKeyOf(request.owner);
    const exact = this.key(request.principal.id, request.permission, owner, request.action);
    const withoutAction = this.key(request.principal.id, request.permission, owner, undefined);
    return this.grants.has(exact) || this.grants.has(withoutAction)
      ? { authorized: true }
      : { authorized: false, reason: 'not_granted' };
  }

  private key(
    principalId: string,
    permission: string,
    owner: string,
    action: CredentialAdministrationAction | undefined,
  ): string {
    return `${principalId}|${permission}|${owner}|${action ?? '*'}`;
  }
}

function ownerKeyOf(owner: CredentialOwner): string {
  switch (owner.scope) {
    case 'platform':
      return 'platform';
    case 'tenant':
      return `tenant:${owner.tenantId}`;
    case 'line':
      return `line:${owner.tenantId}:${owner.lineId}`;
  }
}
