/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
/**
 * Repository para Citizen.
 * Reutiliza el modelo existente sin duplicar acceso.
 */
import {
  Citizen,
  CitizenTag,
  ConversationStatus,
  LeadStatus,
  Prisma,
  SourceChannel,
} from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { normalizePhoneForStorage } from '../utils/phone-normalizer';
import { requireTenantId } from '../database/tenant-context';

const citizenSelect = {
  id: true,
  tenantId: true,
  phone: true,
  name: true,
  lastName: true,
  email: true,
  sourceChannel: true,
  leadStatus: true,
  consentGiven: true,
  consentAt: true,
  crmStage: true,
  assignedUserId: true,
  notes: true,
  lastInteractionAt: true,
  asentamientoId: true,
  codigoPostal: true,
  estado: true,
  municipio: true,
  colonia: true,
  interests: true,
  createdAt: true,
  updatedAt: true,
} as const;

const tagSelect = {
  id: true,
  name: true,
  description: true,
  color: true,
  createdAt: true,
} as const;

export type CitizenRecord = Prisma.CitizenGetPayload<{ select: typeof citizenSelect }>;

export type CitizenAddressWrite = Partial<
  Pick<Citizen, 'asentamientoId' | 'codigoPostal' | 'estado' | 'municipio' | 'colonia'>
>;

function addressData(data: CitizenAddressWrite): CitizenAddressWrite {
  const { asentamientoId, codigoPostal, estado, municipio, colonia } = data;
  return {
    ...(asentamientoId !== undefined ? { asentamientoId } : {}),
    ...(codigoPostal !== undefined ? { codigoPostal } : {}),
    ...(estado !== undefined ? { estado } : {}),
    ...(municipio !== undefined ? { municipio } : {}),
    ...(colonia !== undefined ? { colonia } : {}),
  };
}

export type CitizenTagWithTag = Prisma.CitizenTagGetPayload<{
  include: {
    tag: { select: typeof tagSelect };
  };
}>;

export type CitizenTagInfo = Prisma.TagGetPayload<{ select: typeof tagSelect }>;

/** Citizen + tags resueltas para el listado (chips en la tabla). */
export type CitizenListRecord = CitizenRecord & { tags: CitizenTagInfo[] };

export type CitizenProfileRecord = Prisma.CitizenGetPayload<{
  include: {
    citizenTags: {
      include: {
        tag: { select: typeof tagSelect };
      };
    };
  };
}>;

export type LastConversationRecord = Prisma.ConversationGetPayload<{
  select: {
    id: true;
    status: true;
    channel: true;
    updatedAt: true;
    messages: {
      select: { body: true; createdAt: true };
    };
  };
}>;

export type ParticipationRecord = Prisma.EventRegistrationGetPayload<{
  select: {
    id: true;
    eventId: true;
    registrationStatus: true;
    attendanceStatus: true;
    sourceChannel: true;
    checkedInAt: true;
    event: {
      select: {
        title: true;
        startsAt: true;
      };
    };
  };
}>;

