/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
/**
 * Repository for Citizen. Every tenant-owned operation requires an explicit
 * authorized TenantContext scope or the historical unassigned-row contract.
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
import { AppError } from '../utils/app-error';
import { normalizePhoneForStorage } from '../utils/phone-normalizer';
import {
  crmScopeTenantId,
  withCrmScope,
  type CrmRepositoryScope,
} from './crm-scope';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from './tenant-membership.repository';

const READ = TENANT_CRM_READ_PERMISSION_SLUG;
const WRITE = TENANT_CRM_WRITE_PERMISSION_SLUG;

const citizenSelect = {
  id: true,
  phone: true,
  name: true,
  lastName: true,
  email: true,
  sourceChannel: true,
  leadStatus: true,
  consentGiven: true,
  consentAt: true,
  neighborhood: true,
  neighborhoodId: true,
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

export type CitizenTagWithTag = Prisma.CitizenTagGetPayload<{
  include: { tag: { select: typeof tagSelect } };
}>;

export type CitizenProfileRecord = Prisma.CitizenGetPayload<{
  include: { citizenTags: { include: { tag: { select: typeof tagSelect } } } };
}>;

export type LastConversationRecord = Prisma.ConversationGetPayload<{
  select: {
    id: true;
    status: true;
    channel: true;
    updatedAt: true;
    messages: { select: { body: true; createdAt: true } };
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
    event: { select: { title: true; startsAt: true } };
  };
}>;

export class CitizenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByPhone(rawPhone: string, scope: CrmRepositoryScope): Promise<Citizen | null> {
    const phone = normalizePhoneForStorage(rawPhone);
    return this.prisma.citizen.findFirst({ where: withCrmScope(scope, READ, { phone }) });
  }

  async findByNormalizedPhone(
    phone: string,
    scope: CrmRepositoryScope,
  ): Promise<Citizen | null> {
    return this.prisma.citizen.findFirst({ where: withCrmScope(scope, READ, { phone }) });
  }

  async findByEmailInsensitive(
    email: string,
    scope: CrmRepositoryScope,
  ): Promise<Citizen | null> {
    return this.prisma.citizen.findFirst({
      where: withCrmScope(scope, READ, { email: { equals: email, mode: 'insensitive' as const } }),
    });
  }

  async findById(id: string, scope: CrmRepositoryScope): Promise<CitizenRecord | null> {
    return this.prisma.citizen.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: citizenSelect,
    });
  }

  async findByIdOrPhone(params: {
    citizenId?: string;
    normalizedPhone?: string;
    scope: CrmRepositoryScope;
  }): Promise<CitizenRecord | null> {
    if (params.citizenId) return this.findById(params.citizenId, params.scope);
    if (params.normalizedPhone) {
      const citizen = await this.findByNormalizedPhone(params.normalizedPhone, params.scope);
      if (!citizen) return null;
      return this.findById(citizen.id, params.scope);
    }
    return null;
  }

  async findByIdMinimal(
    id: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.citizen.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: { id: true },
    });
  }

  async list(params: {
    where: Prisma.CitizenWhereInput;
    cursor?: string;
    limit: number;
    scope: CrmRepositoryScope;
  }): Promise<CitizenRecord[]> {
    return this.prisma.citizen.findMany({
      where: withCrmScope(params.scope, READ, params.where),
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      ...(params.cursor !== undefined ? { cursor: { id: params.cursor }, skip: 1 } : {}),
      select: citizenSelect,
    });
  }

  async createCitizen(
    data: {
      phone: string;
      name?: string;
      lastName?: string;
      email?: string;
      neighborhoodId?: string;
      neighborhood?: string;
      interests: string[];
      consentGiven: boolean;
      sourceChannel?: SourceChannel;
    },
    scope: CrmRepositoryScope,
  ): Promise<CitizenRecord> {
    return this.prisma.citizen.create({
      data: {
        phone: data.phone,
        name: data.name,
        lastName: data.lastName,
        email: data.email,
        neighborhoodId: data.neighborhoodId,
        neighborhood: data.neighborhood,
        interests: data.interests,
        consentGiven: data.consentGiven,
        tenantId: crmScopeTenantId(scope, WRITE),
        ...(data.sourceChannel !== undefined ? { sourceChannel: data.sourceChannel } : {}),
      },
      select: citizenSelect,
    });
  }

  async findFirstByPhoneExcludingId(
    phone: string,
    excludedId: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.citizen.findFirst({
      where: withCrmScope(scope, READ, { phone, NOT: { id: excludedId } }),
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
      neighborhoodId?: string;
      neighborhood?: string | null;
      interests?: string[];
      consentGiven?: boolean;
    },
    scope: CrmRepositoryScope,
  ): Promise<CitizenRecord> {
    const result = await this.prisma.citizen.updateMany({
      where: withCrmScope(scope, WRITE, { id }),
      data: {
        ...(data.phone !== undefined ? { phone: data.phone } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
        ...(data.email !== undefined ? { email: data.email } : {}),
        ...(data.neighborhoodId !== undefined ? { neighborhoodId: data.neighborhoodId } : {}),
        ...(data.neighborhood !== undefined ? { neighborhood: data.neighborhood } : {}),
        ...(data.interests !== undefined ? { interests: data.interests } : {}),
        ...(data.consentGiven !== undefined ? { consentGiven: data.consentGiven } : {}),
      },
    });
    if (result.count !== 1) throw AppError.notFound('Citizen not found');
    const updated = await this.findById(id, scope);
    if (updated === null) throw AppError.notFound('Citizen not found');
    return updated;
  }

  async deleteCitizen(id: string, scope: CrmRepositoryScope): Promise<void> {
    const result = await this.prisma.citizen.deleteMany({
      where: withCrmScope(scope, WRITE, { id }),
    });
    if (result.count !== 1) throw AppError.notFound('Citizen not found');
  }

  /** Global geographic catalog lookup; Neighborhood is not tenant-owned. */
  async findNeighborhoodNameById(id: string): Promise<string | null> {
    const row = await this.prisma.neighborhood.findUnique({
      where: { id },
      select: { name: true },
    });
    return row?.name ?? null;
  }

  async findTagById(tagId: string, scope: CrmRepositoryScope) {
    return this.prisma.tag.findFirst({
      where: withCrmScope(scope, READ, { id: tagId }),
      select: tagSelect,
    });
  }

  async findCitizenTag(
    citizenId: string,
    tagId: string,
    scope: CrmRepositoryScope,
  ): Promise<CitizenTag | null> {
    return this.prisma.citizenTag.findFirst({
      where: withCrmScope(scope, READ, { citizenId, tagId }),
    });
  }

  async createCitizenTag(
    citizenId: string,
    tagId: string,
    scope: CrmRepositoryScope,
    assignedById?: string,
  ): Promise<CitizenTagWithTag> {
    return this.prisma.citizenTag.create({
      data: {
        citizenId,
        tagId,
        tenantId: crmScopeTenantId(scope, WRITE),
        assignedById,
      },
      include: { tag: { select: tagSelect } },
    });
  }

  async deleteCitizenTag(id: string, scope: CrmRepositoryScope): Promise<void> {
    const result = await this.prisma.citizenTag.deleteMany({
      where: withCrmScope(scope, WRITE, { id }),
    });
    if (result.count !== 1) throw AppError.notFound('Citizen tag not found');
  }

  async listExistingCitizenIds(
    ids: string[],
    scope: CrmRepositoryScope,
  ): Promise<Set<string>> {
    const rows = await this.prisma.citizen.findMany({
      where: withCrmScope(scope, READ, { id: { in: ids } }),
      select: { id: true },
    });
    return new Set(rows.map((citizen) => citizen.id));
  }

  async listExistingTagIds(ids: string[], scope: CrmRepositoryScope): Promise<Set<string>> {
    const rows = await this.prisma.tag.findMany({
      where: withCrmScope(scope, READ, { id: { in: ids } }),
      select: { id: true },
    });
    return new Set(rows.map((tag) => tag.id));
  }

  async getProfileBase(
    id: string,
    scope: CrmRepositoryScope,
  ): Promise<CitizenProfileRecord | null> {
    return this.prisma.citizen.findFirst({
      where: withCrmScope(scope, READ, { id }),
      include: { citizenTags: { include: { tag: { select: tagSelect } } } },
    });
  }

  async countConversations(
    citizenId: string,
    scope: CrmRepositoryScope,
    status?: ConversationStatus,
  ): Promise<number> {
    return this.prisma.conversation.count({
      where: {
        citizenId,
        citizen: { is: withCrmScope(scope, READ, {}) },
        ...(status !== undefined ? { status } : {}),
      },
    });
  }

  async findLastConversation(
    citizenId: string,
    scope: CrmRepositoryScope,
  ): Promise<LastConversationRecord | null> {
    return this.prisma.conversation.findFirst({
      where: { citizenId, citizen: { is: withCrmScope(scope, READ, {}) } },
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

  async findParticipationHistory(
    citizenId: string,
    scope: CrmRepositoryScope,
    take = 20,
  ): Promise<ParticipationRecord[]> {
    return this.prisma.eventRegistration.findMany({
      where: { citizenId, citizen: { is: withCrmScope(scope, READ, {}) } },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        eventId: true,
        registrationStatus: true,
        attendanceStatus: true,
        sourceChannel: true,
        checkedInAt: true,
        event: { select: { title: true, startsAt: true } },
      },
    });
  }

  async findOrCreate(
    rawPhone: string,
    profileName: string | undefined,
    scope: CrmRepositoryScope,
  ): Promise<Citizen> {
    const phone = normalizePhoneForStorage(rawPhone);
    const existing = await this.findByPhone(phone, scope);
    if (existing) return existing;

    const nameParts = profileName?.split(' ') ?? [];
    try {
      return await this.prisma.citizen.create({
        data: {
          phone,
          name: nameParts[0],
          lastName: nameParts.slice(1).join(' ') || undefined,
          sourceChannel: SourceChannel.whatsapp,
          leadStatus: LeadStatus.new,
          tenantId: crmScopeTenantId(scope, WRITE),
        },
      });
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        const concurrent = await this.findByPhone(phone, scope);
        if (concurrent) return concurrent;
      }
      throw error;
    }
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    return code === 'P2002';
  }

  async updateLeadStatus(
    citizenId: string,
    status: LeadStatus,
    scope: CrmRepositoryScope,
  ): Promise<Citizen> {
    const result = await this.prisma.citizen.updateMany({
      where: withCrmScope(scope, WRITE, { id: citizenId }),
      data: { leadStatus: status },
    });
    if (result.count !== 1) throw AppError.notFound('Citizen not found');
    return this.prisma.citizen.findUniqueOrThrow({ where: { id: citizenId } });
  }

  async giveConsent(citizenId: string, scope: CrmRepositoryScope): Promise<Citizen> {
    const result = await this.prisma.citizen.updateMany({
      where: withCrmScope(scope, WRITE, { id: citizenId }),
      data: { consentGiven: true, consentAt: new Date() },
    });
    if (result.count !== 1) throw AppError.notFound('Citizen not found');
    return this.prisma.citizen.findUniqueOrThrow({ where: { id: citizenId } });
  }
}
