import {
  CitizenTag,
  ConversationChannel,
  ConversationStatus,
  LeadStatus,
  Prisma,
  SourceChannel,
} from '@prisma/client';
import { z } from 'zod';
import type { CitizenRecord, CitizenRepository, CitizenTagWithTag } from '../repositories';
import type { CitizenAddressWrite } from '../repositories/citizen.repository';
import { AppError } from '../utils/app-error';
import { normalizePhoneForStorage } from '../utils/phone-normalizer';

const sourceChannelValues = [
  'whatsapp',
  'web',
  'event',
  'referral',
  'other',
  'campaign',
  'manual',
  'import',
] as const;

/** Etapas del pipeline comercial del CRM (independiente de lead_status). */
export const CRM_STAGES = ['lead', 'prospect', 'customer', 'inactive', 'blocked'] as const;
const crmStageSchema = z.enum(CRM_STAGES);

const interestsSchema = z.array(z.string().trim().min(1).max(100)).max(20);
const queryBooleanSchema = z.enum(['true', 'false']).transform((value) => value === 'true');
const postalCodeSchema = z.string().regex(/^[0-9]{5}$/);

export const citizenAddressFields = {
  asentamientoId: z.string().uuid().nullish(),
  codigoPostal: postalCodeSchema.nullish(),
  estado: z.string().trim().min(1).max(100).nullish(),
  municipio: z.string().trim().min(1).max(120).nullish(),
  colonia: z.string().trim().min(1).max(255).nullish(),
};

export const CreateCitizenSchema = z.object({
  phone: z.string().trim().min(6).max(30),
  name: z.string().trim().min(1).max(255).optional(),
  lastName: z.string().trim().min(1).max(255).optional(),
  email: z.string().email().optional(),
  ...citizenAddressFields,
  interests: interestsSchema.optional(),
  consentGiven: z.boolean().optional(),
  sourceChannel: z.enum(sourceChannelValues).optional(),
  crmStage: crmStageSchema.optional(),
  assignedUserId: z.string().uuid().nullish(),
  notes: z.string().trim().max(4000).nullish(),
});