export class CitizenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByPhone(rawPhone: string): Promise<Citizen | null> {
    const phone = normalizePhoneForStorage(rawPhone);
    return this.prisma.citizen.findUnique({
      where: { tenantId_phone: { tenantId: requireTenantId(), phone } },
    });
  }

  async findByNormalizedPhone(phone: string): Promise<Citizen | null> {
    return this.prisma.citizen.findUnique({
      where: { tenantId_phone: { tenantId: requireTenantId(), phone } },
    });
  }

  async findByEmailInsensitive(email: string): Promise<Citizen | null> {
    return this.prisma.citizen.findFirst({
      where: { tenantId: requireTenantId(), email: { equals: email, mode: 'insensitive' } },
    });
  }

  async findById(id: string): Promise<CitizenRecord | null> {
    return this.prisma.citizen.findUnique({
      where: { id, tenantId: requireTenantId() },
      select: citizenSelect,
    });
  }

  async findByIdOrPhone(params: {
    citizenId?: string;
    normalizedPhone?: string;
  }): Promise<CitizenRecord | null> {
    requireTenantId();
    if (params.citizenId) {
      return this.findById(params.citizenId);
    }

    if (params.normalizedPhone) {
      const citizen = await this.findByNormalizedPhone(params.normalizedPhone);
      if (!citizen) return null;
      return this.findById(citizen.id);
    }

    return null;
  }

  async findByIdMinimal(id: string): Promise<{ id: string } | null> {
    return this.prisma.citizen.findUnique({
      where: { id, tenantId: requireTenantId() },
      select: { id: true },
    });
  }

  async list(params: {
    where: Prisma.CitizenWhereInput;
    cursor?: string;
    limit: number;
  }): Promise<CitizenListRecord[]> {
    const rows = await this.prisma.citizen.findMany({
      where: { AND: [params.where, { tenantId: requireTenantId() }] },
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      ...(params.cursor !== undefined ? { cursor: { id: params.cursor }, skip: 1 } : {}),
      select: citizenSelect,
    });

    if (rows.length === 0) return [];

    // Resolución batcheada de tags para los chips de la tabla (una sola query).
    const citizenIds = rows.map((row) => row.id);
    const links = await this.prisma.citizenTag.findMany({
      where: { tenantId: requireTenantId(), citizenId: { in: citizenIds } },
      include: { tag: { select: tagSelect } },
    });
    const tagsByCitizen = new Map<string, CitizenTagInfo[]>();
    for (const link of links) {
      const tags = tagsByCitizen.get(link.citizenId) ?? [];
      tags.push(link.tag);
      tagsByCitizen.set(link.citizenId, tags);
    }

    return rows.map((row) => ({ ...row, tags: tagsByCitizen.get(row.id) ?? [] }));
  }

  async createCitizen(
    data: {
      phone: string;
      name?: string;
      lastName?: string;
      email?: string;
      interests: string[];
      consentGiven: boolean;
      sourceChannel?: SourceChannel;
      crmStage?: string;
      assignedUserId?: string | null;
      notes?: string | null;
    } & CitizenAddressWrite,
  ): Promise<CitizenRecord> {
    return this.prisma.citizen.create({
      data: {
        tenantId: requireTenantId(),
        phone: data.phone,
        name: data.name,
        lastName: data.lastName,
        email: data.email,
        ...addressData(data),
        interests: data.interests,
        consentGiven: data.consentGiven,
        ...(data.sourceChannel !== undefined ? { sourceChannel: data.sourceChannel } : {}),
        ...(data.crmStage !== undefined ? { crmStage: data.crmStage } : {}),
        ...(data.assignedUserId !== undefined ? { assignedUserId: data.assignedUserId } : {}),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
      },
      select: citizenSelect,
    });
  }

  async findFirstByPhoneExcludingId(
    phone: string,
    excludedId: string,
  ): Promise<{ id: string } | null> {
    return this.prisma.citizen.findFirst({
      where: { tenantId: requireTenantId(), phone, NOT: { id: excludedId } },
      select: { id: true },
    });
  }

  async updateCitizen(
    id: string,
    data: {
      phone?: string;
      name?: string | null;
      lastName?: string | null;
      email?: string | null;
      interests?: string[];
      consentGiven?: boolean;
      crmStage?: string;
      assignedUserId?: string | null;
      notes?: string | null;
    } & CitizenAddressWrite,
  ): Promise<CitizenRecord> {
    return this.prisma.citizen.update({
      where: { id, tenantId: requireTenantId() },
      data: {
        ...(data.phone !== undefined ? { phone: data.phone } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
        ...(data.email !== undefined ? { email: data.email } : {}),
        ...addressData(data),
        ...(data.interests !== undefined ? { interests: data.interests } : {}),
        ...(data.consentGiven !== undefined ? { consentGiven: data.consentGiven } : {}),
        ...(data.crmStage !== undefined ? { crmStage: data.crmStage } : {}),
        ...(data.assignedUserId !== undefined ? { assignedUserId: data.assignedUserId } : {}),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
      },
      select: citizenSelect,
    });
  }

  async deleteCitizen(id: string): Promise<void> {
    await this.prisma.citizen.delete({ where: { id, tenantId: requireTenantId() } });
  }

  findSettlementAddress(id: string) {
    // Catálogo geográfico global; aun así el acceso de negocio exige un tenant.
    requireTenantId();
    return this.prisma.geoAsentamiento.findUnique({
      where: { id },
      select: {
        codigoPostal: true,
        estado: { select: { nombre: true } },
        municipio: { select: { nombre: true } },
        nombre: true,
      },
    });
  }

  async findTagById(tagId: string) {
    return this.prisma.tag.findUnique({
      where: { id: tagId, tenantId: requireTenantId() },
      select: tagSelect,
    });
  }

  async findCitizenTag(citizenId: string, tagId: string): Promise<CitizenTag | null> {
    return this.prisma.citizenTag.findFirst({
      where: { tenantId: requireTenantId(), citizenId, tagId },
    });
  }

  async createCitizenTag(
    citizenId: string,
    tagId: string,
    assignedById?: string,
  ): Promise<CitizenTagWithTag> {
    return this.prisma.citizenTag.create({
      data: { tenantId: requireTenantId(), citizenId, tagId, assignedById },
      include: { tag: { select: tagSelect } },
    });
  }

  async deleteCitizenTag(id: string): Promise<void> {
    await this.prisma.citizenTag.delete({ where: { id, tenantId: requireTenantId() } });
  }

  async listExistingCitizenIds(ids: string[]): Promise<Set<string>> {
    const rows = await this.prisma.citizen.findMany({
      where: { tenantId: requireTenantId(), id: { in: ids } },
      select: { id: true },
    });
    return new Set(rows.map((c) => c.id));
  }

  async listExistingTagIds(ids: string[]): Promise<Set<string>> {
    const rows = await this.prisma.tag.findMany({
      where: { tenantId: requireTenantId(), id: { in: ids } },
      select: { id: true },
    });
    return new Set(rows.map((t) => t.id));
  }

  async getProfileBase(id: string): Promise<CitizenProfileRecord | null> {
    return this.prisma.citizen.findUnique({
      where: { id, tenantId: requireTenantId() },
      include: {
        citizenTags: {
          include: {
            tag: {
              select: tagSelect,
            },
          },
        },
      },
    });
  }

  async countConversations(citizenId: string, status?: ConversationStatus): Promise<number> {
    return this.prisma.conversation.count({
      where: {
        tenantId: requireTenantId(),
        citizenId,
        ...(status !== undefined ? { status } : {}),
      },
    });
  }

  async findLastConversation(citizenId: string): Promise<LastConversationRecord | null> {
    return this.prisma.conversation.findFirst({
      where: { tenantId: requireTenantId(), citizenId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        status: true,
        channel: true,
        updatedAt: true,
        messages: {
          take: 1,
          orderBy: { createdAt: 'desc' },
          select: { body: true, createdAt: true },
        },
      },
    });
  }

  async findParticipationHistory(citizenId: string, take = 20): Promise<ParticipationRecord[]> {
    return this.prisma.eventRegistration.findMany({
      where: { tenantId: requireTenantId(), citizenId },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        eventId: true,
        registrationStatus: true,
        attendanceStatus: true,
        sourceChannel: true,
        checkedInAt: true,
        event: {
          select: {
            title: true,
            startsAt: true,
          },
        },
      },
    });
  }

  async findOrCreate(rawPhone: string, profileName?: string): Promise<Citizen> {
    const phone = normalizePhoneForStorage(rawPhone);
    const existing = await this.findByPhone(phone);
    if (existing) return existing;

    const nameParts = profileName?.split(' ') ?? [];

    try {
      return await this.prisma.citizen.create({
        data: {
          tenantId: requireTenantId(),
          phone,
          name: nameParts[0],
          lastName: nameParts.slice(1).join(' ') || undefined,
          sourceChannel: SourceChannel.whatsapp,
          leadStatus: LeadStatus.new,
        },
      });
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        const concurrent = await this.findByPhone(phone);
        if (concurrent) {
          return concurrent;
        }
      }
      throw error;
    }
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    return code === 'P2002';
  }

  async updateLeadStatus(citizenId: string, status: LeadStatus): Promise<Citizen> {
    return this.prisma.citizen.update({
      where: { id: citizenId, tenantId: requireTenantId() },
      data: { leadStatus: status },
    });
  }

  async giveConsent(citizenId: string): Promise<Citizen> {
    return this.prisma.citizen.update({
      where: { id: citizenId, tenantId: requireTenantId() },
      data: { consentGiven: true, consentAt: new Date() },
    });
  }
}
