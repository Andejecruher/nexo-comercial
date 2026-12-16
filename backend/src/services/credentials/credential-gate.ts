import type { CredentialGateKey } from './credential-catalog';

/** Gates are default-off. No process enables one implicitly. */
export interface CredentialGateRegistry {
  isEnabled(key: CredentialGateKey): boolean;
}

export const DEFAULT_CREDENTIAL_GATE_REGISTRY: CredentialGateRegistry = Object.freeze({
  isEnabled: () => false,
});

export class StaticCredentialGateRegistry implements CredentialGateRegistry {
  private readonly enabled: ReadonlySet<CredentialGateKey>;

  constructor(enabled: Iterable<CredentialGateKey> = []) {
    this.enabled = new Set(enabled);
  }

  isEnabled(key: CredentialGateKey): boolean {
    return this.enabled.has(key);
  }

  enable(key: CredentialGateKey): void {
    (this.enabled as Set<CredentialGateKey>).add(key);
  }
}