export const UpdateCitizenSchema = z
  .object({
    phone: z.string().trim().min(6).max(30).optional(),
    name: z.string().trim().min(1).max(255).nullable().optional(),
    lastName: z.string().trim().min(1).max(255).nullable().optional(),
    email: z.string().email().nullable().optional(),
    ...citizenAddressFields,
    interests: interestsSchema.optional(),
    consentGiven: z.boolean().optional(),
    crmStage: crmStageSchema.optional(),
    assignedUserId: z.string().uuid().nullish(),
    notes: z.string().trim().max(4000).nullish(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Al menos un campo debe ser enviado',
  });

export const CitizenIdParamSchema = z.object({ id: z.string().uuid() });

export const CitizenListFiltersSchema = z.object({
  search: z.string().trim().min(1).max(255).optional(),
  phone: z.string().trim().min(3).max(30).optional(),
  consentGiven: queryBooleanSchema.optional(),
  hasPhone: queryBooleanSchema.optional(),
  leadStatus: z.string().trim().min(1).max(50).optional(),
  sourceChannel: z.string().trim().min(1).max(50).optional(),
  asentamientoId: z.string().uuid().optional(),
  codigoPostal: postalCodeSchema.optional(),
  crmStage: crmStageSchema.optional(),
  assignedUserId: z.union([z.string().uuid(), z.literal('unassigned')]).optional(),
  tagIds: z
    .union([z.string().uuid(), z.array(z.string().uuid())])
    .transform((v) => (Array.isArray(v) ? v : [v]))
    .pipe(z.array(z.string().uuid()).max(20))
    .optional(),
});

type CreateCitizenInput = z.infer<typeof CreateCitizenSchema>;
type UpdateCitizenInput = z.infer<typeof UpdateCitizenSchema>;
type CitizenListFilters = z.infer<typeof CitizenListFiltersSchema>;

export function citizenAddressWhere(filters: Record<string, unknown>): Prisma.CitizenWhereInput {
  const { asentamientoId, codigoPostal } = filters;
  return {
    ...(typeof asentamientoId === 'string' && asentamientoId ? { asentamientoId } : {}),
    ...(typeof codigoPostal === 'string' && codigoPostal ? { codigoPostal } : {}),
  };
}

export const CitizenBulkTagSchema = z.object({
  citizenIds: z.array(z.string().uuid()).min(1).max(500),
  tagIds: z.array(z.string().uuid()).min(1).max(100),
  operation: z.enum(['assign', 'remove']).default('assign'),
});

type CitizenBulkTagInput = z.infer<typeof CitizenBulkTagSchema>;

export type CitizenResponse = {
  id: string;
  phone: string | undefined;
  name: string | undefined;
  lastName: string | undefined;
  email: string | undefined;
  sourceChannel: string;
  leadStatus: string;
  consentGiven: boolean;
  consentAt: Date | null | undefined;
  neighborhood: string | undefined;
  asentamientoId?: string;
  codigoPostal?: string;
  estado?: string;
  municipio?: string;
  colonia?: string;
  interests: string[];
  crmStage: string;
  assignedUserId?: string;
  notes?: string;
  lastInteractionAt?: Date;
  tags?: Array<{ id: string; name: string; color: string | undefined }>;
  createdAt: Date;
  updatedAt: Date;
};

export type CitizenListResult = {
  items: CitizenResponse[];
  meta: {
    nextCursor: string | undefined;
    hasNextPage: boolean;
    count: number;
  };
};

type CitizenProfileResult = {
  citizen: CitizenResponse;
  tags: Array<{
    id: string;
    name: string;
    description: string | undefined;
    color: string | undefined;
    createdAt: Date;
  }>;
  conversationSummary: {
    totalConversations: number;
    openConversations: number;
    lastConversation: {
      id: string;
      status: ConversationStatus;
      channel: ConversationChannel;
      updatedAt: Date;
      lastMessage: string | undefined;
    } | null;
  };
  participationHistory: Array<{
    registrationId: string;
    eventId: string;
    eventTitle: string;
    eventStartsAt: Date;
    registrationStatus: string;
    attendanceStatus: string;
    sourceChannel: string;
    checkedInAt: Date | undefined;
  }>;
};

export type CitizenBulkTagResult = {
  operation: 'assign' | 'remove';
  processed: number;
  updated: number;
  skipped: number;
  errors: Array<{
    citizenId: string;
    tagId: string;
    code: string;
    message: string;
  }>;
};

export class CitizensService {
  constructor(private readonly citizens: CitizenRepository) {}

  async list(params: {
    cursor: string | undefined;
    limit: number;
    filters: CitizenListFilters;
  }): Promise<CitizenListResult> {
    const where = citizenAddressWhere(params.filters);

    if (params.filters.leadStatus !== undefined) {
      where.leadStatus = params.filters.leadStatus as LeadStatus;
    }

    if (params.filters.sourceChannel !== undefined) {
      where.sourceChannel = params.filters.sourceChannel as SourceChannel;
    }

    if (params.filters.crmStage !== undefined) {
      where.crmStage = params.filters.crmStage;
    }

    if (params.filters.assignedUserId !== undefined) {
      where.assignedUserId =
        params.filters.assignedUserId === 'unassigned' ? null : params.filters.assignedUserId;
    }

    if (params.filters.tagIds !== undefined && params.filters.tagIds.length > 0) {
      where.citizenTags = {
        some: {
          tagId: { in: params.filters.tagIds },
        },
      };
    }

    if (params.filters.consentGiven !== undefined) {
      where.consentGiven = params.filters.consentGiven;
    }

    if (params.filters.hasPhone !== undefined) {
      where.phone = params.filters.hasPhone ? { not: null } : null;
    }

    if (params.filters.phone !== undefined) {
      const normalizedPhone = normalizePhoneForStorage(params.filters.phone);
      where.phone = { contains: normalizedPhone };
    }

    if (params.filters.search !== undefined) {
      const s = params.filters.search.trim();
      const phoneSearch = normalizePhoneForStorage(s);
      const searchFilters: Prisma.CitizenWhereInput[] = [
        { name: { contains: s, mode: 'insensitive' } },
        { lastName: { contains: s, mode: 'insensitive' } },
        { email: { contains: s, mode: 'insensitive' } },
      ];
      if (phoneSearch) searchFilters.unshift({ phone: { contains: phoneSearch } });
      where.OR = searchFilters;
    }

    const rows = await this.citizens.list({
      where,
      cursor: params.cursor,
      limit: params.limit,
    });

    const hasNextPage = rows.length > params.limit;
    const items = hasNextPage ? rows.slice(0, params.limit) : rows;

    return {
      items: items.map((r) => ({
        ...this.toResponse(r),
        tags: r.tags.map((t) => ({ id: t.id, name: t.name, color: t.color ?? undefined })),
      })),
      meta: {
        nextCursor: hasNextPage ? items[items.length - 1]?.id : undefined,
        hasNextPage,
        count: items.length,
      },
    };
  }

  async create(input: CreateCitizenInput): Promise<CitizenResponse> {
    const phone = normalizePhoneForStorage(input.phone);

    const existing = await this.citizens.findByNormalizedPhone(phone);
    if (existing) throw AppError.conflict('Ya existe un ciudadano con ese teléfono');

    const address = await this.resolveAddress(input);
    const sourceChannel: SourceChannel | undefined = input.sourceChannel;

    const created = await this.citizens.createCitizen({
      phone,
      name: input.name,
      lastName: input.lastName,
      email: input.email,
      ...address,
      interests: input.interests ?? [],
      consentGiven: input.consentGiven ?? false,
      sourceChannel,
      crmStage: input.crmStage,
      assignedUserId: input.assignedUserId,
      notes: input.notes,
    });

    return this.toResponse(created);
  }

  async getById(id: string): Promise<CitizenResponse> {
    const existing = await this.citizens.findById(id);
    if (!existing) throw AppError.notFound('Ciudadano no encontrado');
    return this.toResponse(existing);
  }

  async update(id: string, input: UpdateCitizenInput): Promise<CitizenResponse> {
    const existing = await this.citizens.findById(id);
    if (!existing) throw AppError.notFound('Ciudadano no encontrado');

    if (input.phone !== undefined) {
      const phone = normalizePhoneForStorage(input.phone);
      const dup = await this.citizens.findFirstByPhoneExcludingId(phone, id);
      if (dup) throw AppError.conflict('El teléfono ya está en uso por otro ciudadano');
      input.phone = phone;
    }

    const updated = await this.citizens.updateCitizen(id, {
      phone: input.phone,
      name: input.name,
      lastName: input.lastName,
      email: input.email,
      ...(await this.resolveAddress(input)),
      interests: input.interests,
      consentGiven: input.consentGiven,
      crmStage: input.crmStage,
      assignedUserId: input.assignedUserId,
      notes: input.notes,
    });

    return this.toResponse(updated);
  }

  async resolveAddress({
    asentamientoId,
    codigoPostal,
    estado,
    municipio,
    colonia,
  }: Pick<UpdateCitizenInput, keyof typeof citizenAddressFields>): Promise<CitizenAddressWrite> {
    if (asentamientoId) {
      const settlement = await this.citizens.findSettlementAddress(asentamientoId);
      if (!settlement) throw AppError.badRequest('El asentamiento seleccionado no es válido');
      return {
        asentamientoId,
        codigoPostal: settlement.codigoPostal,
        estado: settlement.estado.nombre,
        municipio: settlement.municipio.nombre,
        colonia: settlement.nombre,
      };
    }

    const hasSnapshot = [codigoPostal, estado, municipio, colonia].some((v) => v !== undefined);
    if (hasSnapshot || asentamientoId === null) {
      return {
        asentamientoId: null,
        codigoPostal,
        estado,
        municipio,
        colonia,
      };
    }

    return {};
  }

  async deleteCitizen(id: string): Promise<CitizenResponse> {
    const existing = await this.citizens.findById(id);
    if (!existing) throw AppError.notFound('Ciudadano no encontrado');

    await this.citizens.deleteCitizen(id);
    return this.toResponse(existing);
  }

  async assignTag(
    citizenId: string,
    tagId: string,
    assignedById?: string,
  ): Promise<CitizenTagWithTag> {
    const citizen = await this.citizens.findByIdMinimal(citizenId);
    if (!citizen) throw AppError.notFound('Ciudadano no encontrado');

    const tag = await this.citizens.findTagById(tagId);
    if (!tag) throw AppError.notFound('Etiqueta no encontrada');

    const existing = await this.citizens.findCitizenTag(citizenId, tagId);
    if (existing) throw AppError.conflict('Etiqueta ya asignada al ciudadano');

    const created = await this.citizens.createCitizenTag(citizenId, tagId, assignedById);

    return created;
  }

  async removeTag(citizenId: string, tagId: string): Promise<CitizenTag> {
    const existing = await this.citizens.findCitizenTag(citizenId, tagId);
    if (!existing) throw AppError.notFound('Etiqueta no asignada a ese ciudadano');

    await this.citizens.deleteCitizenTag(existing.id);
    return existing;
  }

  async bulkTagAssignmentPartial(
    input: CitizenBulkTagInput,
    assignedById?: string,
  ): Promise<CitizenBulkTagResult> {
    const operation = input.operation;
    const citizenIds = Array.from(new Set(input.citizenIds));
    const tagIds = Array.from(new Set(input.tagIds));

    const existingCitizenIds = await this.citizens.listExistingCitizenIds(citizenIds);
    const existingTagIds = await this.citizens.listExistingTagIds(tagIds);

    let updated = 0;
    let skipped = 0;
    const errors: CitizenBulkTagResult['errors'] = [];

    for (const citizenId of citizenIds) {
      for (const tagId of tagIds) {
        if (!existingCitizenIds.has(citizenId)) {
          skipped += 1;
          errors.push({
            citizenId,
            tagId,
            code: 'CITIZEN_NOT_FOUND',
            message: 'Ciudadano no encontrado',
          });
          continue;
        }

        if (!existingTagIds.has(tagId)) {
          skipped += 1;
          errors.push({
            citizenId,
            tagId,
            code: 'TAG_NOT_FOUND',
            message: 'Etiqueta no encontrada',
          });
          continue;
        }

        const existing = await this.citizens.findCitizenTag(citizenId, tagId);

        if (operation === 'assign') {
          if (existing) {
            skipped += 1;
            continue;
          }

          try {
            await this.citizens.createCitizenTag(citizenId, tagId, assignedById);
            updated += 1;
          } catch {
            skipped += 1;
            errors.push({
              citizenId,
              tagId,
              code: 'ASSIGN_FAILED',
              message: 'No se pudo asignar la etiqueta',
            });
          }

          continue;
        }

        if (!existing) {
          skipped += 1;
          continue;
        }

        try {
          await this.citizens.deleteCitizenTag(existing.id);
          updated += 1;
        } catch {
          skipped += 1;
          errors.push({
            citizenId,
            tagId,
            code: 'REMOVE_FAILED',
            message: 'No se pudo remover la etiqueta',
          });
        }
      }
    }

    const processed = citizenIds.length * tagIds.length;

    return {
      operation,
      processed,
      updated,
      skipped,
      errors,
    };
  }

  async getProfile(id: string): Promise<CitizenProfileResult> {
    const citizen = await this.citizens.getProfileBase(id);

    if (!citizen) throw AppError.notFound('Ciudadano no encontrado');

    const totalConversations = await this.citizens.countConversations(id);
    const openConversations = await this.citizens.countConversations(id, ConversationStatus.open);

    const lastConv = await this.citizens.findLastConversation(id);

    const conversationSummary = {
      totalConversations,
      openConversations,
      lastConversation: lastConv
        ? {
            id: lastConv.id,
            status: lastConv.status,
            channel: lastConv.channel,
            updatedAt: lastConv.updatedAt,
            lastMessage: lastConv.messages?.[0]?.body ?? undefined,
          }
        : null,
    };

    const participation = await this.citizens.findParticipationHistory(id, 20);

    return {
      citizen: this.toResponse(citizen as CitizenRecord),
      tags: citizen.citizenTags.map((ct) => ({
        id: ct.tag.id,
        name: ct.tag.name,
        description: ct.tag.description ?? undefined,
        color: ct.tag.color ?? undefined,
        createdAt: ct.tag.createdAt,
      })),
      conversationSummary,
      participationHistory: participation.map((item) => ({
        registrationId: item.id,
        eventId: item.eventId,
        eventTitle: item.event.title,
        eventStartsAt: item.event.startsAt,
        registrationStatus: item.registrationStatus,
        attendanceStatus: item.attendanceStatus,
        sourceChannel: item.sourceChannel,
        checkedInAt: item.checkedInAt ?? undefined,
      })),
    };
  }

  private toResponse(item: CitizenRecord): CitizenResponse {
    return {
      id: item.id,
      phone: item.phone ?? undefined,
      name: item.name ?? undefined,
      lastName: item.lastName ?? undefined,
      email: item.email ?? undefined,
      sourceChannel: item.sourceChannel,
      leadStatus: item.leadStatus,
      consentGiven: item.consentGiven,
      consentAt: item.consentAt ?? undefined,
      neighborhood: item.colonia ?? undefined,
      asentamientoId: item.asentamientoId ?? undefined,
      codigoPostal: item.codigoPostal ?? undefined,
      estado: item.estado ?? undefined,
      municipio: item.municipio ?? undefined,
      colonia: item.colonia ?? undefined,
      interests: item.interests ?? [],
      crmStage: item.crmStage,
      assignedUserId: item.assignedUserId ?? undefined,
      notes: item.notes ?? undefined,
      lastInteractionAt: item.lastInteractionAt ?? undefined,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }
}
