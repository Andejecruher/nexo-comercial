import { randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { requireTenantId } from '../database/tenant-context';

export type LeadIntentType = 'quote' | 'order_intent' | 'callback' | 'partnership';

export interface LeadCreateInput {
  citizenId: string;
  conversationId: string;
  topicId?: string;
  intentType: LeadIntentType;
  summary: string;
  items?: Prisma.InputJsonValue;
  estimatedBudget?: Prisma.Decimal | number | string;
  preferredContactTime?: string;
  assignedDepartmentId?: string;
}

export interface LeadUpdateInput {
  summary?: string;
  items?: Prisma.InputJsonValue;
  estimatedBudget?: Prisma.Decimal | number | string;
  preferredContactTime?: string;
  assignedDepartmentId?: string;
  topicId?: string;
}

export interface LeadRecord {
  id: string;
  folio: string;
  status: string;
  assignedDepartmentId: string | null;
}

const FOLIO_MAX_ATTEMPTS = 5;

/** Folio legible por tenant: `LD-YYYY-XXXXXX`. La unicidad la garantiza el índice. */
export function generateLeadFolio(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const sequence = randomInt(0, 1_000_000).toString().padStart(6, '0');
  return `LD-${year}-${sequence}`;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'P2002';
}

/**
 * Una creación concurrente ya abrió un lead para el mismo
 * `(conversationId, intentType)`: el índice único parcial de la migración 71
 * rechazó el insert. Quien llama debe actualizar ese registro, no reintentar.
 */
export class DuplicateOpenLeadError extends Error {
  constructor(readonly existing: LeadRecord) {
    super('Ya existe un lead abierto para esta conversación e intento');
    this.name = 'DuplicateOpenLeadError';
  }
}

const leadSelect = {
  id: true,
  folio: true,
  status: true,
  assignedDepartmentId: true,
} as const;

/**
 * Repositorio de leads comerciales. El aislamiento es explícito: `create`,
 * `updateOpenLead` y `findOpenByConversationAndIntent` exigen `requireTenantId()`.
 */
export class LeadRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findOpenByConversationAndIntent(
    conversationId: string,
    intentType: LeadIntentType,
  ): Promise<LeadRecord | null> {
    return this.prisma.commercialLead.findFirst({
      where: {
        tenantId: requireTenantId(),
        conversationId,
        intentType,
        status: 'open',
      },
      select: leadSelect,
    });
  }

  async create(data: LeadCreateInput): Promise<LeadRecord> {
    const tenantId = requireTenantId();
    for (let attempt = 0; attempt < FOLIO_MAX_ATTEMPTS; attempt += 1) {
      const folio = generateLeadFolio(new Date(Date.now() + attempt));
      try {
        return await this.prisma.commercialLead.create({
          data: {
            tenantId,
            folio,
            citizenId: data.citizenId,
            conversationId: data.conversationId,
            ...(data.topicId !== undefined ? { topicId: data.topicId } : {}),
            intentType: data.intentType,
            summary: data.summary,
            ...(data.items !== undefined ? { items: data.items } : {}),
            ...(data.estimatedBudget !== undefined
              ? { estimatedBudget: data.estimatedBudget }
              : {}),
            ...(data.preferredContactTime !== undefined
              ? { preferredContactTime: data.preferredContactTime }
              : {}),
            ...(data.assignedDepartmentId !== undefined
              ? { assignedDepartmentId: data.assignedDepartmentId }
              : {}),
          },
          select: leadSelect,
        });
      } catch (error) {
        if (isUniqueConstraintViolation(error)) {
          // Carrera: otro insert abrió el lead entre el find y este create.
          const open = await this.findOpenByConversationAndIntent(
            data.conversationId,
            data.intentType,
          );
          if (open) throw new DuplicateOpenLeadError(open);
          if (attempt < FOLIO_MAX_ATTEMPTS - 1) continue;
        }
        throw error;
      }
    }
    throw new Error('No se pudo generar un folio único de lead');
  }

  async updateOpenLead(id: string, data: LeadUpdateInput): Promise<LeadRecord> {
    return this.prisma.commercialLead.update({
      where: { id, tenantId: requireTenantId() },
      data: {
        ...(data.summary !== undefined ? { summary: data.summary } : {}),
        ...(data.items !== undefined ? { items: data.items } : {}),
        ...(data.estimatedBudget !== undefined ? { estimatedBudget: data.estimatedBudget } : {}),
        ...(data.preferredContactTime !== undefined
          ? { preferredContactTime: data.preferredContactTime }
          : {}),
        ...(data.assignedDepartmentId !== undefined
          ? { assignedDepartmentId: data.assignedDepartmentId }
          : {}),
        ...(data.topicId !== undefined ? { topicId: data.topicId } : {}),
      },
      select: leadSelect,
    });
  }
}
