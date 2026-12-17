'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import { listAuditLogs } from '@/lib/platform/platform-admin-api';
import { PaginationControls } from '@/components/platform/tenant-admin-sections';
import { TenantSelector } from '@/components/platform/tenant-selector';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const PAGE_SIZE = 50;

function AuditPageInner() {
  const searchParams = useSearchParams();
  const [tenantId, setTenantId] = useState<string | undefined>(
    searchParams.get('tenantId') ?? undefined,
  );
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, loading, error, reload } = usePlatformResource(
    (signal) =>
      listAuditLogs({
        ...(tenantId ? { tenantId } : {}),
        ...(action.trim() ? { action: action.trim() } : {}),
        ...(targetType.trim() ? { targetType: targetType.trim() } : {}),
        limit: PAGE_SIZE,
        offset,
        signal,
      }),
    [tenantId, action, targetType, offset],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Auditoría de plataforma</h1>
        <p className="text-sm text-muted-foreground">
          Registro append-only de acciones administrativas. Sin edición ni eliminación desde esta
          interfaz; los secretos y datos personales innecesarios se omiten.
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
          aria-label="Filtrar por acción"
          placeholder="Acción (ej. tenant.status)"
          className="w-56"
          value={action}
          onChange={(event) => {
            setAction(event.target.value);
            setOffset(0);
          }}
        />
        <Input
          aria-label="Filtrar por tipo de recurso"
          placeholder="Tipo de recurso (ej. Tenant)"
          className="w-56"
          value={targetType}
          onChange={(event) => {
            setTargetType(event.target.value);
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
          <AlertTitle>No se pudo cargar la auditoría</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Eventos</CardTitle>
          <CardDescription>
            El correlation ID se muestra cuando el evento lo registró en sus metadatos.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && <Skeleton className="h-40 w-full" />}
          {!loading && data?.entries.length === 0 && (
            <p className="text-sm text-muted-foreground">Sin eventos para el filtro elegido.</p>
          )}
          {data && data.entries.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="py-2 pr-3">Fecha</th>
                    <th className="py-2 pr-3">Acción</th>
                    <th className="py-2 pr-3">Recurso</th>
                    <th className="py-2 pr-3">Actor</th>
                    <th className="py-2 pr-3">Correlation ID</th>
                    <th className="py-2 pr-3">Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((entry) => (
                    <tr key={entry.id} className="border-b align-top last:border-0">
                      <td className="whitespace-nowrap py-2 pr-3 text-xs">
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3">
                        <code>{entry.action}</code>
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {entry.targetType}
                        {entry.targetId ? ` · ${entry.targetId}` : ''}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {entry.actor?.email ?? entry.actorId ?? 'sistema'}
                      </td>
                      <td className="py-2 pr-3 text-xs">{entry.correlationId ?? '—'}</td>
                      <td className="max-w-md py-2 pr-3 text-xs">
                        <code className="whitespace-pre-wrap break-all">
                          {JSON.stringify(entry.metadata)}
                        </code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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

export default function PlatformAuditPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <AuditPageInner />
    </Suspense>
  );
}
