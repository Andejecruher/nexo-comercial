import { TenantCapabilityKey as PrismaTenantCapabilityKey, TenantStatus } from '@prisma/client';
import { env } from '../../config/env.config';
import type { PrismaService } from '../prisma.service';
import { enqueueAuthorizationInvalidation } from '../authorization/authorization-invalidation.service';
import { AppError } from '../../utils/app-error';
import {
  TENANT_CAPABILITY_KEYS,
  TENANT_CAPABILITY_SNAPSHOT_FIELDS,
  disabledCapabilitySnapshot,
  isTenantCapabilityKey,
  type TenantCapabilityKey,
  type TenantCapabilitySnapshot,
} from './tenant-capability.catalog';

/**
 * Global operational gates. A disabled global gate always wins over any
 * per-tenant configuration: it is the emergency kill switch.
 *
 * Only outbound messaging has a global flag today. Capabilities without a
 * global switch are explicitly listed as always-available globally; they still
 * require the per-tenant capability, which defaults to disabled.
 */
export type TenantCapabilityGlobalGates = Partial<
  Record<TenantCapabilityKey, () => boolean>
>;

const DEFAULT_GLOBAL_GATES: TenantCapabilityGlobalGates = {
  messaging_outbound: () => env.TENANT_OUTBOUND_MESSAGING_ENABLED,
  ai_execution: () => env.TENANT_PRIVATE_AI_EXECUTION_ENABLED,
  workflows_execution: () => env.TENANT_WORKFLOW_EXECUTION_ENABLED,
  external_tools: () => env.EXTERNAL_EFFECTS_ENABLED,
  provider_reconciliation: () => env.EXTERNAL_EFFECT_RECONCILIATION_ENABLED,
  human_approval: () => env.EXTERNAL_OPERATION_APPROVALS_ENABLED,
};

export interface TenantCapabilityChangeInput {
  tenantId: string;
  capability: string;
  enabled: boolean;
  actorUserId: string;
  reason?: string;
}

export interface TenantCapabilityChangeResult {
  tenantId: string;
  capability: TenantCapabilityKey;
  enabled: boolean;
  previousEnabled: boolean;
  changed: boolean;
}

export interface TenantCapabilityRow {
  capability: TenantCapabilityKey;
  enabled: boolean;
  globallyAvailable: boolean;
  effectivelyEnabled: boolean;
  enabledAt: Date | null;
  enabledBy: string | null;
  reason: string | null;
}

const unknownCapability = (): AppError =>
  new AppError('Unknown tenant capability', 400, 'UNKNOWN_TENANT_CAPABILITY');

const capabilityDisabled = (): AppError =>
  new AppError(
    'Tenant capability is not enabled',
    403,
    'TENANT_CAPABILITY_DISABLED',
  );

/**
 * Central resolver for per-tenant capability availability.
 *
 * It never substitutes TenantContext or RBAC: it only answers whether the
 * module is operationally available. Absence of a row is disabled, a disabled
 * global gate is disabled, and an unknown capability is always disabled.
 */
export class TenantCapabilityService {
  private readonly globalGates: TenantCapabilityGlobalGates;

  constructor(
    private readonly prisma: PrismaService,
    globalGates: TenantCapabilityGlobalGates = {},
  ) {
    this.globalGates = { ...DEFAULT_GLOBAL_GATES, ...globalGates };
  }

  isKnown(capability: unknown): capability is TenantCapabilityKey {
    return isTenantCapabilityKey(capability);
  }

  isGloballyAvailable(capability: TenantCapabilityKey): boolean {
    const gate = this.globalGates[capability];
    return gate ? gate() : true;
  }

  async isEnabledForTenant(
    tenantId: string,
    capability: TenantCapabilityKey,
  ): Promise<boolean> {
    if (!this.isKnown(capability) || !this.isGloballyAvailable(capability)) return false;
    const row = await this.prisma.tenantCapability.findUnique({
      where: {
        tenantId_capability: {
          tenantId,
          capability: capability as PrismaTenantCapabilityKey,
        },
      },
      select: { enabled: true },
    });
    return row?.enabled === true;
  }

