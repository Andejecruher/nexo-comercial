/* eslint-disable @typescript-eslint/require-await -- deterministic in-memory
   store: the port is Promise-based but there is no external I/O to await. */
/**
 * Phase 2.8F.1 - deterministic fake SecretStore.
 *
 * This backend is for tests and local verification only. It is NOT a productive
 * secret manager, it stores values in process memory, and it must never be
 * selected by a production configuration.
 */

import {
  SecretAccessDeniedError,
  SecretDescriptor,
  SecretDescriptorRequest,
  SecretNotFoundError,
  SecretReference,
  SecretStore,
  SecretStoreUnavailableError,
  SecretTimeoutError,
  SecretVersionDisabledError,
  SecretVersionNotFoundError,
  ResolvedSecret,
  assertLogicalSecretReference,
} from './secret-store.port';

export type FakeSecretFailure = 'permission_denied' | 'timeout';

export interface FakeSecretVersion {
  readonly value: string;
  readonly enabled: boolean;
  readonly failure?: FakeSecretFailure;
}

export class FakeSecretStore implements SecretStore {
  readonly backend = 'fake' as const;
  private availableFlag = true;
  private readonly secrets = new Map<string, Map<number, FakeSecretVersion>>();

  constructor(initial?: Record<string, Record<number, FakeSecretVersion>>) {
    if (initial) {
      for (const [reference, versions] of Object.entries(initial)) {
        for (const [version, entry] of Object.entries(versions)) {
          this.set(reference, Number(version), entry);
        }
      }
    }
  }

  get available(): boolean {
    return this.availableFlag;
  }

  setAvailable(available: boolean): void {
    this.availableFlag = available;
  }

  set(externalReference: string, version: number, entry: FakeSecretVersion): void {
    assertLogicalSecretReference(externalReference);
    const versions = this.secrets.get(externalReference) ?? new Map<number, FakeSecretVersion>();
    versions.set(version, entry);
    this.secrets.set(externalReference, versions);
  }

  rotate(externalReference: string, version: number, value: string): void {
    this.set(externalReference, version, { value, enabled: true });
  }

  revoke(externalReference: string, version: number): void {
    const versions = this.secrets.get(externalReference);
    const entry = versions?.get(version);
    if (versions && entry) {
      versions.set(version, { ...entry, enabled: false });
    }
  }

  remove(externalReference: string, version: number): void {
    this.secrets.get(externalReference)?.delete(version);
  }

  async describe(request: SecretDescriptorRequest): Promise<SecretDescriptor> {
    this.assertAvailable();
    assertLogicalSecretReference(request.externalReference);
    const versions = this.secrets.get(request.externalReference);
    if (!versions || versions.size === 0) {
      throw new SecretNotFoundError(this.backend, request.externalReference);
    }
    const version = request.version ?? Math.max(...versions.keys());
    const entry = versions.get(version);
    if (!entry) {
      throw new SecretVersionNotFoundError(this.backend, request.externalReference, version);
    }
    return {
      backend: this.backend,
      externalReference: request.externalReference,
      version,
      status: entry.enabled ? 'enabled' : 'disabled',
      available: true,
    };
  }

  async access(reference: SecretReference): Promise<ResolvedSecret> {
    this.assertAvailable();
    assertLogicalSecretReference(reference.externalReference);
    const versions = this.secrets.get(reference.externalReference);
    if (!versions || versions.size === 0) {
      throw new SecretNotFoundError(this.backend, reference.externalReference);
    }
    const entry = versions.get(reference.version);
    if (!entry) {
      throw new SecretVersionNotFoundError(
        this.backend,
        reference.externalReference,
        reference.version,
      );
    }
    if (entry.failure === 'permission_denied') {
      throw new SecretAccessDeniedError(this.backend, reference.externalReference);
    }
    if (entry.failure === 'timeout') {
      throw new SecretTimeoutError(this.backend, reference.externalReference);
    }
    if (!entry.enabled) {
      throw new SecretVersionDisabledError(
        this.backend,
        reference.externalReference,
        reference.version,
      );
    }
    return {
      backend: this.backend,
      externalReference: reference.externalReference,
      version: reference.version,
      value: entry.value,
    };
  }

  private assertAvailable(): void {
    if (!this.availableFlag) {
      throw new SecretStoreUnavailableError(this.backend, 'fake backend disabled');
    }
  }
}
