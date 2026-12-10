import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import {
  crmScopeTenantId,
  historicalPlatformCrmScope,
  withCrmScope,
  type CrmRepositoryScope,
} from './crm-scope';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from './tenant-membership.repository';

const READ = TENANT_CRM_READ_PERMISSION_SLUG;
const WRITE = TENANT_CRM_WRITE_PERMISSION_SLUG;

const departmentInclude = {
  schedules: {
    include: { intervals: { orderBy: { sortOrder: 'asc' } } },
    orderBy: { dayOfWeek: 'asc' },
  },
  scheduleExceptions: {
    include: { intervals: { orderBy: { sortOrder: 'asc' } } },
    orderBy: { createdAt: 'asc' },
  },
} as const;

const departmentSelect = {
  id: true,
  slug: true,
  name: true,
  description: true,
  serviceHours: true,
  serviceSchedule: true,
  isActive: true,
  keywords: true,
  createdAt: true,
  updatedAt: true,
  ...departmentInclude,
} as const;

export type DepartmentRecord = Prisma.DepartmentGetPayload<{ select: typeof departmentSelect }>;
export type DepartmentTx = Prisma.TransactionClient;

/** Compatibility adapter restricted to historical unassigned departments. */
export class HistoricalDepartmentSource {
  private readonly scope = historicalPlatformCrmScope('departments.legacy-resolution');

  constructor(private readonly departments: DepartmentRepository) {}

  listActive(limit: number) {
    return this.departments.listActive(limit, this.scope);
  }

  listActiveForResolution() {
    return this.departments.listActiveForResolution(this.scope);
  }

  findHoursBySlug(slug: string) {
    return this.departments.findHoursBySlug(slug, this.scope);
  }
}

