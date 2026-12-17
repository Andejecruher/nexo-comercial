'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useShallow } from 'zustand/shallow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  countUnreadTenantNotifications,
  listTenantNotifications,
  markAllTenantNotificationsRead,
  markTenantNotificationRead,
  shouldLoadTenantNotifications,
} from '@/lib/shared/tenant-notifications-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function TenantNotificationsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const notifications = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listTenantNotifications(tenantId, { limit: 20, ...(cursor ? { cursor } : {}) }, signal),
    [cursor],
  );
  const unread = useTenantFetch(gate, (tenantId, signal) =>
    countUnreadTenantNotifications(tenantId, signal),
  );

  const refresh = () => {
    notifications.reload();
    unread.reload();
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Notificaciones</h1>
          <p className="text-sm text-muted-foreground">
            Alertas de tickets de la empresa seleccionada.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {unread.data !== undefined ? <Badge>{unread.data} sin leer</Badge> : null}
          <Button
            variant="outline"
            onClick={async () => {
              if (!gate.tenantId) return;
              try {
                await markAllTenantNotificationsRead(gate.tenantId);
                toast.success('Todas marcadas como leídas');
                refresh();
              } catch (error) {
                toast.error(error instanceof Error ? error.message : 'No se pudo actualizar.');
              }
            }}
          >
            Marcar todas como leídas
          </Button>
        </div>
      </div>

      {notifications.loading ? (
        <div className="space-y-2" aria-label="Cargando notificaciones">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : notifications.error ? (
        <TenantErrorState message={notifications.error} onRetry={refresh} />
      ) : (notifications.data?.data.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin notificaciones"
          description="No tenés notificaciones en esta empresa."
        />
      ) : (
        <ul className="divide-y rounded-lg border">
          {(notifications.data?.data ?? []).map((notification) => (
            <li
              key={notification.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {notification.type}
                  {notification.priority ? (
                    <Badge variant="outline" className="ml-2">
                      {notification.priority}
                    </Badge>
                  ) : null}
                  {!notification.readAt ? <Badge className="ml-2">Nueva</Badge> : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {new Date(notification.occurredAt).toLocaleString()}
                  {notification.departmentSlug ? ` · ${notification.departmentSlug}` : ''}
                </p>
              </div>
              <div className="flex gap-2">
                {notification.ticketId ? (
                  <Link
                    href={`/admin/tickets/${notification.ticketId}`}
                    className="text-sm font-medium underline-offset-2 hover:underline"
                  >
                    Ver ticket
                  </Link>
                ) : null}
                {!notification.readAt ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      if (!gate.tenantId) return;
                      try {
                        await markTenantNotificationRead(gate.tenantId, notification.id);
                        refresh();
                      } catch (error) {
                        toast.error(
                          error instanceof Error ? error.message : 'No se pudo marcar como leída.',
                        );
                      }
                    }}
                  >
                    Marcar como leída
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {notifications.data?.meta.hasNextPage && notifications.data.meta.nextCursor ? (
        <Button variant="outline" onClick={() => setCursor(notifications.data!.meta.nextCursor!)}>
          Cargar más
        </Button>
      ) : null}
    </div>
  );
}

export function TenantNotificationsView() {
  const workspace = useTenantWorkspaceStore(
    useShallow((s) => ({ permissions: s.permissions, capabilities: s.capabilities })),
  );
  return (
    <TenantModuleGate
      moduleLabel="Notificaciones"
      capabilityEnabled={workspace.capabilities.tickets === true}
      canRead={shouldLoadTenantNotifications(workspace)}
    >
      <TenantNotificationsInner />
    </TenantModuleGate>
  );
}
