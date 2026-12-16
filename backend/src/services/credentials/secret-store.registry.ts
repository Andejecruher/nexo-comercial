/**
 * Phase 2.8F.1/2.8F.5.3 - SecretStore registry.
 *
 * The productive default contains only the GCP adapter, which is unavailable
 * until a gate, a server-side project configuration and an identity exist.
 * Selecting the fake backend is an explicit test/local decision, never a
 * fallback.
 */

import {
  GcpSecretManagerClient,
  GcpSecretManagerClientFactory,
} from './gcp-secret-manager.client';
import {
  GcpSecretManagerAuditEvent,
  GcpSecretManagerSecretStore,
  GcpSecretManagerStoreConfig,
  gcpSecretManagerConfigFromEnv,
} from './gcp-secret-manager.secret-store';
import { SecretBackendId, SecretStore } from './secret-store.port';

export interface SecretStoreRegistry {
  get(backend: SecretBackendId): SecretStore | undefined;
}

export interface ProductiveSecretStoreOptions {
  readonly client?: GcpSecretManagerClient;
  readonly clientFactory?: GcpSecretManagerClientFactory;
  readonly config?: GcpSecretManagerStoreConfig;
  readonly gate?: () => boolean;
  readonly audit?: (event: GcpSecretManagerAuditEvent) => void;
}

export function createSecretStoreRegistry(stores: readonly SecretStore[]): SecretStoreRegistry {
  const byBackend = new Map<SecretBackendId, SecretStore>();
  for (const store of stores) {
    if (byBackend.has(store.backend)) {
      throw new Error(`Duplicate SecretStore for backend ${store.backend}`);
    }
    byBackend.set(store.backend, store);
  }
  return {
    get(backend) {
      return byBackend.get(backend);
    },
  };
}

/**
 * Production default: fail closed, no fake backend and no environment
 * fallback. With no options the gate is off and the adapter is unavailable.
 *
 * The optional client exists so a deployment (or a test) can inject the SDK
 * boundary. It is never selected by a tenant, model or HTTP payload.
 */
export function productiveSecretStoreRegistry(
  options: ProductiveSecretStoreOptions = {},
): SecretStoreRegistry {
  const store = new GcpSecretManagerSecretStore({
    client: options.client,
    clientFactory: options.clientFactory,
    config: options.config,
    gate: options.gate ?? (() => false),
    audit: options.audit,
  });
  return createSecretStoreRegistry([store]);
}

/** Server configuration from the environment; contains no secret value. */
export { gcpSecretManagerConfigFromEnv };
