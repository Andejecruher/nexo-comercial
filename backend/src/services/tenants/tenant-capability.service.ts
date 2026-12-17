import { type Prisma, TenantCapabilityKey as PrismaTenantCapabilityKey, TenantStatus } from '@prisma/client';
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
  /** No source exists until a row is persisted. */
  source: 'plan' | 'administrative' | null;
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
/**
 * Phase 4 commercial gate injection. When wired (routes/index.ts), effective
 * availability additionally requires a usable subscription whose plan includes
 * the capability — for commercially incorporated tenants only. When absent
 * (unit constructions), behavior is exactly the pre-Phase-4 chain.
 */
export interface CommercialCapabilityGateLike {
  isBlocked(
    tenantId: string,
    capability: TenantCapabilityKey,
    tx?: Pick<Prisma.TransactionClient, 'tenant' | 'subscription'>,
  ): Promise<boolean>;
  blockedCapabilities(tenantId: string): Promise<ReadonlySet<TenantCapabilityKey>>;
}

export class TenantCapabilityService {
  private readonly globalGates: TenantCapabilityGlobalGates;
  private readonly commercial?: CommercialCapabilityGateLike;

  constructor(
    private readonly prisma: PrismaService,
    globalGates: TenantCapabilityGlobalGates = {},
    commercial?: CommercialCapabilityGateLike,
  ) {
    this.globalGates = { ...DEFAULT_GLOBAL_GATES, ...globalGates };
    this.commercial = commercial;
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
    if (row?.enabled !== true) return false;
    if (this.commercial && (await this.commercial.isBlocked(tenantId, capability))) return false;
    return true;
  }

  /** Effective availability snapshot: global gate AND explicit tenant row. */
  async resolveSnapshot(tenantId: string): Promise<TenantCapabilitySnapshot> {
    const rows = await this.prisma.tenantCapability.findMany({
      where: { tenantId, enabled: true },
      select: { capability: true },
    });
    const enabled = new Set<string>(rows.map((row) => row.capability));
    const blocked = this.commercial
      ? await this.commercial.blockedCapabilities(tenantId)
      : new Set<TenantCapabilityKey>();
    const snapshot = disabledCapabilitySnapshot();
    for (const capability of TENANT_CAPABILITY_KEYS) {
      if (blocked.has(capability)) continue;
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
        source: true,
        enabled: true,
        enabledAt: true,
        enabledBy: true,
        reason: true,
      },
    });
    const byKey = new Map(rows.map((row) => [row.capability as string, row]));
    const blocked = this.commercial
      ? await this.commercial.blockedCapabilities(tenantId)
      : new Set<TenantCapabilityKey>();
    return TENANT_CAPABILITY_KEYS.map((capability) => {
      const row = byKey.get(capability);
      const globallyAvailable = this.isGloballyAvailable(capability);
      const enabled = row?.enabled === true;
      return {
        capability,
        source: row?.source ?? null,
        enabled,
        globallyAvailable,
        effectivelyEnabled: enabled && globallyAvailable && !blocked.has(capability),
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

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${input.tenantId}::uuid FOR UPDATE`;
      const tenant = await tx.tenant.findUnique({
        where: { id: input.tenantId },
        select: { status: true },
      });
      if (!tenant) throw new AppError('Tenant not found', 404, 'TENANT_NOT_FOUND');
      if (input.enabled && tenant.status !== TenantStatus.active) {
        throw new AppError(
          'Capabilities can only be enabled for an active tenant',
          409,
          'TENANT_NOT_ACTIVE',
        );
      }
      if (input.enabled && this.commercial && (await this.commercial.isBlocked(input.tenantId, capability, tx))) {
        throw new AppError(
          'Capability is not included in the tenant subscription plan',
          409,
          'SUBSCRIPTION_ENTITLEMENT_REQUIRED',
        );
      }
      const existing = await tx.tenantCapability.findUnique({
        where: {
          tenantId_capability: {
            tenantId: input.tenantId,
            capability: capability as PrismaTenantCapabilityKey,
          },
        },
        select: { enabled: true, source: true },
      });
      const previousEnabled = existing?.enabled === true;
      const isProvisionedModule = capability === 'inventory' || capability === 'catalog';
      // A module suspension is an explicit decision even before the first grant
      // or after a downgrade has already set the projected value to false.
      if (previousEnabled === input.enabled &&
          (!isProvisionedModule || existing?.source === 'administrative')) {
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
          // An explicit human change always takes ownership of the row: the
          // commercial reconciler must never override it afterwards.
          source: 'administrative',
          enabled: input.enabled,
          enabledAt: input.enabled ? new Date() : null,
          enabledBy: input.actorUserId,
          reason: input.reason ?? null,
        },
        update: {
          source: 'administrative',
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
