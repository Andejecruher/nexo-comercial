/**
 * Phase 2.8F.1 - operation-scoped credential lease.
 *
 * The lease is a bounded handle, not the provider secret lifetime. It exposes
 * metadata and a single `use` callback; it has no public value getter, so domain
 * code cannot serialize or return the secret by accident.
 *
 * Honest limitation: JavaScript strings cannot be reliably zeroized. `dispose`
 * drops the reference and overwrites the holder best-effort; residual copies in
 * the engine's memory (or in the callback) cannot be proven erased.
 */

import type { CredentialOwner } from './credential-ownership';
import { CredentialResolutionError } from './credential-errors';

export interface CredentialLeaseMetadata {
  readonly referenceId: string;
  readonly version: number;
  readonly providerId: string;
  readonly purpose: string;
  readonly operation: string;
  readonly owner: CredentialOwner;
  readonly correlationId: string;
  readonly expiresAt: Date;
}

export class CredentialLease {
  private value: string;
  private disposed = false;

  constructor(
    value: string,
    readonly metadata: CredentialLeaseMetadata,
  ) {
    this.value = value;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isExpired(): boolean {
    return Date.now() >= this.metadata.expiresAt.getTime();
  }

  /**
   * Runs one authorized use. The callback receives the secret; it must not
   * persist, log, return or forward it to a model, workflow or HTTP response.
   */
  async use<T>(fn: (secret: string) => Promise<T>): Promise<T> {
    if (this.disposed) {
      throw new CredentialResolutionError('lease_disposed', 'Credential lease already disposed');
    }
    if (this.isExpired) {
      this.dispose();
      throw new CredentialResolutionError('lease_expired', 'Credential lease expired');
    }
    return fn(this.value);
  }

  /** Best-effort release. Physical memory erasure is not claimed. */
  dispose(): void {
    this.disposed = true;
    this.value = '';
  }
}
