'use client';

import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { canReadCrm, isCrmAvailable, listCrmContacts } from '@/lib/shared/tenant-crm-api';
import {
  canReadCampaigns,
  isCampaignsAvailable,
  listTenantCampaigns,
} from '@/lib/shared/tenant-campaigns-api';
import {
  countUnreadTenantNotifications,
  shouldLoadTenantNotifications,
} from '@/lib/shared/tenant-notifications-api';
import {
  canReadMessaging,
  isMessagingReadable,
  listTenantConversations,
} from '@/lib/shared/tenant-messaging-api';
import {
  canReadTickets,
  isTicketsAvailable,
  listTenantTickets,
} from '@/lib/shared/tenant-tickets-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantModuleGate } from './tenant-module-gate';

function SummaryCard({
  title,
  value,
  hint,
  href,
  loading,
}: {
  title: string;
  value: string;
  hint: string;
  href: string;
  loading?: boolean;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-8 w-20" />
        ) : (
          <p className="text-2xl font-semibold">{value}</p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
        <Link
          href={href}
          className="mt-3 inline-block text-sm font-medium underline-offset-2 hover:underline"
        >
          Abrir sección
        </Link>
      </CardContent>
    </Card>
  );
}

function TenantDashboardInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const tenantName = useTenantWorkspaceStore(
    (s) => s.tenants.find((t) => t.id === s.tenantId)?.name,
  );
  const tenantSlug = useTenantWorkspaceStore((s) => s.tenantSlug);
  const tenantStatus = useTenantWorkspaceStore((s) => s.tenantStatus);
  const branding = useTenantWorkspaceStore((s) => s.branding);
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  const workspace = { permissions, capabilities };

  const crmEnabled = isCrmAvailable(capabilities) && canReadCrm(workspace);
  const ticketsEnabled = isTicketsAvailable(capabilities) && canReadTickets(workspace);
  const campaignsEnabled = isCampaignsAvailable(capabilities) && canReadCampaigns(workspace);
  const messagingEnabled = isMessagingReadable(capabilities) && canReadMessaging(workspace);
  const notificationsEnabled = shouldLoadTenantNotifications(workspace);

  const contacts = useTenantFetch(
    gate,
    (tenantId, signal) =>
      crmEnabled
        ? listCrmContacts(tenantId, { limit: 1 }, signal)
        : Promise.reject(new Error('disabled')),
    [crmEnabled],
  );
  const tickets = useTenantFetch(
    gate,
    (tenantId, signal) =>
      ticketsEnabled
        ? listTenantTickets(tenantId, { limit: 1 }, signal)
        : Promise.reject(new Error('disabled')),
    [ticketsEnabled],
  );
  const campaigns = useTenantFetch(
    gate,
    (tenantId, signal) =>
      campaignsEnabled
        ? listTenantCampaigns(tenantId, { page: 1 }, signal)
        : Promise.reject(new Error('disabled')),
    [campaignsEnabled],
  );
  const conversations = useTenantFetch(
    gate,
    (tenantId, signal) =>
      messagingEnabled
        ? listTenantConversations(tenantId, { limit: 20 }, signal)
        : Promise.reject(new Error('disabled')),
    [messagingEnabled],
  );
  const unread = useTenantFetch(
    gate,
    (tenantId, signal) =>
      notificationsEnabled
        ? countUnreadTenantNotifications(tenantId, signal)
        : Promise.reject(new Error('disabled')),
    [notificationsEnabled],
  );

  const moduleRows: Array<{ label: string; enabled: boolean; href: string }> = [
    { label: 'Contactos (CRM)', enabled: crmEnabled, href: '/admin/ciudadanos' },
    { label: 'Conversaciones', enabled: messagingEnabled, href: '/admin/conversaciones' },
    { label: 'Tickets', enabled: ticketsEnabled, href: '/admin/tickets' },
    { label: 'Campañas', enabled: campaignsEnabled, href: '/admin/campanas' },
    { label: 'Notificaciones', enabled: notificationsEnabled, href: '/admin/notificaciones' },
  ];

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">Panel de la empresa</h1>
        <p className="text-sm text-muted-foreground">
          {tenantName ?? tenantSlug ?? 'Empresa seleccionada'}
          {tenantStatus ? ` · estado ${tenantStatus}` : ''}
        </p>
        <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className="inline-block h-3 w-3 rounded-full border"
            style={{ backgroundColor: branding.primaryColor }}
            aria-hidden="true"
          />
          <span>Color institucional {branding.primaryColor}</span>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          title="Contactos"
          value={crmEnabled ? (contacts.error ? '—' : String(contacts.data?.meta.count ?? 0)) : '—'}
          hint={
            crmEnabled
              ? 'Total del CRM de esta empresa.'
              : 'Módulo no habilitado o sin permiso de lectura.'
          }
          href="/admin/ciudadanos"
          loading={crmEnabled && contacts.loading}
        />
        <SummaryCard
          title="Tickets"
          value={
            ticketsEnabled
              ? tickets.error
                ? '—'
                : String(tickets.data?.pagination.totalItems ?? 0)
              : '—'
          }
          hint={
            ticketsEnabled
              ? 'Total de tickets de esta empresa.'
              : 'Módulo no habilitado o sin permiso de lectura.'
          }
          href="/admin/tickets"
          loading={ticketsEnabled && tickets.loading}
        />
        <SummaryCard
          title="Conversaciones visibles"
          value={
            messagingEnabled
              ? conversations.error
                ? '—'
                : String(conversations.data?.items.length ?? 0)
              : '—'
          }
          hint={
            messagingEnabled
              ? 'Conversaciones de la primera página.'
              : 'Módulo no habilitado o sin permiso de lectura.'
          }
          href="/admin/conversaciones"
          loading={messagingEnabled && conversations.loading}
        />
        <SummaryCard
          title="Campañas"
          value={
            campaignsEnabled ? (campaigns.error ? '—' : String(campaigns.data?.total ?? 0)) : '—'
          }
          hint={
            campaignsEnabled
              ? 'Total de campañas de esta empresa.'
              : 'Módulo no habilitado o sin permiso de lectura.'
          }
          href="/admin/campanas"
          loading={campaignsEnabled && campaigns.loading}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Módulos</CardTitle>
            <CardDescription>
              Disponibilidad actual para tu usuario en esta empresa.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {moduleRows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-2 text-sm">
                <span>{row.label}</span>
                {row.enabled ? (
                  <Link href={row.href} className="font-medium underline-offset-2 hover:underline">
                    <Badge>Habilitado</Badge>
                  </Link>
                ) : (
                  <Badge variant="secondary">No disponible</Badge>
                )}
              </div>
            ))}
            <div className="flex items-center justify-between gap-2 text-sm">
              <span>Notificaciones sin leer</span>
              <Badge variant="outline">{notificationsEnabled ? (unread.data ?? '—') : '—'}</Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Accesos rápidos</CardTitle>
            <CardDescription>Operaciones frecuentes del workspace.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {moduleRows
              .filter((row) => row.enabled)
              .map((row) => (
                <Link
                  key={row.href}
                  href={row.href}
                  className="rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
                >
                  {row.label}
                </Link>
              ))}
            {moduleRows.every((row) => !row.enabled) ? (
              <p className="text-sm text-muted-foreground">
                Ningún módulo comercial está habilitado para tu usuario en esta empresa. Verificá
                los permisos o pedí la habilitación a la administración central.
              </p>
            ) : null}
            <p className="w-full text-xs text-muted-foreground">
              El envío de mensajes de WhatsApp requiere además el gate operativo del servidor.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function TenantDashboardView() {
  return (
    <TenantModuleGate moduleLabel="Panel" capabilityEnabled canRead>
      <TenantDashboardInner />
    </TenantModuleGate>
  );
}
