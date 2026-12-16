/**
 * Phase 2.8F.1 - closed credential catalogues.
 *
 * A credential is valid only for the provider, purpose and operation it was
 * registered for. There is no generic "API key" that can be reused across
 * providers, and an operation never accepts a provider, purpose or owner from
 * the caller: it derives them from this table.
 */

export const CREDENTIAL_PROVIDER_IDS = [
  'meta_whatsapp',
  'openai',
  'anthropic',
  'nvidia',
  'google_document_ai',
  'google_cloud_storage',
  'google_drive',
  'smtp',
  'gcp_pubsub',
  'gcp_cloud_tasks',
  'multicotizador',
  'browser_session',
] as const;
export type CredentialProviderId = (typeof CREDENTIAL_PROVIDER_IDS)[number];

export const CREDENTIAL_PURPOSES = [
  'llm',
  'ocr',
  'storage',
  'messaging',
  'webhook_verification',
  'external_tool',
  'quotation',
  'browser',
] as const;
export type CredentialPurposeKey = (typeof CREDENTIAL_PURPOSES)[number];

export const CREDENTIAL_KINDS = [
  'api_key',
  'access_token',
  'app_secret',
  'refresh_token',
  'webhook_secret',
  'client_secret',
  'service_account',
  'session_cookie',
] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

export const CREDENTIAL_OWNER_SCOPES = ['platform', 'tenant', 'line'] as const;
export type CredentialOwnerScopeKey = (typeof CREDENTIAL_OWNER_SCOPES)[number];

/**
 * Gates are default-off. A production process must not resolve a private
 * credential until the corresponding gate is explicitly enabled by an
 * authorized operator; tests inject an explicit registry.
 */
export const CREDENTIAL_GATE_KEYS = [
  'provider_credentials.private_resolution',
  'provider_credentials.platform_resolution',
  'provider_credentials.rotation',
  'provider_credentials.revocation',
] as const;
export type CredentialGateKey = (typeof CREDENTIAL_GATE_KEYS)[number];

export const CREDENTIAL_PERMISSIONS = {
  read: 'tenant.providers.credentials.read',
  manage: 'tenant.providers.credentials.manage',
  rotate: 'tenant.providers.credentials.rotate',
  revoke: 'tenant.providers.credentials.revoke',
} as const;

export interface CredentialOperationPolicy {
  readonly providerId: CredentialProviderId;
  readonly purpose: CredentialPurposeKey;
  readonly credentialKinds: readonly CredentialKind[];
  /** Exact owner scopes this operation may use. No other scope is ever tried. */
  readonly allowedOwnerScopes: readonly CredentialOwnerScopeKey[];
  /** A resource binding is mandatory (for example the line for a send). */
  readonly requiresResourceBinding: boolean;
  /** Forces cache bypass and a fresh authorization read before use. */
  readonly securitySensitive: boolean;
  readonly gate: CredentialGateKey;
  readonly permission: string;
}

/**
 * Closed operation catalogue. Adding an operation is a deliberate code change,
 * not something a model or tenant configuration can do at runtime.
 */
export const CREDENTIAL_OPERATIONS = {
  'meta.messaging.send': {
    providerId: 'meta_whatsapp',
    purpose: 'messaging',
    credentialKinds: ['access_token'],
    allowedOwnerScopes: ['line'],
    requiresResourceBinding: true,
    securitySensitive: true,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'meta.messaging.media_download': {
    providerId: 'meta_whatsapp',
    purpose: 'messaging',
    credentialKinds: ['access_token'],
    allowedOwnerScopes: ['line'],
    requiresResourceBinding: true,
    securitySensitive: true,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'meta.webhook.verify': {
    providerId: 'meta_whatsapp',
    purpose: 'webhook_verification',
    credentialKinds: ['app_secret'],
    allowedOwnerScopes: ['line'],
    requiresResourceBinding: true,
    securitySensitive: true,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'llm.generate': {
    providerId: 'openai',
    purpose: 'llm',
    credentialKinds: ['api_key'],
    allowedOwnerScopes: ['platform', 'tenant'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  /**
   * Phase 2.8F.5.4.1 - structured extraction through the OpenAI Responses API.
   * Tenant-scoped only: no platform or line credential is ever tried. The
   * operation is separate from llm.generate so its budget, gate and kind
   * requirements cannot be inherited by accident.
   */
  'llm.openai.structured_extract': {
    providerId: 'openai',
    purpose: 'llm',
    credentialKinds: ['api_key'],
    allowedOwnerScopes: ['tenant'],
    requiresResourceBinding: false,
    securitySensitive: true,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'llm.anthropic.generate': {
    providerId: 'anthropic',
    purpose: 'llm',
    credentialKinds: ['api_key'],
    allowedOwnerScopes: ['platform', 'tenant'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'llm.nvidia.generate': {
    providerId: 'nvidia',
    purpose: 'llm',
    credentialKinds: ['api_key'],
    allowedOwnerScopes: ['platform', 'tenant'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'ocr.document_ai.process': {
    providerId: 'google_document_ai',
    purpose: 'ocr',
    credentialKinds: ['service_account'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'storage.object.read': {
    providerId: 'google_cloud_storage',
    purpose: 'storage',
    credentialKinds: ['service_account'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'drive.file.export': {
    providerId: 'google_drive',
    purpose: 'storage',
    credentialKinds: ['refresh_token'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'email.send': {
    providerId: 'smtp',
    purpose: 'external_tool',
    credentialKinds: ['api_key'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'pubsub.publish': {
    providerId: 'gcp_pubsub',
    purpose: 'external_tool',
    credentialKinds: ['service_account'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'cloud_tasks.enqueue': {
    providerId: 'gcp_cloud_tasks',
    purpose: 'external_tool',
    credentialKinds: ['service_account'],
    allowedOwnerScopes: ['platform'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.platform_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'quotation.request': {
    providerId: 'multicotizador',
    purpose: 'quotation',
    credentialKinds: ['api_key', 'client_secret'],
    allowedOwnerScopes: ['tenant'],
    requiresResourceBinding: false,
    securitySensitive: false,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
  'browser.session': {
    providerId: 'browser_session',
    purpose: 'browser',
    credentialKinds: ['session_cookie'],
    allowedOwnerScopes: ['tenant'],
    requiresResourceBinding: false,
    securitySensitive: true,
    gate: 'provider_credentials.private_resolution',
    permission: CREDENTIAL_PERMISSIONS.read,
  },
} as const satisfies Record<string, CredentialOperationPolicy>;

export type CredentialOperation = keyof typeof CREDENTIAL_OPERATIONS;

export function isCredentialOperation(value: string): value is CredentialOperation {
  return Object.prototype.hasOwnProperty.call(CREDENTIAL_OPERATIONS, value);
}

export function operationPolicy(operation: CredentialOperation): CredentialOperationPolicy {
  return CREDENTIAL_OPERATIONS[operation];
}

export function isCredentialProviderId(value: string): value is CredentialProviderId {
  return (CREDENTIAL_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isCredentialPurpose(value: string): value is CredentialPurposeKey {
  return (CREDENTIAL_PURPOSES as readonly string[]).includes(value);
}

export function isCredentialKind(value: string): value is CredentialKind {
  return (CREDENTIAL_KINDS as readonly string[]).includes(value);
}
