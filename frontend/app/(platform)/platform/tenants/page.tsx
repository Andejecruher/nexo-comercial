'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, Search } from 'lucide-react';
import { usePlatformTenants } from '@/hooks/platform/use-platform-tenants';
import { TenantStatusBadge } from '@/components/platform/tenant-status-badge';
import { TENANT_STATUSES, type TenantStatus } from '@/lib/platform/tenant-management-api';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

export default function PlatformTenantsPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<TenantStatus | 'all'>('all');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { tenants, meta, loading, error, reload } = usePlatformTenants({
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(status === 'all' ? {} : { status }),
    ...(cursor ? { cursor } : {}),
  });
  const resetPage = () => setCursors([]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Empresas</h1>
        <p className="text-sm text-muted-foreground">
          Listado autorizado de tenants. Abrí una empresa para revisar su estado y capacidades.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Buscar empresa"
            placeholder="Buscar por nombre o slug"
            className="pl-9"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetPage();
            }}
          />
        </div>
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value as TenantStatus | 'all');
            resetPage();
          }}
        >
          <SelectTrigger className="w-full sm:w-52" aria-label="Filtrar por estado">
            <SelectValue placeholder="Estado" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los estados</SelectItem>
            {TENANT_STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={reload} disabled={loading}>
          Actualizar
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>No se pudieron cargar las empresas</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="p-0">
          {loading && (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-14 w-full" />
              ))}
            </div>
          )}

          {!loading && tenants.length === 0 && (
            <div className="p-10 text-center text-sm text-muted-foreground">
              No hay empresas que coincidan con el filtro.
            </div>
          )}

          {!loading && tenants.length > 0 && (
            <ul className="divide-y">
              {tenants.map((tenant) => (
                <li key={tenant.id}>
                  <Link
                    href={`/platform/tenants/${tenant.id}`}
                    className="flex items-center justify-between gap-4 p-4 transition-colors hover:bg-accent/50"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{tenant.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {tenant.slug} · alta {new Date(tenant.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                    <TenantStatusBadge status={tenant.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {meta && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>
            {meta.count} empresa(s) en esta página · página {cursors.length + 1}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={cursors.length === 0}
            onClick={() => setCursors((prev) => prev.slice(0, -1))}
          >
            Anterior
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!meta.hasNextPage || !meta.nextCursor}
            onClick={() => meta.nextCursor && setCursors((prev) => [...prev, meta.nextCursor!])}
          >
            Siguiente
          </Button>
        </div>
      )}
    </div>
  );
}
