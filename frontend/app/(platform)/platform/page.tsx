'use client';

import Link from 'next/link';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Gauge,
  PauseCircle,
  Users,
} from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import { getPlatformSummary } from '@/lib/platform/platform-admin-api';
import { TenantStatusBadge } from '@/components/platform/tenant-status-badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export default function PlatformDashboardPage() {
  const { data, loading, error, reload } = usePlatformResource(
    (signal) => getPlatformSummary(signal),
    [],
  );

  const cards = [
    { label: 'Empresas', value: data?.tenants.total, icon: Building2 },
    { label: 'Activas', value: data?.tenants.active, icon: CheckCircle2 },
    { label: 'Pendientes', value: data?.tenants.pending, icon: Clock },
    { label: 'Suspendidas', value: data?.tenants.suspended, icon: PauseCircle },
    { label: 'Usuarios registrados', value: data?.users, icon: Users },
    { label: 'Membresías activas', value: data?.activeMemberships, icon: CheckCircle2 },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Administración de plataforma</h1>
          <p className="text-sm text-muted-foreground">
            Agregados persistidos de empresas, usuarios, membresías, capacidades y consumo de esta
            instalación.
          </p>
        </div>
        <Button asChild>
          <Link href="/platform/tenants">Ver empresas</Link>
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>No se pudo cargar el resumen</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={reload}>
              Reintentar
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {data && data.incidents.suspendedTenants > 0 && (
        <Alert>
          <AlertTriangle />
          <AlertTitle>Empresas suspendidas</AlertTitle>
          <AlertDescription>
            Hay {data.incidents.suspendedTenants} empresa(s) suspendida(s). Sus operaciones privadas
            están bloqueadas por la política vigente.{' '}
            <Link className="underline" href="/platform/tenants">
              Revisarlas
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.label}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {card.label}
                </CardTitle>
                <Icon className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                {loading ? (
                  <Skeleton className="h-8 w-16" />
                ) : (
                  <p className="text-3xl font-bold">{card.value ?? '—'}</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Distribución de capacidades</CardTitle>
            <CardDescription>
              Empresas con cada capacidad habilitada (filas de tenant, sin aplicar gates globales).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {loading && <Skeleton className="h-24 w-full" />}
            {!loading && (data?.capabilities.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">
                Ninguna capacidad habilitada en empresas registradas.
              </p>
            )}
            {data?.capabilities.map((row) => (
              <div key={row.capability} className="flex items-center justify-between text-sm">
                <code>{row.capability}</code>
                <span>{row.enabledTenants} empresa(s)</span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Gauge className="h-4 w-4" /> Consumo agregado por unidad
            </CardTitle>
            <CardDescription>
              Sumas separadas por unidad; nunca se mezclan tokens, páginas ni solicitudes.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {loading && <Skeleton className="h-24 w-full" />}
            {!loading && (data?.usageByUnit.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">Sin consumo registrado todavía.</p>
            )}
            {data?.usageByUnit.map((row) => (
              <div key={row.unit} className="flex flex-wrap items-center gap-2 text-sm">
                <code className="min-w-40">{row.unit}</code>
                <span>consumido {row.consumed}</span>
                <span className="text-muted-foreground">reservado {row.reserved}</span>
                <span className="text-muted-foreground">incierto {row.uncertain}</span>
                <span className="text-muted-foreground">overage {row.overage}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Empresas recientes</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {loading &&
              Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            {!loading && (data?.recentTenants.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">Todavía no hay empresas registradas.</p>
            )}
            {data?.recentTenants.map((tenant) => (
              <Link
                key={tenant.id}
                href={`/platform/tenants/${tenant.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors hover:bg-accent/50"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{tenant.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {tenant.slug} · {new Date(tenant.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <TenantStatusBadge
                  status={tenant.status as 'pending' | 'active' | 'inactive' | 'suspended'}
                />
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Actividad administrativa reciente</CardTitle>
            <CardDescription>
              Últimos eventos de auditoría (sin datos personales innecesarios).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {loading && <Skeleton className="h-24 w-full" />}
            {!loading && (data?.recentAudit.length ?? 0) === 0 && (
              <p className="text-sm text-muted-foreground">
                Sin actividad administrativa registrada.
              </p>
            )}
            {data?.recentAudit.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <code>{entry.action}</code>
                <span className="text-xs text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
            <Button asChild variant="outline" size="sm">
              <Link href="/platform/auditoria">Ver auditoría completa</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
