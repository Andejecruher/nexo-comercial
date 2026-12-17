/**
 * Closed server-side catalog of tenant capabilities.
 *
 * A capability is module availability for a tenant. It is NOT a permission:
 * RBAC (`tenant.messaging.read`, `tenant.messaging.send`, ...) still authorizes
 * the specific action. Authorization for an operational action requires the
 * global gate AND the tenant capability AND the tenant status AND an active
 * membership AND the permission AND resource ownership.
 *
 * The catalog is closed: an unknown value can never be enabled, and a new
 * capability must be added here explicitly before it can be persisted.
 */
export const TENANT_CAPABILITY_KEYS = [
  'crm',
  'tickets',
  'campaigns',
  'templates',
  'messaging_read',
  'messaging_inbound',
  'messaging_outbound',
  'messaging_media',
  'messaging_realtime',
  'ai_execution',
  'workflows_execution',
  'external_tools',
  'provider_reconciliation',
  'human_approval',
  'inventory',
  'catalog',
] as const;

export type TenantCapabilityKey = (typeof TENANT_CAPABILITY_KEYS)[number];

export const TENANT_CAPABILITY = {
  crm: 'crm',
  tickets: 'tickets',
  campaigns: 'campaigns',
  templates: 'templates',
  messagingRead: 'messaging_read',
  messagingInbound: 'messaging_inbound',
  messagingOutbound: 'messaging_outbound',
  messagingMedia: 'messaging_media',
  messagingRealtime: 'messaging_realtime',
  aiExecution: 'ai_execution',
  workflowsExecution: 'workflows_execution',
  externalTools: 'external_tools',
  providerReconciliation: 'provider_reconciliation',
  humanApproval: 'human_approval',
  inventory: 'inventory',
  catalog: 'catalog',
} as const satisfies Record<string, TenantCapabilityKey>;

/**
 * Safe, client-facing capability snapshot. Every key is always present and
 * defaults to `false`; it expresses availability, never authorization.
 */
export interface TenantCapabilitySnapshot {
  crm: boolean;
  tickets: boolean;
  campaigns: boolean;
  templates: boolean;
  messagingRead: boolean;
  messagingInbound: boolean;
  messagingOutbound: boolean;
  messagingMedia: boolean;
  messagingRealtime: boolean;
  aiExecution: boolean;
  workflowsExecution: boolean;
  externalTools: boolean;
  providerReconciliation: boolean;
  humanApproval: boolean;
  inventory: boolean;
  catalog: boolean;
}

export const DISABLED_TENANT_CAPABILITIES: Readonly<TenantCapabilitySnapshot> = Object.freeze({
  crm: false,
  tickets: false,
  campaigns: false,
  templates: false,
  messagingRead: false,
  messagingInbound: false,
  messagingOutbound: false,
  messagingMedia: false,
  messagingRealtime: false,
  aiExecution: false,
  workflowsExecution: false,
  externalTools: false,
  providerReconciliation: false,
  humanApproval: false,
  inventory: false,
  catalog: false,
});

/** Capability key → snapshot field. Kept exhaustive by the type system. */
export const TENANT_CAPABILITY_SNAPSHOT_FIELDS: Readonly<
  Record<TenantCapabilityKey, keyof TenantCapabilitySnapshot>
> = {
  crm: 'crm',
  tickets: 'tickets',
  campaigns: 'campaigns',
  templates: 'templates',
  messaging_read: 'messagingRead',
  messaging_inbound: 'messagingInbound',
  messaging_outbound: 'messagingOutbound',
  messaging_media: 'messagingMedia',
  messaging_realtime: 'messagingRealtime',
  ai_execution: 'aiExecution',
  workflows_execution: 'workflowsExecution',
  external_tools: 'externalTools',
  provider_reconciliation: 'providerReconciliation',
  human_approval: 'humanApproval',
  inventory: 'inventory',
  catalog: 'catalog',
};

export function isTenantCapabilityKey(value: unknown): value is TenantCapabilityKey {
  return (
    typeof value === 'string' &&
    (TENANT_CAPABILITY_KEYS as readonly string[]).includes(value)
  );
}

export function disabledCapabilitySnapshot(): TenantCapabilitySnapshot {
  return { ...DISABLED_TENANT_CAPABILITIES };
}
