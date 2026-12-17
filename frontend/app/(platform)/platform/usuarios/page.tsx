'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, Search } from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import { listPlatformUsers } from '@/lib/platform/platform-admin-api';
import { PaginationControls } from '@/components/platform/tenant-admin-sections';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const PAGE_SIZE = 25;

export default function PlatformUsersPage() {
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, loading, error, reload } = usePlatformResource(
    (signal) =>
      listPlatformUsers({
        ...(search.trim() ? { search: search.trim() } : {}),
        limit: PAGE_SIZE,
        offset,
        signal,
      }),
    [search, offset],
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Usuarios y membresías</h1>
        <p className="text-sm text-muted-foreground">
          Cuentas globales con sus membresías por empresa. La gestión de membresías y roles se hace
          desde el detalle de cada empresa.
        </p>
      </div>

      <div className="flex gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Buscar usuario"
            placeholder="Buscar por correo o nombre"
            className="pl-9"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
        </div>
        <Button variant="outline" onClick={reload} disabled={loading}>
          Actualizar
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>No se pudieron cargar los usuarios</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="space-y-2 p-4">
          {loading &&
            Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
          {!loading && data?.users.length === 0 && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Sin usuarios que coincidan con la búsqueda.
            </p>
          )}
          {data?.users.map((user) => (
            <div key={user.id} className="rounded-xl border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold">{user.fullName ?? user.email}</p>
                <span className="text-xs text-muted-foreground">{user.email}</span>
                <Badge variant={user.isActive ? 'default' : 'secondary'}>
                  {user.isActive ? 'cuenta activa' : 'pendiente'}
                </Badge>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {user.memberships.map((membership) => (
                  <Link key={membership.id} href={`/platform/tenants/${membership.tenantId}`}>
                    <Badge variant="outline">
                      {membership.tenantSlug} · {membership.status}
                      {membership.roles.length
                        ? ` · ${membership.roles.map((r) => r.slug).join(', ')}`
                        : ''}
                    </Badge>
                  </Link>
                ))}
                {user.memberships.length === 0 && (
                  <span className="text-xs text-muted-foreground">Sin membresías</span>
                )}
              </div>
            </div>
          ))}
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
