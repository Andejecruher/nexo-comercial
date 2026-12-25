import {
  DepartmentDayOfWeek,
  DepartmentScheduleExceptionType,
  Prisma,
} from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { runWithTenant } from '../../../src/database/tenant-context';
import { resolveTimeZone } from '../../../src/utils/timezone';
import type { SeedTenant } from './tenant.seed';
import type { SeedPrisma } from '../shared/utils';
const ALL_DAYS = [
  DepartmentDayOfWeek.MONDAY,
  DepartmentDayOfWeek.TUESDAY,
  DepartmentDayOfWeek.WEDNESDAY,
  DepartmentDayOfWeek.THURSDAY,
  DepartmentDayOfWeek.FRIDAY,
  DepartmentDayOfWeek.SATURDAY,
  DepartmentDayOfWeek.SUNDAY,
] as const;
const DAY_TO_LEGACY_INDEX: Record<DepartmentDayOfWeek, number> = {
  [DepartmentDayOfWeek.SUNDAY]: 0,
  [DepartmentDayOfWeek.MONDAY]: 1,
  [DepartmentDayOfWeek.TUESDAY]: 2,
  [DepartmentDayOfWeek.WEDNESDAY]: 3,
  [DepartmentDayOfWeek.THURSDAY]: 4,
  [DepartmentDayOfWeek.FRIDAY]: 5,
  [DepartmentDayOfWeek.SATURDAY]: 6,
};
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export type TimeIntervalSeed = {
  startTime: string;
  endTime: string;
};

type WeeklyScheduleSeed = {
  dayOfWeek: DepartmentDayOfWeek;
  isOpen: boolean;
  intervals: TimeIntervalSeed[];
};

type ScheduleExceptionSeed = {
  type: DepartmentScheduleExceptionType;
  startDate: string;
  endDate: string;
  reason?: string;
  intervals: TimeIntervalSeed[];
};

type DepartmentSeed = {
  slug: string;
  name: string;
  description: string;
  serviceHours: string;
  isActive: boolean;
  keywords: string[];
  schedule: WeeklyScheduleSeed[];
  demoScheduleExceptions?: ScheduleExceptionSeed[];
};

type DepartmentTx = Pick<
  SeedPrisma,
  | 'departmentSchedule'
  | 'departmentScheduleInterval'
  | 'departmentScheduleException'
  | 'departmentExceptionInterval'
>;

type SeedDepartmentResult = {
  created: boolean;
  scheduleDays: number;
  scheduleIntervals: number;
  exceptionsCreated: number;
  exceptionsUpdated: number;
};

const SEED_TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 30_000,
} as const;

function createWeekdaySchedule(startTime = '08:00', endTime = '15:00'): WeeklyScheduleSeed[] {
  return ALL_DAYS.map((dayOfWeek) => {
    const isOpen =
      dayOfWeek !== DepartmentDayOfWeek.SATURDAY && dayOfWeek !== DepartmentDayOfWeek.SUNDAY;
    return {
      dayOfWeek,
      isOpen,
      intervals: isOpen ? [{ startTime, endTime }] : [],
    };
  });
}

function withDaySchedule(
  schedule: WeeklyScheduleSeed[],
  dayOfWeek: DepartmentDayOfWeek,
  intervals: TimeIntervalSeed[],
): WeeklyScheduleSeed[] {
  return schedule.map((day) =>
    day.dayOfWeek === dayOfWeek
      ? {
          dayOfWeek,
          isOpen: intervals.length > 0,
          intervals: intervals.map((interval) => ({ ...interval })),
        }
      : { ...day, intervals: day.intervals.map((interval) => ({ ...interval })) },
  );
}

function createDailySchedule(startTime: string, endTime: string): WeeklyScheduleSeed[] {
  return ALL_DAYS.map((dayOfWeek) => ({
    dayOfWeek,
    isOpen: true,
    intervals: [{ startTime, endTime }],
  }));
}

function createUtcDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

const shouldSeedDemoExceptions =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

/**
 * Departamentos comerciales genéricos por defecto (sin rubro):
 * ventas, atención a clientes y alianzas. La plantilla de IA genérica
 * (`default-commercial-ai.template`) usa estos mismos slugs.
 */
