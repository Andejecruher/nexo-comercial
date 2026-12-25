import type { DepartmentDayOfWeek, Prisma } from '@prisma/client';

export const COMMERCIAL_WEEK_DAYS = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
] as const satisfies readonly DepartmentDayOfWeek[];

export type CommercialScheduleDay = {
  dayOfWeek: DepartmentDayOfWeek;
  isOpen: boolean;
  intervals: Array<{ startTime: string; endTime: string }>;
};

export type CommercialDepartment = {
  slug: string;
  name: string;
  description: string;
  serviceHours: string;
  isActive: boolean;
  keywords: string[];
  schedule: CommercialScheduleDay[];
};

const weekdaySchedule: CommercialScheduleDay[] = COMMERCIAL_WEEK_DAYS.map((dayOfWeek, index) => ({
  dayOfWeek,
  isOpen: index < 5,
  intervals: index < 5 ? [{ startTime: '09:00', endTime: '18:00' }] : [],
}));

const commercialHours = {
  isActive: true,
  serviceHours: 'Lunes a viernes de 9:00 a 18:00 hrs',
  schedule: weekdaySchedule,
};

export const COMMERCIAL_DEPARTMENTS: CommercialDepartment[] = [
  {
    ...commercialHours,
    slug: 'ventas',
    name: 'Ventas y Pedidos',
    description: 'Atención comercial: productos, precios, promociones, pedidos y seguimiento de envíos.',
    keywords: [
      'precio', 'precios', 'catalogo', 'catálogo', 'productos', 'servicios', 'disponibilidad',
      'stock', 'promo', 'promocion', 'promoción', 'descuento', 'carrito', 'agregar', 'quitar',
      'comprar', 'pedido', 'ordenar', 'cotizar', 'cotizacion', 'cotización', 'total', 'pagar',
      'pago', 'transferencia', 'efectivo', 'folio', 'estatus', 'rastreo', 'envio', 'envío',
      'cuando llega', 'donde viene',
    ],
  },
  {
    ...commercialHours,
    slug: 'atencion-clientes',
    name: 'Atención a Clientes',
    description: 'Consultas generales, registro de datos de contacto, garantías y reportes de incidencias.',
    keywords: [
      'consulta', 'duda', 'asesor', 'humano', 'persona', 'agente', 'registro', 'registrarme',
      'ingresar', 'inscribirme', 'direccion', 'dirección', 'colonia', 'codigo postal',
      'garantia', 'garantía', 'devolucion', 'devolución', 'dañado', 'roto', 'incompleto',
      'queja', 'reclamo', 'problema', 'incidencia',
    ],
  },
  {
    ...commercialHours,
    slug: 'alianzas',
    name: 'Alianzas Comerciales',
    description: 'Alianzas, convenios, distribución, mayoreo y oportunidades de colaboración comercial.',
    keywords: [
      'alianza', 'alianzas', 'convenio', 'colaboracion', 'colaboración', 'distribuidor',
      'distribucion', 'distribución', 'mayoreo', 'mayorista', 'socio', 'negocio entre empresas',
      'representante', 'revender', 'oportunidad comercial',
    ],
  },
];

export function commercialScheduleToLegacyJson(
  schedule: CommercialScheduleDay[],
  timezone: string,
): Prisma.InputJsonValue {
  const days: Record<string, Array<{ open: string; close: string }>> = {};
  for (const day of schedule) {
    if (day.isOpen) {
      const index = (COMMERCIAL_WEEK_DAYS.indexOf(day.dayOfWeek) + 1) % 7;
      days[String(index)] = day.intervals.map(({ startTime, endTime }) => ({
        open: startTime,
        close: endTime,
      }));
    }
  }
  return { timezone, days };
}
