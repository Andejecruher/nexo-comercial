'use client';

import Link from 'next/link';
import { AlertTriangle, Building2, CheckCircle2, Clock, PauseCircle } from 'lucide-react';
import { usePlatformTenants } from '@/hooks/platform/use-platform-tenants';
import { TenantStatusBadge } from '@/components/platform/tenant-status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export default function PlatformDashboardPage() {
  const { tenants, meta, loading, error, reload } = usePlatformTenants({ limit: 100 });

  const counts = tenants.reduce(
    (accumulator, tenant) => {
      accumulator[tenant.status] += 1;
      return accumulator;
    },
    { pending: 0, active: 0, inactive: 0, suspended: 0 },
  );

  const cards = [
    { label: 'Empresas', value: tenants.length, icon: Building2 },
    { label: 'Activas', value: counts.active, icon: CheckCircle2 },
    { label: 'Pendientes', value: counts.pending, icon: Clock },
    { label: 'Suspendidas', value: counts.suspended, icon: PauseCircle },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Administración de plataforma</h1>
          <p className="text-sm text-muted-foreground">
            Estado real de las empresas registradas en esta instalación.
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

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
                  <p className="text-3xl font-bold">{card.value}</p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Empresas recientes</CardTitle>
          <CardDescription>
            Datos obtenidos de <code>/api/v1/tenants</code>. La autorización la aplica el backend.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {loading &&
            Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}

          {!loading && tenants.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Todavía no hay empresas registradas en esta instalación.
            </p>
          )}

          {!loading &&
            tenants.slice(0, 6).map((tenant) => (
              <Link
                key={tenant.id}
                href={`/platform/tenants/${tenant.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors hover:bg-accent/50"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{tenant.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{tenant.slug}</p>
                </div>
                <TenantStatusBadge status={tenant.status} />
              </Link>
            ))}

          {!loading && meta?.hasNextPage && (
            <p className="text-xs text-muted-foreground">
              Hay más empresas de las que se muestran. Abrí la lista completa para filtrarlas.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
