'use client';

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import { listUsage } from '@/lib/platform/platform-admin-api';
import { PaginationControls, UsagePeriodsTable } from '@/components/platform/tenant-admin-sections';
import { TenantSelector } from '@/components/platform/tenant-selector';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const PAGE_SIZE = 25;

export default function PlatformUsagePage() {
  const [tenantId, setTenantId] = useState<string | undefined>(undefined);
  const [operation, setOperation] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, loading, error, reload } = usePlatformResource(
    (signal) =>
      listUsage({
        ...(tenantId ? { tenantId } : {}),
        ...(operation.trim() ? { operation: operation.trim() } : {}),
        limit: PAGE_SIZE,
        offset,
        signal,
      }),
    [tenantId, operation, offset],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Consumo</h1>
        <p className="text-sm text-muted-foreground">
          Periodos de presupuesto operativo persistidos. No es una factura: no hay precios ni
          importes monetarios.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <TenantSelector
          includeAll
          value={tenantId}
          onChange={(next) => {
            setTenantId(next);
            setOffset(0);
          }}
          label="Todas las empresas"
        />
        <Input
          aria-label="Filtrar por operación"
          placeholder="Operación (ej. ai.generate)"
          className="w-64"
          value={operation}
          onChange={(event) => {
            setOperation(event.target.value);
            setOffset(0);
          }}
        />
        <Button variant="outline" onClick={reload} disabled={loading}>
          Actualizar
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>No se pudo cargar el consumo</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Periodos de consumo</CardTitle>
          <CardDescription>
            Reservado, consumido, incierto y overage por operación y unidad.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && <Skeleton className="h-32 w-full" />}
          {!loading && data?.periods.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Sin periodos de consumo para el filtro elegido.
            </p>
          )}
          {data && data.periods.length > 0 && <UsagePeriodsTable periods={data.periods} />}
        </CardContent>
      </Card>

      {data && (
        <PaginationControls
          offset={offset}
          limit={PAGE_SIZE}
          total={data.total}
          onPage={setOffset}
        />
      )}
    </div>
  );
}
