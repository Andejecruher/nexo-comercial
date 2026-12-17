'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  canReadTickets,
  createTenantTicket,
  isTicketsAvailable,
  listTenantTickets,
  type TenantTicketStatus,
} from '@/lib/shared/tenant-tickets-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

const STATUSES: Array<TenantTicketStatus | ''> = ['', 'OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

function TenantTicketsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canManage = gate.permissions.some((p) => p === 'tenant.tickets.manage');
  const [status, setStatus] = useState<TenantTicketStatus | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    conversationId: '',
    citizenId: '',
    title: '',
    description: '',
    priority: 'MEDIUM',
    departmentSlug: '',
  });

  const tickets = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listTenantTickets(
        tenantId,
        {
          page,
          limit: 20,
          ...(status ? { status } : {}),
          ...(search.trim() ? { search: search.trim() } : {}),
        },
        signal,
      ),
    [status, page, search],
  );

  const save = async () => {
    if (!gate.tenantId) return;
    try {
      await createTenantTicket(gate.tenantId, {
        conversationId: form.conversationId.trim(),
        citizenId: form.citizenId.trim(),
        ...(form.title.trim() ? { title: form.title.trim() } : {}),
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
        priority: form.priority as 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT',
        ...(form.departmentSlug.trim() ? { departmentSlug: form.departmentSlug.trim() } : {}),
      });
      toast.success('Ticket creado');
      setCreating(false);
      tickets.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo crear el ticket.');
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Tickets</h1>
          <p className="text-sm text-muted-foreground">Casos de la empresa seleccionada.</p>
        </div>
        {canManage ? (
          <Button onClick={() => setCreating(true)}>Nuevo ticket</Button>
        ) : (
          <Badge variant="secondary">Solo lectura</Badge>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Filtrar por estado"
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as TenantTicketStatus | '');
            setPage(1);
          }}
        >
          {STATUSES.map((value) => (
            <option key={value || 'all'} value={value}>
              {value === '' ? 'Todos los estados' : value}
            </option>
          ))}
        </select>
        <Input
          aria-label="Buscar tickets"
          placeholder="Buscar…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="max-w-sm"
        />
      </div>

      {tickets.loading ? (
        <div className="space-y-2" aria-label="Cargando tickets">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : tickets.error ? (
        <TenantErrorState message={tickets.error} onRetry={tickets.reload} />
      ) : (tickets.data?.data.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin tickets"
          description="No hay tickets para los filtros actuales en esta empresa."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="p-3">Folio</th>
                <th className="p-3">Contacto</th>
                <th className="p-3">Título</th>
                <th className="p-3">Estado</th>
                <th className="p-3">Prioridad</th>
                <th className="p-3">Departamento</th>
                <th className="p-3">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {(tickets.data?.data ?? []).map((ticket) => (
                <tr key={ticket.id} className="border-b last:border-0">
                  <td className="p-3 font-mono text-xs">{ticket.folio}</td>
                  <td className="p-3">
                    {ticket.citizenName ?? '—'}
                    <div className="text-xs text-muted-foreground">{ticket.citizenPhone ?? ''}</div>
                  </td>
                  <td className="p-3">{ticket.title ?? 'Sin título'}</td>
                  <td className="p-3">
                    <Badge variant="outline">{ticket.status}</Badge>
                  </td>
                  <td className="p-3">{ticket.priority}</td>
                  <td className="p-3">{ticket.departmentSlug ?? '—'}</td>
                  <td className="p-3">
                    <Link
                      href={`/admin/tickets/${ticket.id}`}
                      className="text-sm font-medium underline-offset-2 hover:underline"
                    >
                      Ver detalle
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tickets.data ? (
        <div className="flex items-center gap-2 text-sm">
          <Button
            variant="outline"
            disabled={!tickets.data.pagination.hasPrevPage}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Anterior
          </Button>
          <span>
            Página {tickets.data.pagination.currentPage} de {tickets.data.pagination.totalPages} (
            {tickets.data.pagination.totalItems} tickets)
          </span>
          <Button
            variant="outline"
            disabled={!tickets.data.pagination.hasNextPage}
            onClick={() => setPage((p) => p + 1)}
          >
            Siguiente
          </Button>
        </div>
      ) : null}

      <Dialog open={creating} onOpenChange={(open) => !open && setCreating(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nuevo ticket</DialogTitle>
            <DialogDescription>
              Vinculado a una conversación y un contacto de esta empresa.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="ticket-conversation">ID de conversación</Label>
              <Input
                id="ticket-conversation"
                value={form.conversationId}
                onChange={(e) => setForm((f) => ({ ...f, conversationId: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ticket-citizen">ID de contacto</Label>
              <Input
                id="ticket-citizen"
                value={form.citizenId}
                onChange={(e) => setForm((f) => ({ ...f, citizenId: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ticket-title">Título</Label>
              <Input
                id="ticket-title"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ticket-description">Descripción</Label>
              <Input
                id="ticket-description"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="ticket-priority">Prioridad</Label>
                <select
                  id="ticket-priority"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={form.priority}
                  onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
                >
                  <option>LOW</option>
                  <option>MEDIUM</option>
                  <option>HIGH</option>
                  <option>URGENT</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ticket-department">Departamento (slug)</Label>
                <Input
                  id="ticket-department"
                  value={form.departmentSlug}
                  onChange={(e) => setForm((f) => ({ ...f, departmentSlug: e.target.value }))}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              Cancelar
            </Button>
            <Button onClick={save} disabled={!form.conversationId.trim() || !form.citizenId.trim()}>
              Crear ticket
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TenantTicketsView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Tickets"
      capabilityEnabled={isTicketsAvailable(capabilities)}
      canRead={canReadTickets({ permissions })}
    >
      <TenantTicketsInner />
    </TenantModuleGate>
  );
}
