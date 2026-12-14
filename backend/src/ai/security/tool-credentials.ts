/**
 * Closed credential catalogue for external AI tools (Phase 2.8B).
 *
 * `AiTool.externalAuthEnvKey` used to be an arbitrary environment variable name
 * stored in the database, so an AI-config administrator could make the server
 * send any process secret to an external endpoint. It is now a logical
 * reference resolved only through this server-side catalogue.
 *
 * The catalogue is empty by default: an external tool that needs a credential
 * cannot resolve one until the platform operator explicitly registers a logical
 * reference here (and the environment variable exists at deployment time).
 */
export const EXTERNAL_TOOL_CREDENTIAL_CATALOG: Readonly<Record<string, string>> = Object.freeze(
  {},
);

export type ExternalToolCredentialCatalog = Readonly<Record<string, string>>;

export function isCataloguedExternalCredential(
  reference: unknown,
  catalog: ExternalToolCredentialCatalog = EXTERNAL_TOOL_CREDENTIAL_CATALOG,
): reference is string {
  return (
    typeof reference === 'string' &&
    reference.length > 0 &&
    Object.prototype.hasOwnProperty.call(catalog, reference)
  );
}

/**
 * Resolves a logical reference. Returns undefined when the reference is not in
 * the catalogue or the environment variable is absent: callers must fail
 * closed, never fall back to `process.env[reference]`.
 */
export function resolveExternalToolCredential(
  reference: string,
  catalog: ExternalToolCredentialCatalog = EXTERNAL_TOOL_CREDENTIAL_CATALOG,
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (!isCataloguedExternalCredential(reference, catalog)) return undefined;
  const envKey = catalog[reference];
  const value = environment[envKey];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Headers stored on an external tool are configuration, not a secret store.
 * Only non-secret transport headers may be forwarded; anything else fails
 * closed instead of being sent.
 */
export const EXTERNAL_TOOL_ALLOWED_HEADER_NAMES: readonly string[] = [
  'accept',
  'content-type',
  'user-agent',
];

export function assertExternalToolHeaders(headers: Record<string, string> | undefined): void {
  if (!headers) return;
  for (const name of Object.keys(headers)) {
    const normalized = name.trim().toLowerCase();
    if (!EXTERNAL_TOOL_ALLOWED_HEADER_NAMES.includes(normalized)) {
      throw new Error(`External tool header '${name}' is not allowed; use the credential catalogue`);
    }
    const value = headers[name];
    if (/[\r\n]/.test(value)) {
      throw new Error(`External tool header '${name}' contains an invalid value`);
    }
  }
}
