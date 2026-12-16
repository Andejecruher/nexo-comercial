/**
 * Phase 2.8F.5.3 - narrow injectable boundary over the official SDK.
 *
 * The adapter never imports the SDK at module load. It receives a client, or a
 * factory that dynamically imports `@google-cloud/secret-manager` on first
 * use. Tests inject a deterministic client and therefore never contact GCP.
 *
 * The wrapper exposes only the two read calls the adapter needs. No create,
 * addVersion, enable/disable/destroy, list, IAM or delete method crosses this
 * boundary.
 */

export interface GcpAccessSecretVersionRequest {
  readonly name: string;
}

export interface GcpCallOptions {
  /** Per-call deadline in milliseconds. */
  readonly timeout?: number;
  /** null disables gax automatic retries: one attempt, bounded by timeout. */
  readonly retry?: null;
}

export interface GcpSecretPayload {
  readonly data?: Uint8Array | string | null;
  readonly dataCrc32c?: number | string | { toString(): string } | null;
}

export interface GcpAccessSecretVersionResponse {
  readonly name?: string | null;
  readonly payload?: GcpSecretPayload | null;
}

export type GcpSecretVersionState = number | string;
// Known SDK values: 'STATE_UNSPECIFIED' | 'ENABLED' | 'DISABLED' | 'DESTROYED'
// or the numeric enum 0..3. Unknown values are rejected by the adapter.

export interface GcpGetSecretVersionResponse {
  readonly name?: string | null;
  readonly state?: GcpSecretVersionState | null;
}

/**
 * Structural subset of `SecretManagerServiceClient`. A real SDK client is
 * assignable through the wrapper below; a test double implements it directly.
 */
export interface GcpSecretManagerClient {
  accessSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpAccessSecretVersionResponse]>;
  getSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpGetSecretVersionResponse]>;
  close?(): void | Promise<void>;
}

export type GcpSecretManagerClientFactory = () => Promise<GcpSecretManagerClient>;

interface SdkClientShape {
  accessSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpAccessSecretVersionResponse]>;
  getSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpGetSecretVersionResponse]>;
  close(): Promise<void>;
}

/**
 * Official SDK loader. The specifier is deliberately not a literal so the
 * project still typechecks and runs when the dependency is not installed: the
 * adapter then reports unavailable instead of crashing at import time.
 *
 * Application Default Credentials are used by the SDK; no key file, JSON
 * credential or user credential is ever passed here.
 */
export async function loadGcpSecretManagerClient(): Promise<GcpSecretManagerClient> {
  const moduleId = '@google-cloud/secret-manager';
  const loaded = (await import(moduleId)) as unknown as {
    SecretManagerServiceClient: new () => SdkClientShape;
  };
  const sdk = new loaded.SecretManagerServiceClient();
  return {
    accessSecretVersion: (request, options) => sdk.accessSecretVersion(request, options),
    getSecretVersion: (request, options) => sdk.getSecretVersion(request, options),
    close: () => sdk.close(),
  };
}
