/**
 * CreateLeadTool — internal AI tool (Fase 3).
 *
 * Registra una oportunidad comercial (cotización, intención de pedido, callback
 * o partnership) para el contacto actual de la conversación. Identidad de
 * sesión (tenantId, conversationId, citizenId, topicId) resuelta por el server.
 *
 * Idempotente por (conversationId, intentType): una segunda llamada sobre el
 * mismo intento actualiza el lead abierto en lugar de duplicarlo.
 *
 * Contrato: execute(input: unknown, context?): Promise<unknown>
 * No lanza — devuelve error estructurado { error } o el resultado.
 */
import { z } from 'zod';
import { CatalogRepository } from '../../repositories/catalog.repository';
import { DepartmentRepository } from '../../repositories/department.repository';
import {
  DuplicateOpenLeadError,
  LeadRepository,
  type LeadIntentType,
  type LeadRecord,
} from '../../repositories/lead.repository';
import { requireToolExecutionContext, ToolExecutionContext } from '../core/tool-execution-context';

const SALES_DEPARTMENT_SLUG = 'ventas';

export const createLeadSchema = z.object({
  intentType: z.enum(['quote', 'order_intent', 'callback', 'partnership']),
  summary: z.string().trim().min(1).max(500),
  items: z
    .array(
      z.object({
        catalogItemId: z.string().trim().min(1).max(64).optional(),
        name: z.string().trim().min(1).max(200),
        quantity: z.number().int().min(1).max(999).default(1),
      }),
    )
    .max(50)
    .optional(),
  estimatedBudget: z.number().positive().optional(),
  preferredContactTime: z.string().trim().min(1).max(100).optional(),
});

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

type SanitizedItem = { name: string; quantity: number; catalogItemId?: string };

export class CreateLeadTool {
  readonly key = 'createLead';

  constructor(
    private readonly leads: LeadRepository,
    private readonly catalog: CatalogRepository,
    private readonly departments: DepartmentRepository,
  ) {}

  async execute(input: unknown, context?: ToolExecutionContext): Promise<unknown> {
    const session = requireToolExecutionContext(context);

    if (!session.citizenId) {
      return {
        error: 'CONTACT_NOT_REGISTERED',
        message:
          'No hay contacto registrado para esta conversación. Registra primero al contacto.',
        action: 'upsertContactProfile',
        guidance:
          'Invoca upsertContactProfile para registrar el contacto antes de volver a crear el lead.',
      };
    }

    const parsed = createLeadSchema.safeParse(input);
    if (!parsed.success) {
      return { error: 'INVALID_INPUT', details: parsed.error.issues };
    }

    const { intentType, summary, items, estimatedBudget, preferredContactTime } = parsed.data;

    try {
      // Sanitización de catalogItemId: solo se conserva si el id existe en el
      // tenant activo. IDs inventados o de otro tenant se descartan, conservando
      // únicamente name y quantity (nunca reinterpretar un id ajeno).
      const sanitizedItems: SanitizedItem[] | undefined = await this.sanitizeItems(items);

      // Enlace automático al departamento activo de ventas, si existe.
      const salesDepartment = await this.departments.findActiveBySlug(SALES_DEPARTMENT_SLUG);
      const assignedDepartmentId = salesDepartment?.id;

      const resolvedSlug = salesDepartment?.slug ?? null;

      const updateOpen = async (lead: LeadRecord) =>
        this.leads.updateOpenLead(lead.id, {
          summary,
          ...(sanitizedItems !== undefined ? { items: sanitizedItems } : {}),
          ...(estimatedBudget !== undefined ? { estimatedBudget } : {}),
          ...(preferredContactTime !== undefined ? { preferredContactTime } : {}),
          ...(session.topicId !== undefined ? { topicId: session.topicId } : {}),
          ...(assignedDepartmentId !== undefined ? { assignedDepartmentId } : {}),
        });

      const deduplicatedResult = (record: LeadRecord) => ({
        created: false,
        deduplicated: true,
        leadId: record.id,
        folio: record.folio,
        status: record.status,
        assignedDepartment: record.assignedDepartmentId ? resolvedSlug : null,
        guidance:
          'El lead ya existía para este intento; se actualizó. No generes un folio nuevo.',
      });

      const existing = await this.leads.findOpenByConversationAndIntent(
        session.conversationId,
        intentType as LeadIntentType,
      );

      if (existing) {
        return deduplicatedResult(await updateOpen(existing));
      }

      let created: LeadRecord;
      try {
        created = await this.leads.create({
          citizenId: session.citizenId,
          conversationId: session.conversationId,
          ...(session.topicId !== undefined ? { topicId: session.topicId } : {}),
          intentType: intentType as LeadIntentType,
          summary,
          ...(sanitizedItems !== undefined ? { items: sanitizedItems } : {}),
          ...(estimatedBudget !== undefined ? { estimatedBudget } : {}),
          ...(preferredContactTime !== undefined ? { preferredContactTime } : {}),
          ...(assignedDepartmentId !== undefined ? { assignedDepartmentId } : {}),
        });
      } catch (error) {
        // Carrera: otro insert abrió el lead primero (índice único parcial).
        if (error instanceof DuplicateOpenLeadError) {
          return deduplicatedResult(await updateOpen(error.existing));
        }
        throw error;
      }

      return {
        created: true,
        deduplicated: false,
        leadId: created.id,
        folio: created.folio,
        status: created.status,
        assignedDepartment: created.assignedDepartmentId ? resolvedSlug : null,
        guidance:
          'El lead quedó registrado. Confirma el folio al cliente sin inventar datos adicionales.',
      };
    } catch (error) {
      return {
        error: 'CREATE_LEAD_FAILED',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async sanitizeItems(
    items: CreateLeadInput['items'],
  ): Promise<SanitizedItem[] | undefined> {
    if (items === undefined || items.length === 0) return undefined;

    const requestedIds = items
      .map((item) => item.catalogItemId)
      .filter((id): id is string => id !== undefined);
    const validIds = new Set(
      (await this.catalog.findByIds(requestedIds)).map((item) => item.id),
    );

    return items.map((item) =>
      item.catalogItemId !== undefined && validIds.has(item.catalogItemId)
        ? { catalogItemId: item.catalogItemId, name: item.name, quantity: item.quantity }
        : { name: item.name, quantity: item.quantity },
    );
  }
}
