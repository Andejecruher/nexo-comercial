import {
  PlanEntitlementKind,
  PlanStatus,
  PlanVersionStatus,
  Prisma,
  TenantCapabilityKey,
} from '@prisma/client';
import { AppError } from '../../utils/app-error';
import { mapPrismaError } from '../../utils/prisma-errors';
import type { PrismaClient } from '@prisma/client';
import { writeBillingAudit } from './billing-audit';
import {
  CreatePlanSchema,
  SavePlanVersionDraftSchema,
  UpdatePlanSchema,
} from './billing.contract';

/**
 * Plan catalogue administration (Phase 4). Draft versions are editable;
 * publishing freezes prices/entitlements forever (a later change is a new
 * draft version cloned from the published one). Archived plans disappear
 * from the public catalogue but keep their contracted subscriptions.
 */

const badRequest = (code: string, message: string) => new AppError(message, 400, code);
const notFound = () => new AppError('Plan not found', 404, 'PLAN_NOT_FOUND');
const conflict = (code: string, message: string) => new AppError(message, 409, code);

export const planInclude = {
  versions: {
    include: { prices: true, entitlements: true },
    orderBy: { version: 'asc' as const },
  },
} satisfies Prisma.PlanInclude;

export type PlanWithVersions = Prisma.PlanGetPayload<{ include: typeof planInclude }>;

export function serializePlan(plan: PlanWithVersions) {
  return {
    id: plan.id,
    slug: plan.slug,
    name: plan.name,
    description: plan.description,
    status: plan.status,
    isPublic: plan.isPublic,
    sortOrder: plan.sortOrder,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
    versions: plan.versions.map((version) => ({
      id: version.id,
      version: version.version,
      status: version.status,
      publishedAt: version.publishedAt?.toISOString() ?? null,
      prices: version.prices.map((price) => ({
        id: price.id,
        billingPeriod: price.billingPeriod,
        currency: price.currency,
        amountMinor: price.amountMinor.toString(),
      })),
      entitlements: version.entitlements.map((entitlement) => ({
        id: entitlement.id,
        kind: entitlement.kind,
        capability: entitlement.capability,
        limitKey: entitlement.limitKey,
        limitValue: entitlement.limitValue?.toString() ?? null,
        moduleKey: entitlement.moduleKey,
      })),
    })),
  };
}

export class BillingPlansService {
  constructor(private readonly prisma: PrismaClient) {}