export class DepartmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: DepartmentTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn);
  }

  async list(params: {
    where: Prisma.DepartmentWhereInput;
    cursor?: string;
    limit: number;
    scope: CrmRepositoryScope;
  }): Promise<DepartmentRecord[]> {
    return this.prisma.department.findMany({
      where: withCrmScope(params.scope, READ, params.where),
      orderBy: { id: 'asc' },
      take: params.limit + 1,
      ...(params.cursor !== undefined ? { cursor: { id: params.cursor }, skip: 1 } : {}),
      select: departmentSelect,
    });
  }

  async listActive(limit: number, scope: CrmRepositoryScope): Promise<DepartmentRecord[]> {
    return this.prisma.department.findMany({
      where: withCrmScope(scope, READ, { isActive: true }),
      orderBy: { name: 'asc' },
      take: limit,
      select: departmentSelect,
    });
  }

  async listActiveForResolution(
    scope: CrmRepositoryScope,
  ): Promise<Array<{ slug: string; name: string }>> {
    return this.prisma.department.findMany({
      where: withCrmScope(scope, READ, { isActive: true }),
      orderBy: { name: 'asc' },
      select: { slug: true, name: true },
    });
  }

  async findBySlug(
    slug: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string } | null> {
    return this.prisma.department.findFirst({
      where: withCrmScope(scope, READ, { slug }),
      select: { id: true },
    });
  }

  async findForAvailabilityBySlug(
    slug: string,
    localDate: Date,
    scope: CrmRepositoryScope,
  ): Promise<DepartmentRecord | null> {
    return this.prisma.department.findFirst({
      where: withCrmScope(scope, READ, { slug }),
      select: {
        ...departmentSelect,
        scheduleExceptions: {
          where: {
            OR: [
              {
                recurrenceType: 'NONE',
                startDate: { lte: localDate },
                endDate: { gte: localDate },
              },
              {
                recurrenceType: { not: 'NONE' },
                recurrenceStartsOn: { lte: localDate },
                OR: [{ recurrenceEndsOn: null }, { recurrenceEndsOn: { gte: localDate } }],
              },
            ],
          },
          include: { intervals: { orderBy: { sortOrder: 'asc' } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  async findHoursBySlug(
    slug: string,
    scope: CrmRepositoryScope,
  ): Promise<{
    slug: string;
    name: string;
    isActive: boolean;
    serviceHours: string | null;
    serviceSchedule: Prisma.JsonValue | null;
  } | null> {
    return this.prisma.department.findFirst({
      where: withCrmScope(scope, READ, { slug }),
      select: { slug: true, name: true, isActive: true, serviceHours: true, serviceSchedule: true },
    });
  }

  async findById(id: string, scope: CrmRepositoryScope): Promise<DepartmentRecord | null> {
    return this.prisma.department.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: departmentSelect,
    });
  }

  async findByIds(
    ids: string[],
    scope: CrmRepositoryScope,
  ): Promise<{ id: string; slug: string; isActive: boolean }[]> {
    if (ids.length === 0) return [];
    return this.prisma.department.findMany({
      where: withCrmScope(scope, READ, { id: { in: ids } }),
      select: { id: true, slug: true, isActive: true },
    });
  }

  async findByIdWithSlug(
    id: string,
    scope: CrmRepositoryScope,
  ): Promise<{ id: string; slug: string } | null> {
    return this.prisma.department.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: { id: true, slug: true },
    });
  }

  async create(
    data: {
      slug: string;
      name: string;
      description?: string;
      isActive: boolean;
      keywords: string[];
      serviceHours?: string;
      serviceSchedule?: Prisma.InputJsonValue;
    },
    scope: CrmRepositoryScope,
    tx: DepartmentTx = this.prisma,
  ): Promise<DepartmentRecord> {
    return tx.department.create({
      data: { ...data, tenantId: crmScopeTenantId(scope, WRITE) },
      select: departmentSelect,
    });
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string;
      isActive?: boolean;
      keywords?: string[];
      serviceHours?: string | null;
      serviceSchedule?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    scope: CrmRepositoryScope,
    tx: DepartmentTx = this.prisma,
  ): Promise<DepartmentRecord> {
    const result = await tx.department.updateMany({
      where: withCrmScope(scope, WRITE, { id }),
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.keywords !== undefined ? { keywords: data.keywords } : {}),
        ...(data.serviceHours !== undefined ? { serviceHours: data.serviceHours } : {}),
        ...(data.serviceSchedule !== undefined ? { serviceSchedule: data.serviceSchedule } : {}),
      },
    });
    if (result.count !== 1) throw AppError.notFound('Department not found');
    const updated = await tx.department.findFirst({
      where: withCrmScope(scope, READ, { id }),
      select: departmentSelect,
    });
    if (updated === null) throw AppError.notFound('Department not found');
    return updated;
  }

  async replaceSchedules(
    scope: CrmRepositoryScope,
    departmentId: string,
    schedule: Array<{
      dayOfWeek: Prisma.DepartmentScheduleCreateWithoutDepartmentInput['dayOfWeek'];
      isOpen: boolean;
      intervals: Array<{ startTime: string; endTime: string }>;
    }>,
    tx: DepartmentTx,
  ): Promise<void> {
    const tenantId = crmScopeTenantId(scope, WRITE);
    await tx.departmentSchedule.deleteMany({
      where: withCrmScope(scope, WRITE, { departmentId }),
    });
    for (const day of schedule) {
      await tx.departmentSchedule.create({
        data: {
          tenantId,
          departmentId,
          dayOfWeek: day.dayOfWeek,
          isOpen: day.isOpen,
          intervals: {
            create: day.intervals.map((interval, index) => ({
              ...interval,
              tenantId,
              sortOrder: index,
            })),
          },
        },
      });
    }
  }

  async replaceExceptions(
    scope: CrmRepositoryScope,
    departmentId: string,
    exceptions: Array<{
      type: Prisma.DepartmentScheduleExceptionCreateWithoutDepartmentInput['type'];
      recurrenceType: Prisma.DepartmentScheduleExceptionCreateWithoutDepartmentInput['recurrenceType'];
      startDate?: Date;
      endDate?: Date;
      recurrenceStartsOn?: Date;
      recurrenceEndsOn?: Date | null;
      yearlyStartMonth?: number;
      yearlyStartDay?: number;
      yearlyEndMonth?: number;
      yearlyEndDay?: number;
      weeklyAnchorDate?: Date;
      weekdays?: Prisma.DepartmentScheduleExceptionCreateWithoutDepartmentInput['weekdays'];
      reason?: string;
      intervals: Array<{ startTime: string; endTime: string }>;
    }>,
    tx: DepartmentTx,
  ): Promise<void> {
    const tenantId = crmScopeTenantId(scope, WRITE);
    await tx.departmentScheduleException.deleteMany({
      where: withCrmScope(scope, WRITE, { departmentId }),
    });
    for (const item of exceptions) {
      await tx.departmentScheduleException.create({
        data: {
          tenantId,
          departmentId,
          type: item.type,
          recurrenceType: item.recurrenceType,
          startDate: item.startDate,
          endDate: item.endDate,
          recurrenceStartsOn: item.recurrenceStartsOn,
          recurrenceEndsOn: item.recurrenceEndsOn,
          yearlyStartMonth: item.yearlyStartMonth,
          yearlyStartDay: item.yearlyStartDay,
          yearlyEndMonth: item.yearlyEndMonth,
          yearlyEndDay: item.yearlyEndDay,
          weeklyAnchorDate: item.weeklyAnchorDate,
          weekdays: item.weekdays ?? [],
          reason: item.reason,
          intervals: {
            create: item.intervals.map((interval, index) => ({
              ...interval,
              tenantId,
              sortOrder: index,
            })),
          },
        },
      });
    }
  }
}
