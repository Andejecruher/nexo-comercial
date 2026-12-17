'use client';

import { useState } from 'react';
import { AlertTriangle, ShieldOff } from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import { listProviderCredentials } from '@/lib/platform/platform-admin-api';
import { PaginationControls } from '@/components/platform/tenant-admin-sections';
import { TenantSelector } from '@/components/platform/tenant-selector';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const PAGE_SIZE = 25;

export default function PlatformProvidersPage() {
  const [tenantId, setTenantId] = useState<string | undefined>(undefined);
  const [providerId, setProviderId] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, loading, error, reload } = usePlatformResource(
    (signal) =>
      listProviderCredentials({
        ...(tenantId ? { tenantId } : {}),
        ...(providerId.trim() ? { providerId: providerId.trim() } : {}),
        limit: PAGE_SIZE,
        offset,
        signal,
      }),
    [tenantId, providerId, offset],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Proveedores</h1>
        <p className="text-sm text-muted-foreground">
          Solo metadata de credenciales configuradas. Nunca se muestran valores secretos ni
          referencias a secretos, y ningún proveedor real se habilita desde esta pantalla.
        </p>
      </div>

      <Alert>
        <ShieldOff />
        <AlertTitle>Modo solo lectura</AlertTitle>
        <AlertDescription>
          Los gates globales de proveedores externos permanecen default-off. Esta vista no contacta
          proveedores ni Secret Manager.
        </AlertDescription>
      </Alert>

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
          aria-label="Filtrar por proveedor"
          placeholder="Proveedor (ej. openai)"
          className="w-56"
          value={providerId}
          onChange={(event) => {
            setProviderId(event.target.value);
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
          <AlertTitle>No se pudieron cargar los proveedores</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Credenciales configuradas (metadata)</CardTitle>
          <CardDescription>
            Proveedor, owner, propósito, tipo, revisión y estado de la última versión registrada.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && <Skeleton className="h-32 w-full" />}
          {!loading && data?.credentials.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Sin credenciales registradas para el filtro elegido.
            </p>
          )}
          {data && data.credentials.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="py-2 pr-3">Proveedor</th>
                    <th className="py-2 pr-3">Owner</th>
                    <th className="py-2 pr-3">Propósito</th>
                    <th className="py-2 pr-3">Tipo</th>
                    <th className="py-2 pr-3">Revisión</th>
                    <th className="py-2 pr-3">Última versión</th>
                    <th className="py-2 pr-3">Creada</th>
                    <th className="py-2 pr-3">Actualizada</th>
                  </tr>
                </thead>
                <tbody>
                  {data.credentials.map((credential) => (
                    <tr key={credential.id} className="border-b last:border-0">
                      <td className="py-2 pr-3">
                        <code>{credential.providerId}</code>
                      </td>
                      <td className="py-2 pr-3">
                        {credential.ownerScope}
                        {credential.tenantId ? ` · empresa` : ''}
                      </td>
                      <td className="py-2 pr-3">{credential.purpose}</td>
                      <td className="py-2 pr-3">{credential.credentialKind}</td>
                      <td className="py-2 pr-3">{credential.revision}</td>
                      <td className="py-2 pr-3">
                        {credential.latestVersion ? (
                          <Badge
                            variant={
                              credential.latestVersion.state === 'active' ? 'default' : 'secondary'
                            }
                          >
                            v{credential.latestVersion.version} · {credential.latestVersion.state}
                          </Badge>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {new Date(credential.createdAt).toLocaleDateString()}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {new Date(credential.updatedAt).toLocaleDateString()}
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