  async listPlans(): Promise<PlanWithVersions[]> {
    return this.prisma.plan.findMany({
      include: planInclude,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async getPlan(id: string): Promise<PlanWithVersions> {
    const plan = await this.prisma.plan.findUnique({ where: { id }, include: planInclude });
    if (!plan) throw notFound();
    return plan;
  }

  /** Public catalogue: published plan + latest published version only. */
  async listPublicPlans() {
    const plans = await this.prisma.plan.findMany({
      where: { status: PlanStatus.published, isPublic: true },
      include: {
        versions: {
          where: { status: PlanVersionStatus.published },
          include: { prices: true, entitlements: true },
          orderBy: { version: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return plans
      .filter((plan) => plan.versions.length > 0 && plan.versions[0]!.prices.length > 0)
      .map((plan) => {
        const version = plan.versions[0]!;
        return {
          id: plan.id,
          slug: plan.slug,
          name: plan.name,
          description: plan.description,
          sortOrder: plan.sortOrder,
          version: { id: version.id, version: version.version },
          prices: version.prices.map((price) => ({
            id: price.id,
            billingPeriod: price.billingPeriod,
            currency: price.currency,
            amountMinor: price.amountMinor.toString(),
          })),
          entitlements: version.entitlements.map((e) => ({
            kind: e.kind,
            capability: e.capability,
            limitKey: e.limitKey,
            limitValue: e.limitValue?.toString() ?? null,
            moduleKey: e.moduleKey,
          })),
        };
      });
  }

  async createPlan(input: unknown, actorId: string): Promise<PlanWithVersions> {
    const data = CreatePlanSchema.parse(input);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const plan = await tx.plan.create({
          data: { ...data, description: data.description ?? null, createdBy: actorId },
          include: planInclude,
        });
        await tx.planVersion.create({
          data: { planId: plan.id, version: 1, createdBy: actorId },
        });
        await writeBillingAudit(tx, {
          actorId,
          action: 'billing.plan.create',
          targetType: 'Plan',
          targetId: plan.id,
          metadata: { slug: plan.slug, name: plan.name },
        });
        return this.reload(tx, plan.id);
      });
    } catch (error) {
      throw mapPrismaError(error);
    }
  }

  async updatePlan(id: string, input: unknown, actorId: string): Promise<PlanWithVersions> {
    const data = UpdatePlanSchema.parse(input);
    if (Object.keys(data).length === 0) throw badRequest('EMPTY_PATCH', 'Nothing to update');
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.plan.findUnique({ where: { id } });
      if (!existing) throw notFound();
      if (existing.status === PlanStatus.archived) {
        throw conflict('PLAN_ARCHIVED', 'Archived plans cannot be edited');
      }
      const plan = await tx.plan.update({ where: { id }, data });
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.plan.update',
        targetType: 'Plan',
        targetId: id,
        metadata: { fields: Object.keys(data) },
      });
      void plan;
      return this.reload(tx, id);
    });
  }

  async archivePlan(id: string, actorId: string): Promise<PlanWithVersions> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.plan.findUnique({ where: { id } });
      if (!existing) throw notFound();
      await tx.plan.update({ where: { id }, data: { status: PlanStatus.archived, isPublic: false } });
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.plan.archive',
        targetType: 'Plan',
        targetId: id,
        metadata: { previousStatus: existing.status },
      });
      return this.reload(tx, id);
    });
  }

  /** Creates the next draft version, optionally cloned from another version. */
  async createDraftVersion(planId: string, input: unknown, actorId: string): Promise<PlanWithVersions> {
    const { cloneFromVersionId } = SavePlanVersionDraftSchema.pick({ cloneFromVersionId: true }).parse(input);
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.plan.findUnique({ where: { id: planId } });
      if (!plan) throw notFound();
      if (plan.status === PlanStatus.archived) throw conflict('PLAN_ARCHIVED', 'Archived plans cannot gain versions');
      const latest = await tx.planVersion.findFirst({
        where: { planId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const version = await tx.planVersion.create({
        data: { planId, version: (latest?.version ?? 0) + 1, createdBy: actorId },
      });
      if (cloneFromVersionId) {
        const source = await tx.planVersion.findUnique({
          where: { id: cloneFromVersionId },
          include: { prices: true, entitlements: true },
        });
        if (!source || source.planId !== planId) {
          throw badRequest('CLONE_SOURCE_INVALID', 'Clone source must belong to this plan');
        }
        await tx.planPrice.createMany({
          data: source.prices.map((p) => ({
            planVersionId: version.id,
            billingPeriod: p.billingPeriod,
            currency: p.currency,
            amountMinor: p.amountMinor,
          })),
        });
        await tx.planEntitlement.createMany({
          data: source.entitlements.map((e) => ({
            planVersionId: version.id,
            kind: e.kind,
            capability: e.capability,
            limitKey: e.limitKey,
            limitValue: e.limitValue,
            moduleKey: e.moduleKey,
          })),
        });
      }
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.plan_version.create_draft',
        targetType: 'PlanVersion',
        targetId: version.id,
        metadata: { planId, version: version.version, clonedFrom: cloneFromVersionId ?? null },
      });
      return this.reload(tx, planId);
    });
  }

  /** Replaces prices/entitlements of a DRAFT version only. */
  async saveDraftVersion(planId: string, versionId: string, input: unknown, actorId: string): Promise<PlanWithVersions> {
    const data = SavePlanVersionDraftSchema.parse(input);
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.planVersion.findUnique({ where: { id: versionId } });
      if (!version || version.planId !== planId) throw notFound();
      if (version.status !== PlanVersionStatus.draft) {
        throw conflict('PLAN_VERSION_IMMUTABLE', 'Only draft versions can be edited');
      }
      const seenPrices = new Set<string>();
      for (const price of data.prices) {
        const key = `${price.billingPeriod}:${price.currency}`;
        if (seenPrices.has(key)) throw badRequest('DUPLICATE_PRICE', `Duplicate price for ${key}`);
        seenPrices.add(key);
      }
      await tx.planPrice.deleteMany({ where: { planVersionId: versionId } });
      await tx.planEntitlement.deleteMany({ where: { planVersionId: versionId } });
      if (data.prices.length > 0) {
        await tx.planPrice.createMany({
          data: data.prices.map((p) => ({
            planVersionId: versionId,
            billingPeriod: p.billingPeriod,
            currency: p.currency,
            amountMinor: p.amountMinor,
          })),
        });
      }
      if (data.entitlements.length > 0) {
        await tx.planEntitlement.createMany({
          data: data.entitlements.map((e) => {
            if (e.kind === 'capability') {
              return {
                planVersionId: versionId,
                kind: PlanEntitlementKind.capability,
                capability: e.capability as TenantCapabilityKey,
              };
            }
            if (e.kind === 'limit') {
              return {
                planVersionId: versionId,
                kind: PlanEntitlementKind.limit,
                limitKey: e.limitKey,
                limitValue: e.limitValue,
              };
            }
            return {
              planVersionId: versionId,
              kind: PlanEntitlementKind.module,
              moduleKey: e.moduleKey,
            };
          }),
        });
      }
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.plan_version.update_draft',
        targetType: 'PlanVersion',
        targetId: versionId,
        metadata: {
          planId,
          prices: data.prices.length,
          entitlements: data.entitlements.length,
        },
      });
      return this.reload(tx, planId);
    });
  }

  /** Freezes a draft: previous published version is superseded, plan becomes
   * published. Requires at least one price. */
  async publishVersion(planId: string, versionId: string, actorId: string): Promise<PlanWithVersions> {
    return this.prisma.$transaction(async (tx) => {
      const version = await tx.planVersion.findUnique({
        where: { id: versionId },
        include: { prices: true },
      });
      if (!version || version.planId !== planId) throw notFound();
      if (version.status !== PlanVersionStatus.draft) {
        throw conflict('PLAN_VERSION_IMMUTABLE', 'Only draft versions can be published');
      }
      if (version.prices.length === 0) {
        throw badRequest('PLAN_VERSION_WITHOUT_PRICES', 'A version needs at least one price to publish');
      }
      await tx.planVersion.updateMany({
        where: { planId, status: PlanVersionStatus.published },
        data: { status: PlanVersionStatus.superseded },
      });
      await tx.planVersion.update({
        where: { id: versionId },
        data: { status: PlanVersionStatus.published, publishedAt: new Date() },
      });
      await tx.plan.update({ where: { id: planId }, data: { status: PlanStatus.published } });
      await writeBillingAudit(tx, {
        actorId,
        action: 'billing.plan_version.publish',
        targetType: 'PlanVersion',
        targetId: versionId,
        metadata: { planId, version: version.version },
      });
      return this.reload(tx, planId);
    });
  }

  private async reload(tx: Prisma.TransactionClient, planId: string): Promise<PlanWithVersions> {
    const plan = await tx.plan.findUniqueOrThrow({ where: { id: planId }, include: planInclude });
    return plan;
  }
}