const DEPARTMENTS: DepartmentSeed[] = [
  {
    slug: 'ventas',
    name: 'Ventas y Pedidos',
    description: 'Atención comercial: productos, precios, promociones, pedidos y seguimiento de envíos.',
    serviceHours: 'Lunes a viernes de 9:00 a 18:00 hrs',
    isActive: true,
    schedule: createWeekdaySchedule('09:00', '18:00'),
    keywords: [
      'precio', 'precios', 'catalogo', 'catálogo', 'productos', 'servicios', 'disponibilidad',
      'stock', 'promo', 'promocion', 'promoción', 'descuento', 'carrito', 'agregar', 'quitar',
      'comprar', 'pedido', 'ordenar', 'cotizar', 'cotizacion', 'cotización', 'total', 'pagar',
      'pago', 'transferencia', 'efectivo', 'folio', 'estatus', 'rastreo', 'envio', 'envío',
      'cuando llega', 'donde viene',
    ],
  },
  {
    slug: 'atencion-clientes',
    name: 'Atención a Clientes',
    description: 'Consultas generales, registro de datos de contacto, garantías y reportes de incidencias.',
    serviceHours: 'Lunes a viernes de 9:00 a 18:00 hrs',
    isActive: true,
    schedule: createWeekdaySchedule('09:00', '18:00'),
    keywords: [
      'consulta', 'duda', 'asesor', 'humano', 'persona', 'agente', 'registro', 'registrarme',
      'ingresar', 'inscribirme', 'direccion', 'dirección', 'colonia', 'codigo postal',
      'garantia', 'garantía', 'devolucion', 'devolución', 'dañado', 'roto', 'incompleto',
      'queja', 'reclamo', 'problema', 'incidencia',
    ],
  },
  {
    slug: 'alianzas',
    name: 'Alianzas Comerciales',
    description: 'Alianzas, convenios, distribución, mayoreo y oportunidades de colaboración comercial.',
    serviceHours: 'Lunes a viernes de 9:00 a 18:00 hrs',
    isActive: true,
    schedule: createWeekdaySchedule('09:00', '18:00'),
    keywords: [
      'alianza', 'alianzas', 'convenio', 'colaboracion', 'colaboración', 'distribuidor',
      'distribucion', 'distribución', 'mayoreo', 'mayorista', 'socio', 'negocio entre empresas',
      'representante', 'revender', 'oportunidad comercial',
    ],
  },
];

function timeToMinutes(value: string): number {
  if (!HHMM.test(value)) throw new Error(`Hora inválida: ${value}`);
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function normalizeIntervals(intervals: TimeIntervalSeed[], context: string): TimeIntervalSeed[] {
  const sorted = intervals
    .map((interval) => {
      const startTime = interval.startTime.trim();
      const endTime = interval.endTime.trim();
      if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
        throw new Error(
          `${context} tiene un intervalo inválido o cruza medianoche: ${startTime}-${endTime}`,
        );
      }
      return { startTime, endTime };
    })
    .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const current = sorted[i];
    if (prev.startTime === current.startTime && prev.endTime === current.endTime) {
      throw new Error(
        `${context} tiene intervalos duplicados: ${current.startTime}-${current.endTime}`,
      );
    }
    if (timeToMinutes(current.startTime) < timeToMinutes(prev.endTime)) {
      throw new Error(
        `${context} tiene intervalos solapados: ${prev.startTime}-${prev.endTime} y ${current.startTime}-${current.endTime}`,
      );
    }
  }
  return sorted;
}

function getScheduleExceptions(department: DepartmentSeed): ScheduleExceptionSeed[] {
  return shouldSeedDemoExceptions ? (department.demoScheduleExceptions ?? []) : [];
}

