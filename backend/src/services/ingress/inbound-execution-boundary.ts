import type { InboxEvent } from '@prisma/client';
import {
  createHistoricalJobContext,
  createProviderJobContext,
  type DurableJobContext,
} from '../jobs/durable-job-context';
import type { PrismaService } from '../prisma.service';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';

/**
 * Phase 2.7B.1 / SI-02 — single execution boundary for inbound events.
 *
 * Cloud Tasks, internal polling, batching and lease recovery must all reach the
 * same decision from the SAME persisted state. The transport is never an input.
 * The owner is resolved from the persisted event + CommunicationLine, never
 * from the webhook payload.
 */

export const INBOUND_PARK_PREFIX = 'INBOUND_PARK_';

export const INBOUND_PARK_REASONS = {
  lineNotFound: 'LINE_NOT_FOUND',
  lineInactive: 'LINE_INACTIVE',
  lineOwnerMismatch: 'LINE_OWNER_MISMATCH',
  eventOwnerMissing: 'EVENT_OWNER_MISSING',
  tenantNotActive: 'TENANT_NOT_ACTIVE',
  capabilityUnavailable: 'CAPABILITY_UNAVAILABLE',
  inboundCapabilityDisabled: 'INBOUND_CAPABILITY_DISABLED',
  batchScopeMismatch: 'BATCH_SCOPE_MISMATCH',
  aiRuntimeBlocked: 'AI_RUNTIME_BLOCKED',
} as const;

export type InboundParkReason =
  (typeof INBOUND_PARK_REASONS)[keyof typeof INBOUND_PARK_REASONS];

export type InboundExecutionDecision =
  | {
      allowed: true;
      context: DurableJobContext;
      tenantId: string | null;
      lineId: string | null;
      lineExternalIdentifier?: string;
    }
  | {
      allowed: false;
      reason: InboundParkReason;
      tenantId: string | null;
      lineId: string | null;
    };

export type InboxOwnershipRow = Pick<
  InboxEvent,
  'id' | 'tenantId' | 'communicationLineId' | 'wamid' | 'correlationId' | 'idempotencyKey' | 'createdAt'
>;

function parked(
  reason: InboundParkReason,
  tenantId: string | null,
  lineId: string | null,
): InboundExecutionDecision {
  return { allowed: false, reason, tenantId, lineId };
}

export async function resolveInboundExecution(
  prisma: PrismaService,
  capabilities: TenantCapabilityService | undefined,
  event: InboxOwnershipRow,
): Promise<InboundExecutionDecision> {
  const tenantId = event.tenantId;
  const lineId = event.communicationLineId;

  // A tenant-owned event must persist its line. Without it there is no
  // verifiable owner, so it cannot be treated as historical.
  if (tenantId && !lineId) return parked(INBOUND_PARK_REASONS.eventOwnerMissing, tenantId, null);

  let line: {
    id: string;
    tenantId: string | null;
    isActive: boolean;
    channel: string;
    externalIdentifier: string;
  } | null = null;

  if (lineId) {
    line = await prisma.communicationLine.findUnique({
      where: { id: lineId },
      select: {
        id: true,
        tenantId: true,
        isActive: true,
        channel: true,
        externalIdentifier: true,
      },
    });
    if (!line) return parked(INBOUND_PARK_REASONS.lineNotFound, tenantId, lineId);
    if (!line.isActive) return parked(INBOUND_PARK_REASONS.lineInactive, tenantId, lineId);
    // The persisted line owner is authoritative. A private line never becomes
    // historical, and an event never changes owner because of its payload.
    if (line.tenantId !== tenantId) {
      return parked(INBOUND_PARK_REASONS.lineOwnerMismatch, tenantId, lineId);
    }
  }

  if (tenantId) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (tenant?.status !== 'active') {
      return parked(INBOUND_PARK_REASONS.tenantNotActive, tenantId, lineId);
    }
    if (!capabilities) {
      // Default-deny: a tenant event cannot run without a capability resolver.
      return parked(INBOUND_PARK_REASONS.capabilityUnavailable, tenantId, lineId);
    }
    const enabled = await capabilities.isEnabledForTenant(
      tenantId,
      TENANT_CAPABILITY.messagingInbound,
    );
    if (!enabled) {
      return parked(INBOUND_PARK_REASONS.inboundCapabilityDisabled, tenantId, lineId);
    }

    return {
      allowed: true,
      tenantId,
      lineId,
      lineExternalIdentifier: line?.externalIdentifier,
      context: createProviderJobContext({
        kind: 'provider',
        jobId: event.id,
        jobType: 'inbox_event',
        correlationId: event.correlationId ?? event.idempotencyKey ?? event.id,
        authorizedAt: event.createdAt.toISOString(),
        ownerTenantId: tenantId,
        communicationLineId: lineId,
        providerIdentity: line?.externalIdentifier ?? event.wamid,
        eventType: 'inbound_message',
      }),
    };
  }

  // Historical event: only an event with no tenant owner may use this scope.
  return {
    allowed: true,
    tenantId: null,
    lineId,
    lineExternalIdentifier: line?.externalIdentifier,
    context: createHistoricalJobContext({
      kind: 'historical',
      jobId: event.id,
      jobType: 'inbox_event',
      correlationId: event.correlationId ?? event.idempotencyKey ?? event.id,
      authorizedAt: event.createdAt.toISOString(),
      ownerTenantId: null,
      scope: 'platform_historical',
    }),
  };
}

export function parkReasonCode(reason: InboundParkReason): string {
  return `${INBOUND_PARK_PREFIX}${reason}`;
}