  /** Effective availability snapshot: global gate AND explicit tenant row. */
  async resolveSnapshot(tenantId: string): Promise<TenantCapabilitySnapshot> {
    const rows = await this.prisma.tenantCapability.findMany({
      where: { tenantId, enabled: true },
      select: { capability: true },
    });
    const enabled = new Set<string>(rows.map((row) => row.capability));
    const snapshot = disabledCapabilitySnapshot();
    for (const capability of TENANT_CAPABILITY_KEYS) {
      if (enabled.has(capability) && this.isGloballyAvailable(capability)) {
        snapshot[TENANT_CAPABILITY_SNAPSHOT_FIELDS[capability]] = true;
      }
    }
    return snapshot;
  }

  async listForTenant(tenantId: string): Promise<TenantCapabilityRow[]> {
    const rows = await this.prisma.tenantCapability.findMany({
      where: { tenantId },
      select: {
        capability: true,
        enabled: true,
        enabledAt: true,
        enabledBy: true,
        reason: true,
      },
    });
    const byKey = new Map(rows.map((row) => [row.capability as string, row]));
    return TENANT_CAPABILITY_KEYS.map((capability) => {
      const row = byKey.get(capability);
      const globallyAvailable = this.isGloballyAvailable(capability);
      const enabled = row?.enabled === true;
      return {
        capability,
        enabled,
        globallyAvailable,
        effectivelyEnabled: enabled && globallyAvailable,
        enabledAt: row?.enabledAt ?? null,
        enabledBy: row?.enabledBy ?? null,
        reason: row?.reason ?? null,
      };
    });
  }

  /** Throws unless the capability is effectively available for the tenant. */
  async assertEnabled(tenantId: string, capability: TenantCapabilityKey): Promise<void> {
    if (!(await this.isEnabledForTenant(tenantId, capability))) throw capabilityDisabled();
  }

  /**
   * Explicit administrative change. It validates the target tenant and the
   * capability, is idempotent, and writes an append-only audit entry with the
   * previous and new state in the same transaction.
   */
  async setEnabled(input: TenantCapabilityChangeInput): Promise<TenantCapabilityChangeResult> {
    if (!this.isKnown(input.capability)) throw unknownCapability();
    const capability = input.capability;

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: input.tenantId },
      select: { id: true, status: true },
    });
    if (!tenant) throw new AppError('Tenant not found', 404, 'TENANT_NOT_FOUND');
    if (input.enabled && tenant.status !== TenantStatus.active) {
      throw new AppError(
        'Capabilities can only be enabled for an active tenant',
        409,
        'TENANT_NOT_ACTIVE',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.tenantCapability.findUnique({
        where: {
          tenantId_capability: {
            tenantId: input.tenantId,
            capability: capability as PrismaTenantCapabilityKey,
          },
        },
        select: { enabled: true },
      });
      const previousEnabled = existing?.enabled === true;
      if (previousEnabled === input.enabled) {
        return {
          tenantId: input.tenantId,
          capability,
          enabled: previousEnabled,
          previousEnabled,
          changed: false,
        };
      }

      await tx.tenantCapability.upsert({
        where: {
          tenantId_capability: {
            tenantId: input.tenantId,
            capability: capability as PrismaTenantCapabilityKey,
          },
        },
        create: {
          tenantId: input.tenantId,
          capability: capability as PrismaTenantCapabilityKey,
          enabled: input.enabled,
          enabledAt: input.enabled ? new Date() : null,
          enabledBy: input.actorUserId,
          reason: input.reason ?? null,
        },
        update: {
          enabled: input.enabled,
          enabledAt: input.enabled ? new Date() : null,
          enabledBy: input.actorUserId,
          reason: input.reason ?? null,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: input.actorUserId,
          action: input.enabled ? 'tenant.capability.enable' : 'tenant.capability.disable',
          targetType: 'TenantCapability',
          targetId: `${input.tenantId}:${capability}`,
          metadata: {
            tenantId: input.tenantId,
            capability,
            previousEnabled,
            enabled: input.enabled,
            reason: input.reason ?? null,
          },
        },
      });

      // Durable invalidation in the same transaction: sockets, parked Inbox
      // events and any derived authorization re-evaluate after commit.
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'capability',
        subjectId: `${input.tenantId}:${capability}`,
        tenantId: input.tenantId,
        reason: 'capability.changed',
      });

      return {
        tenantId: input.tenantId,
        capability,
        enabled: input.enabled,
        previousEnabled,
        changed: true,
      };
    });
  }
}