function validateDepartmentsSeed(departments: DepartmentSeed[]): void {
  const errors: string[] = [];
  const slugs = new Set<string>();
  for (const department of departments) {
    if (slugs.has(department.slug)) errors.push(`Slug duplicado: ${department.slug}`);
    slugs.add(department.slug);
    if (department.name.trim().length === 0)
      errors.push(`Department "${department.slug}" tiene nombre vacío.`);
    const seenDays = new Set<DepartmentDayOfWeek>();
    for (const day of department.schedule) {
      if (seenDays.has(day.dayOfWeek))
        errors.push(`Department "${department.slug}" tiene día duplicado: ${day.dayOfWeek}.`);
      seenDays.add(day.dayOfWeek);
      if (!day.isOpen && day.intervals.length > 0)
        errors.push(
          `Department "${department.slug}" tiene intervalos en día cerrado: ${day.dayOfWeek}.`,
        );
      if (day.isOpen && day.intervals.length === 0)
        errors.push(
          `Department "${department.slug}" tiene día abierto sin intervalos: ${day.dayOfWeek}.`,
        );
      try {
        normalizeIntervals(day.intervals, `Department "${department.slug}" ${day.dayOfWeek}`);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    for (const expectedDay of ALL_DAYS) {
      if (!seenDays.has(expectedDay))
        errors.push(`Department "${department.slug}" no define ${expectedDay}.`);
    }
    const exceptions = getScheduleExceptions(department)
      .map((exception) => {
        if (!DATE_ONLY.test(exception.startDate) || !DATE_ONLY.test(exception.endDate))
          errors.push(`Department "${department.slug}" tiene fecha de excepción inválida.`);
        if (exception.startDate > exception.endDate)
          errors.push(
            `Department "${department.slug}" tiene excepción con fecha inicial posterior a final.`,
          );
        try {
          normalizeIntervals(
            exception.intervals,
            `Department "${department.slug}" excepción ${exception.type}`,
          );
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
        if (
          exception.type === DepartmentScheduleExceptionType.FULLY_CLOSED &&
          exception.intervals.length > 0
        )
          errors.push(`Department "${department.slug}" tiene FULLY_CLOSED con intervalos.`);
        if (
          exception.type !== DepartmentScheduleExceptionType.FULLY_CLOSED &&
          exception.intervals.length === 0
        )
          errors.push(`Department "${department.slug}" tiene ${exception.type} sin intervalos.`);
        return exception;
      })
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
    for (let i = 1; i < exceptions.length; i += 1) {
      if (exceptions[i].startDate <= exceptions[i - 1].endDate)
        errors.push(`Department "${department.slug}" tiene excepciones solapadas.`);
    }
  }
  if (errors.length > 0)
    throw new Error(`Seed configuration error:\n${errors.map((error) => `- ${error}`).join('\n')}`);
}

function scheduleToLegacyJson(
  schedule: WeeklyScheduleSeed[],
  timezone: string,
): Prisma.InputJsonValue {
  const days: Record<string, Array<{ open: string; close: string }>> = {};
  for (const day of schedule) {
    if (day.isOpen) {
      days[String(DAY_TO_LEGACY_INDEX[day.dayOfWeek])] = day.intervals.map((interval) => ({
        open: interval.startTime,
        close: interval.endTime,
      }));
    }
  }
  return { timezone, days };
}

async function synchronizeDepartmentSchedule(
  tx: DepartmentTx,
  departmentId: string,
  schedule: WeeklyScheduleSeed[],
): Promise<{ days: number; intervals: number }> {
  await tx.departmentSchedule.createMany({
    data: schedule.map((day) => ({ departmentId, dayOfWeek: day.dayOfWeek, isOpen: day.isOpen })),
    skipDuplicates: true,
  });
  const rows = await tx.departmentSchedule.findMany({
    where: { departmentId, dayOfWeek: { in: schedule.map((day) => day.dayOfWeek) } },
    select: { id: true, dayOfWeek: true, isOpen: true },
  });
  const schedules = new Map(rows.map((row) => [row.dayOfWeek, row]));
  let intervalCount = 0;
  for (const day of schedule) {
    const row = schedules.get(day.dayOfWeek);
    if (!row) throw new Error(`No se creó el horario ${day.dayOfWeek}.`);
    if (row.isOpen !== day.isOpen) {
      await tx.departmentSchedule.update({ where: { id: row.id }, data: { isOpen: day.isOpen } });
    }
    await synchronizeIntervals(tx, 'schedule', row.id, day.intervals);
    intervalCount += day.intervals.length;
  }
  await tx.departmentSchedule.deleteMany({
    where: { departmentId, dayOfWeek: { notIn: schedule.map((day) => day.dayOfWeek) } },
  });
  return { days: schedule.length, intervals: intervalCount };
}

async function synchronizeIntervals(
  tx: DepartmentTx,
  kind: 'schedule' | 'exception',
  parentId: string,
  intervals: TimeIntervalSeed[],
): Promise<void> {
  const existing =
    kind === 'schedule'
      ? await tx.departmentScheduleInterval.findMany({
          where: { scheduleId: parentId },
          select: { id: true, startTime: true, endTime: true, sortOrder: true },
        })
      : await tx.departmentExceptionInterval.findMany({
          where: { exceptionId: parentId },
          select: { id: true, startTime: true, endTime: true, sortOrder: true },
        });
  const key = (startTime: string, endTime: string) => `${startTime}|${endTime}`;
  const existingByRange = new Map(existing.map((row) => [key(row.startTime, row.endTime), row]));
  const wanted = new Set(intervals.map((row) => key(row.startTime, row.endTime)));
  const obsoleteIds = existing
    .filter((row) => !wanted.has(key(row.startTime, row.endTime)))
    .map((row) => row.id);
  if (obsoleteIds.length) {
    if (kind === 'schedule')
      await tx.departmentScheduleInterval.deleteMany({ where: { id: { in: obsoleteIds } } });
    else await tx.departmentExceptionInterval.deleteMany({ where: { id: { in: obsoleteIds } } });
  }
  for (const [sortOrder, interval] of intervals.entries()) {
    const row = existingByRange.get(key(interval.startTime, interval.endTime));
    if (kind === 'schedule') {
      if (row && row.sortOrder !== sortOrder)
        await tx.departmentScheduleInterval.update({ where: { id: row.id }, data: { sortOrder } });
      else if (!row)
        await tx.departmentScheduleInterval.create({
          data: { scheduleId: parentId, ...interval, sortOrder },
        });
    } else {
      if (row && row.sortOrder !== sortOrder)
        await tx.departmentExceptionInterval.update({ where: { id: row.id }, data: { sortOrder } });
      else if (!row)
        await tx.departmentExceptionInterval.create({
          data: { exceptionId: parentId, ...interval, sortOrder },
        });
    }
  }
}

function exceptionKey(
  exception: Pick<ScheduleExceptionSeed, 'type' | 'startDate' | 'endDate' | 'reason'>,
): string {
  return [exception.type, exception.startDate, exception.endDate, exception.reason ?? ''].join('|');
}

async function synchronizeDepartmentExceptions(
  tx: DepartmentTx,
  departmentId: string,
  exceptions: ScheduleExceptionSeed[],
): Promise<{ created: number; updated: number }> {
  if (exceptions.length === 0) return { created: 0, updated: 0 };
  const existingRows = await tx.departmentScheduleException.findMany({
    where: {
      departmentId,
      OR: exceptions.map((exception) => ({
        type: exception.type,
        startDate: createUtcDate(exception.startDate),
        endDate: createUtcDate(exception.endDate),
        reason: exception.reason ?? null,
      })),
    },
    select: { id: true, type: true, startDate: true, endDate: true, reason: true },
  });
  const existingByKey = new Map(
    existingRows.map((row) => [
      exceptionKey({
        type: row.type,
        startDate: row.startDate?.toISOString().slice(0, 10) ?? '',
        endDate: row.endDate?.toISOString().slice(0, 10) ?? '',
        reason: row.reason ?? undefined,
      }),
      row.id,
    ]),
  );
  const synchronized: Array<{ id: string; exception: ScheduleExceptionSeed }> = [];
  let created = 0;
  for (const exception of exceptions) {
    const startDate = createUtcDate(exception.startDate);
    const endDate = createUtcDate(exception.endDate);
    const existingId = existingByKey.get(exceptionKey(exception));
    const row = existingId
      ? { id: existingId }
      : await tx.departmentScheduleException.create({
          data: {
            departmentId,
            type: exception.type,
            startDate,
            endDate,
            reason: exception.reason,
          },
          select: { id: true },
        });
    if (!existingId) created += 1;
    synchronized.push({ id: row.id, exception });
  }
  for (const { id, exception } of synchronized)
    await synchronizeIntervals(tx, 'exception', id, exception.intervals);
  return { created, updated: exceptions.length - created };
}

async function seedDepartment(
  prisma: SeedPrisma,
  tenantId: string,
  data: DepartmentSeed,
  timezone: string,
): Promise<SeedDepartmentResult> {
  const existing = await prisma.department.findUnique({
    where: { tenantId_slug: { tenantId, slug: data.slug } },
    select: {
      id: true,
      name: true,
      description: true,
      serviceHours: true,
      serviceSchedule: true,
      keywords: true,
      isActive: true,
    },
  });
  const desiredSchedule = scheduleToLegacyJson(data.schedule, timezone);
  const isCurrent =
    existing?.name === data.name &&
    existing.description === data.description &&
    existing.serviceHours === data.serviceHours &&
    isDeepStrictEqual(existing.serviceSchedule, desiredSchedule) &&
    isDeepStrictEqual(existing.keywords, data.keywords) &&
    existing.isActive === data.isActive;
  const values = {
    slug: data.slug,
    name: data.name,
    description: data.description,
    serviceHours: data.serviceHours,
    serviceSchedule: desiredSchedule,
    keywords: data.keywords,
    isActive: data.isActive,
  };
  const department = isCurrent
    ? existing
    : await prisma.department.upsert({
        where: { tenantId_slug: { tenantId, slug: data.slug } },
        update: values,
        create: { ...values, tenantId },
        select: { id: true },
      });
  if (!department) throw new Error(`No se pudo crear el departamento ${data.slug}.`);
  const schedule = await prisma.$transaction(
    (tx) => synchronizeDepartmentSchedule(tx, department.id, data.schedule),
    SEED_TRANSACTION_OPTIONS,
  );
  const configuredExceptions = getScheduleExceptions(data);
  const exceptions =
    configuredExceptions.length === 0
      ? { created: 0, updated: 0 }
      : await prisma.$transaction(
          (tx) => synchronizeDepartmentExceptions(tx, department.id, configuredExceptions),
          SEED_TRANSACTION_OPTIONS,
        );
  return {
    created: existing === null,
    scheduleDays: schedule.days,
    scheduleIntervals: schedule.intervals,
    exceptionsCreated: exceptions.created,
    exceptionsUpdated: exceptions.updated,
  };
}

export async function seedDepartments(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  await runWithTenant(tenant.id, async () => {
    console.log(`🌱 Seeding departments for tenant ${tenant.slug}...`);
    validateDepartmentsSeed(DEPARTMENTS);
    let created = 0;
    let updated = 0;
    let scheduleDays = 0;
    let scheduleIntervals = 0;
    let exceptionsCreated = 0;
    let exceptionsUpdated = 0;
    const timezone = resolveTimeZone(tenant.timezone);
    for (const department of DEPARTMENTS) {
      const result = await seedDepartment(prisma, tenant.id, department, timezone);
      if (result.created) created += 1;
      else updated += 1;
      scheduleDays += result.scheduleDays;
      scheduleIntervals += result.scheduleIntervals;
      exceptionsCreated += result.exceptionsCreated;
      exceptionsUpdated += result.exceptionsUpdated;
      console.log(
        `✓ Department ${result.created ? 'created' : 'updated'}: ${department.name}; schedule days=${result.scheduleDays}, intervals=${result.scheduleIntervals}, exceptions created=${result.exceptionsCreated}, updated=${result.exceptionsUpdated}`,
      );
    }
    console.log(
      `✅ Departments seed completed: ${DEPARTMENTS.length} processed (${created} created, ${updated} updated, ${scheduleDays} days, ${scheduleIntervals} intervals, ${exceptionsCreated} exceptions created, ${exceptionsUpdated} exceptions updated).`,
    );
  });
}
