'use client';

import { KPIGrid, type KPIItem } from '@/components/shared/KPIGrid';
import { CitizenAddressEditor } from '@/components/ciudadanos/CitizenAddressEditor';
import { CitizenCrmPanel } from '@/components/ciudadanos/CitizenCrmPanel';
import { CitizenProfile } from '@/components/ciudadanos/CitizenProfile';
import { CitizenTagsPanel } from '@/components/ciudadanos/CitizenTagsPanel';
import { CitizenTimelineSummary } from '@/components/ciudadanos/CitizenTimelineSummary';
import { TICKET_STATUS_CONFIG } from '@/components/shared/tickets/TicketStatusBadge';
import { TicketTable } from '@/components/shared/tickets/TicketTable';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useCitizenTickets } from '@/hooks/ciudadanos/useCitizenTickets';
import { useCitizenProfile } from '@/hooks/shared/useCitizenProfile';
import { useCitizenTags } from '@/hooks/ciudadanos/useCitizenTags';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { useTags } from '@/hooks/shared/useTags';
import { adminUsersApi, type PanelUserDto } from '@/lib/shared/admin-users-api';
import { countTicketsByStatus, TICKET_STATUSES, type TicketStatus } from '@/lib/shared/tickets-api';
import { CheckCircle2, Clock, FileText, Inbox, Send } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

const STATUS_KPI_STYLE: Record<TicketStatus, Pick<KPIItem, 'icon' | 'tone'>> = {
  OPEN: { icon: Inbox, tone: 'neutral' },
  IN_PROGRESS: { icon: Clock, tone: 'warning' },
  RESOLVED: { icon: Send, tone: 'positive' },
  CLOSED: { icon: CheckCircle2, tone: 'positive' },
};

interface CitizenProfilePageViewProps {
  citizenId: string;
}

export function CitizenProfilePageView({ citizenId }: CitizenProfilePageViewProps) {
  const { profile, loading, error, refresh, updateCitizen } = useCitizenProfile(citizenId);
  const { tags } = useTags({ pageSize: 100 });
  const citizenTags = useCitizenTags();
  const tickets = useCitizenTickets(citizenId);

  const { roles, can } = usePermissions();
  const canEdit = can('ciudadanos.update');
  const isSupervisor = useMemo(
    () => roles.some((r) => r === 'COORDINADOR' || r === 'SUPER_ADMIN'),
    [roles],
  );

  const [panelUsers, setPanelUsers] = useState<PanelUserDto[]>([]);

  useEffect(() => {
    if (!isSupervisor) return;
    void (async () => {
      const res = await adminUsersApi.list();
      if (res.ok) setPanelUsers(res.data.users);
    })();
  }, [isSupervisor]);

  const agentsMap = useMemo(() => {
    const m = new Map<string, PanelUserDto>();
    panelUsers.forEach((u) => m.set(u.id, u));
    return m;
  }, [panelUsers]);

  const kpiItems = useMemo<KPIItem[]>(() => {
    const counts = countTicketsByStatus(tickets.items);
    // El total viene del conteo en base de datos; el desglose por estado se
    // calcula sobre las páginas ya cargadas.
    const total = profile?.conversationSummary.totalConversations ?? tickets.items.length;

    return [
      { label: 'Total Tickets', value: total, icon: FileText, tone: 'neutral' },
      ...TICKET_STATUSES.map((status) => ({
        label: TICKET_STATUS_CONFIG[status].label,
        value: counts[status],
        ...STATUS_KPI_STYLE[status],
      })),
    ];
  }, [tickets.items, profile]);

  if (loading && !profile) {
    return (
      <div className="h-full overflow-y-auto p-4 md:p-6 space-y-5">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-40 w-full rounded-2xl" />
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-28 w-full rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (error && !profile) {
    return (
      <div className="p-6 space-y-3">
        <p className="text-destructive">{error}</p>
        <Button onClick={refresh}>Reintentar</Button>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="p-6 space-y-3">
        <p className="text-muted-foreground">No se encontró el contacto solicitado.</p>
        <Button asChild variant="outline">
          <Link href="/admin/ciudadanos">Volver a contactos</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="outline">
          <Link href="/admin/ciudadanos">Volver a contactos</Link>
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            void refresh();
            void tickets.refresh();
          }}
        >
          Actualizar perfil
        </Button>
      </div>

      <CitizenProfile citizen={profile.citizen} agentsMap={agentsMap} />

      {canEdit && (
        <CitizenCrmPanel citizen={profile.citizen} agents={panelUsers} onSave={updateCitizen} />
      )}

      {canEdit && <CitizenAddressEditor citizen={profile.citizen} onSave={updateCitizen} />}

      <KPIGrid items={kpiItems} loading={tickets.loading && tickets.items.length === 0} />

      <section className="space-y-3">
        <h2 className="text-base font-black text-foreground">Historial de Tickets</h2>
        <TicketTable
          tickets={tickets.items}
          loading={tickets.loading}
          error={tickets.error}
          agentsMap={agentsMap}
          hideCitizenColumn
          emptyMessage="Este contacto todavía no tiene tickets registrados."
          onRetry={() => void tickets.refresh()}
          footer={
            tickets.hasNextPage ? (
              <div className="flex justify-center border-t p-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={tickets.loadMore}
                  disabled={tickets.loadingMore}
                  className="min-h-11 text-muted-foreground"
                >
                  {tickets.loadingMore ? 'Cargando más…' : 'Cargar más tickets'}
                </Button>
              </div>
            ) : null
          }
        />
      </section>

      <CitizenTagsPanel
        tags={profile.tags}
        availableTags={tags}
        loading={citizenTags.assigning || citizenTags.removing}
        onAssignTag={async (tagId) => {
          await citizenTags.assignTag(profile.citizen.id, tagId);
          await refresh();
        }}
        onRemoveTag={async (tagId) => {
          await citizenTags.removeTag(profile.citizen.id, tagId);
          await refresh();
        }}
      />

      <CitizenTimelineSummary
        conversationSummary={profile.conversationSummary}
        participationHistory={profile.participationHistory}
      />
    </div>
  );
}
