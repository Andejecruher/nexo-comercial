'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';

/**
 * Human labels for the workspace and platform trees. Unknown segments fall
 * back to a readable form of the segment, never to raw route syntax.
 */
const SEGMENT_LABELS: Record<string, string> = {
  admin: 'Panel',
  platform: 'Administración',
  perfil: 'Mi perfil',
  indicadores: 'Indicadores',
  atencion: 'Atención',
  conversaciones: 'Conversaciones',
  list: 'Listado',
  tickets: 'Casos',
  ciudadanos: 'Contactos',
  contactos: 'Contactos',
  campanas: 'Campañas',
  nueva: 'Nueva',
  'mensajes-masivos': 'Mensajes masivos',
  plantillas: 'Plantillas',
  eventos: 'Eventos',
  barrios: 'Territorio',
  departamentos: 'Departamentos',
  etiquetas: 'Etiquetas',
  equipo: 'Equipo',
  notificaciones: 'Notificaciones',
  configuracion: 'Configuración',
  accesos: 'Accesos',
  roles: 'Roles',
  permisos: 'Permisos',
  ai: 'Canales e IA',
  agents: 'Agentes',
  prompts: 'Prompts',
  tools: 'Herramientas',
  topics: 'Tópicos',
  'phone-lines': 'Líneas',
  lines: 'Líneas',
  relationships: 'Relaciones',
  tenants: 'Empresas',
  usuarios: 'Usuarios',
  planes: 'Planes',
  suscripciones: 'Suscripciones',
  capacidades: 'Capacidades',
  consumo: 'Consumo',
  proveedores: 'Proveedores',
  auditoria: 'Auditoría',
  suscripcion: 'Suscripción',
  inventario: 'Inventario',
  catalogo: 'Catálogo',
  documentos: 'Documentos',
  cotizaciones: 'Cotizaciones',
  workflows: 'Workflows',
  denegado: 'Acceso denegado',
};

const DYNAMIC_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function labelFor(segment: string): string {
  if (DYNAMIC_SEGMENT.test(segment)) return 'Detalle';
  return (
    SEGMENT_LABELS[segment] ??
    segment.replace(/-/g, ' ').replace(/^./, (letter) => letter.toUpperCase())
  );
}

export interface BreadcrumbItemModel {
  href: string;
  label: string;
}

/** Pure derivation so it can be tested without rendering. */
export function breadcrumbTrail(pathname: string): BreadcrumbItemModel[] {
  const segments = pathname.split('/').filter(Boolean);
  let href = '';
  return segments.map((segment) => {
    href += `/${segment}`;
    return { href, label: labelFor(segment) };
  });
}

export function WorkspaceBreadcrumbs({ className }: { className?: string }) {
  const pathname = usePathname();
  const items = breadcrumbTrail(pathname);
  if (items.length === 0) return null;

  return (
    <Breadcrumb className={className} aria-label="Ruta de navegación">
      <BreadcrumbList>
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <span key={item.href} className="inline-flex items-center gap-1.5">
              <BreadcrumbItem>
                {isLast ? (
                  <BreadcrumbPage>{item.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link href={item.href}>{item.label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {!isLast && <BreadcrumbSeparator />}
            </span>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
