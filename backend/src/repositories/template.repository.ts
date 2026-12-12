import type { ManagedTemplate, Prisma } from '@prisma/client';
import type { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import {
  assertTemplateRepositoryScope,
  isPrivateTemplateScope,
  requireTemplateRead,
  requireTemplateWrite,
  templateScopeTenantId,
  withTemplateScope,
  type TemplateRepositoryScope,
} from './template-scope';

export interface TemplateOwnershipRecord {
  templateId: string;
  wabaId: string;
}

/**
 * Scoped persistence for the provider template registry (Phase 2.6D).
 *
 * Every operation validates the branded scope at runtime and merges the scope
 * tenant LAST. A template id or WABA id supplied by a client is never
 * authorization by itself.
 */
export class TemplateRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: TemplateRepositoryScope,
  ) {
    assertTemplateRepositoryScope(scope);
  }

  private get tenantId(): string | null {
    return templateScopeTenantId(this.scope);
  }

  private where<T extends object>(where: T): T & { tenantId: string | null } {
    return withTemplateScope(this.scope, where);
  }

  /** A foreign template id is indistinguishable from a missing one. */
  async findOwned(templateId: string): Promise<ManagedTemplate | null> {
    requireTemplateRead(this.scope);
    return this.prisma.managedTemplate.findFirst({ where: this.where({ templateId }) });
  }

  /**
   * True when the external identity is registered to a different owner.
   *
   * It returns a boolean, never the other tenant's row: the caller only needs
   * to refuse a provider-returned id that the registry already assigns
   * elsewhere. This closes the read-scope case, where no write upsert would
   * otherwise detect the conflict.
   */
  async isRegisteredToOtherOwner(templateId: string): Promise<boolean> {
    requireTemplateRead(this.scope);
    const row = await this.prisma.managedTemplate.findUnique({
      where: { templateId },
      select: { tenantId: true },
    });
    return row !== null && row.tenantId !== this.tenantId;
  }

  async listByWaba(wabaId: string): Promise<ManagedTemplate[]> {
    requireTemplateRead(this.scope);
    return this.prisma.managedTemplate.findMany({ where: this.where({ wabaId }) });
  }

  async wabaOwner(wabaId: string): Promise<string | null | undefined> {
    requireTemplateRead(this.scope);
    const row = await this.prisma.wabaOwnership.findUnique({
      where: { wabaId },
      select: { tenantId: true },
    });
    return row ? row.tenantId : undefined;
  }

  /**
   * Records that the provider template belongs to this scope's WABA.
   *
   * The WABA advisory lock plus the ownership row serialize concurrent claims.
   * An existing row for another tenant is never reassigned: the upsert would
   * silently return it, so it is checked first.
   */
  async recordOwnership(input: TemplateOwnershipRecord): Promise<ManagedTemplate> {
    requireTemplateWrite(this.scope);
    const tenantId = this.tenantId;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`waba:${input.wabaId}`}, 0))`;
      const owner = await this.resolveWabaOwner(tx, input.wabaId, tenantId);
      if (tenantId !== null && owner !== tenantId) {
        throw AppError.forbidden('La cuenta de WhatsApp no pertenece a esta empresa');
      }
      if (tenantId === null && owner !== null) {
        throw AppError.forbidden('La cuenta de WhatsApp pertenece a una empresa');
      }
      const existing = await tx.managedTemplate.findUnique({
        where: { templateId: input.templateId },
        select: { tenantId: true, wabaId: true },
      });
      if (existing) {
        if (existing.tenantId !== tenantId || existing.wabaId !== input.wabaId) {
          throw AppError.notFound('La plantilla no pertenece a la cuenta seleccionada');
        }
        return tx.managedTemplate.update({
          where: { templateId: input.templateId },
          data: { updatedAt: new Date() },
        });
      }
      return tx.managedTemplate.create({
        data: {
          templateId: input.templateId,
          tenantId,
          wabaId: input.wabaId,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    });
  }

  /**
   * Ownership row for a WABA. Missing rows are derived only from unambiguous
   * persisted lines; ambiguous or mixed lines are never guessed.
   */
  private async resolveWabaOwner(
    tx: Prisma.TransactionClient,
    wabaId: string,
    tenantId: string | null,
  ): Promise<string | null> {
    const row = await tx.wabaOwnership.findUnique({
      where: { wabaId },
      select: { tenantId: true },
    });
    if (row) return row.tenantId;

    const lines = await tx.communicationLine.findMany({
      where: { whatsappBusinessAccountId: wabaId },
      select: { tenantId: true },
    });
    const owners = new Set(lines.map((line) => line.tenantId));
    const uniqueOwner = owners.size === 1 ? [...owners][0] : undefined;
    if (owners.size > 1) {
      throw AppError.forbidden('La cuenta de WhatsApp es ambigua');
    }
    if (tenantId !== null && uniqueOwner !== tenantId) {
      throw AppError.forbidden('La cuenta de WhatsApp no pertenece a esta empresa');
    }
    if (tenantId === null && uniqueOwner !== null) {
      throw AppError.forbidden('La cuenta de WhatsApp pertenece a una empresa');
    }
    await tx.wabaOwnership.create({
      data: { wabaId, tenantId: uniqueOwner ?? null },
    });
    return uniqueOwner ?? null;
  }

  /** True only for an explicit tenant scope. */
  isPrivate(): boolean {
    return isPrivateTemplateScope(this.scope);
  }
}
