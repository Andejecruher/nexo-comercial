'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  assignTenantTicket,
  canReadTickets,
  closeTenantTicket,
  getTenantTicket,
  isTicketsAvailable,
  listTenantTicketMessages,
  transferTenantTicket,
  updateTenantTicketStatus,
  type TenantTicketStatus,
} from '@/lib/shared/tenant-tickets-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantErrorState, TenantModuleGate } from './tenant-module-gate';

const STATUSES: TenantTicketStatus[] = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

function messageLabel(item: unknown): string {
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    const body = record.body ?? record.message ?? record.text;
    if (typeof body === 'string') return body;
    const direction = record.direction;
    return direction ? String(direction) : 'Mensaje';
  }
  return 'Mensaje';
}

function TenantTicketDetailInner({ ticketId }: { ticketId: string }) {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canManage = gate.permissions.some((p) => p === 'tenant.tickets.manage');
  const [status, setStatus] = useState<TenantTicketStatus>('IN_PROGRESS');
  const [assigneeId, setAssigneeId] = useState('');
  const [departmentSlug, setDepartmentSlug] = useState('');
  const [closeReason, setCloseReason] = useState('');

  const ticket = useTenantFetch(
    gate,
    (tenantId, signal) => getTenantTicket(tenantId, ticketId, signal),
    [ticketId],
  );
  const messages = useTenantFetch(
    gate,
    (tenantId, signal) => listTenantTicketMessages(tenantId, ticketId, { limit: 50 }, signal),
    [ticketId],
  );

  const run = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
      ticket.reload();
      messages.reload();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'La operación fue rechazada por el servidor.',
      );
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <Link
        href="/admin/tickets"
        className="text-sm font-medium underline-offset-2 hover:underline"
      >
        ← Volver a tickets
      </Link>
      {ticket.loading ? (
        <Skeleton className="h-40 w-full" />
      ) : ticket.error ? (
        <TenantErrorState message={ticket.error} onRetry={ticket.reload} />
      ) : ticket.data ? (
        <>
          <div>
            <h1 className="text-xl font-semibold">{ticket.data.title ?? 'Ticket'}</h1>
            <p className="font-mono text-xs text-muted-foreground">{ticket.data.folio}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{ticket.data.status}</Badge>
            <Badge variant="secondary">{ticket.data.priority}</Badge>
            <Badge variant="outline">{ticket.data.departmentSlug ?? 'Sin departamento'}</Badge>
            {ticket.data.citizenName ? (
              <Badge variant="secondary">{ticket.data.citizenName}</Badge>
            ) : null}
            {ticket.data.assignedUserId ? (
              <Badge variant="outline">Asignado: {ticket.data.assignedUserId.slice(0, 8)}…</Badge>
            ) : (
              <Badge variant="outline">Sin asignar</Badge>
            )}
            {ticket.data.assigneeEligibility && !ticket.data.assigneeEligibility.eligible ? (
              <Badge variant="destructive">Asignado no elegible</Badge>
            ) : null}
          </div>
          {ticket.data.description ? <p className="text-sm">{ticket.data.description}</p> : null}
          {ticket.data.closeReason || ticket.data.closeSummary ? (
            <p className="text-sm text-muted-foreground">
              Cierre: {ticket.data.closeReason ?? ''} {ticket.data.closeSummary ?? ''}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Reabrir y eliminar tickets no están disponibles en el servidor.
          </p>

          {canManage ? (
            <section
              className="grid gap-4 rounded-lg border p-4 md:grid-cols-3"
              aria-label="Acciones del ticket"
            >
              <div className="space-y-2">
                <Label htmlFor="ticket-status">Cambiar estado</Label>
                <select
                  id="ticket-status"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TenantTicketStatus)}
                >
                  {STATUSES.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  onClick={() =>
                    gate.tenantId &&
                    run(
                      () => updateTenantTicketStatus(gate.tenantId!, ticketId, status),
                      'Estado actualizado',
                    )
                  }
                >
                  Aplicar estado
                </Button>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ticket-assignee">Asignar (ID de usuario del tenant)</Label>
                <Input
                  id="ticket-assignee"
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  placeholder="UUID del miembro"
                />
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={!assigneeId.trim()}
                    onClick={() =>
                      gate.tenantId &&
                      run(
                        () =>
                          assignTenantTicket(gate.tenantId!, ticketId, {
                            userId: assigneeId.trim(),
                          }),
                        'Ticket asignado',
                      )
                    }
                  >
                    Asignar
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      gate.tenantId &&
                      run(
                        () => assignTenantTicket(gate.tenantId!, ticketId, { userId: null }),
                        'Asignación eliminada',
                      )
                    }
                  >
                    Desasignar
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ticket-transfer">Transferir a departamento</Label>
                <Input
                  id="ticket-transfer"
                  value={departmentSlug}
                  onChange={(e) => setDepartmentSlug(e.target.value)}
                  placeholder="slug"
                />
                <Button
                  variant="outline"
                  disabled={!departmentSlug.trim()}
                  onClick={() =>
                    gate.tenantId &&
                    run(
                      () =>
                        transferTenantTicket(gate.tenantId!, ticketId, {
                          departmentSlug: departmentSlug.trim(),
                        }),
                      'Ticket transferido',
                    )
                  }
                >
                  Transferir
                </Button>
              </div>
              <div className="space-y-2 md:col-span-3">
                <Label htmlFor="ticket-close-reason">Motivo de cierre</Label>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id="ticket-close-reason"
                    value={closeReason}
                    onChange={(e) => setCloseReason(e.target.value)}
                    className="max-w-sm"
                    placeholder="Motivo (opcional)"
                  />
                  <Button
                    variant="destructive"
                    onClick={() => {
                      if (!window.confirm('¿Cerrar este ticket?')) return;
                      if (!gate.tenantId) return;
                      void run(
                        () =>
                          closeTenantTicket(gate.tenantId!, ticketId, {
                            reason: closeReason.trim() || undefined,
                          }),
                        'Ticket cerrado',
                      );
                    }}
                  >
                    Cerrar ticket
                  </Button>
                </div>
              </div>
            </section>
          ) : (
            <p className="text-sm text-muted-foreground">
              Tu usuario tiene solo lectura sobre tickets.
            </p>
          )}

          <section aria-label="Mensajes relacionados" className="rounded-lg border p-4">
            <h2 className="font-semibold">Mensajes relacionados</h2>
            {messages.loading ? (
              <Skeleton className="mt-3 h-20 w-full" />
            ) : messages.error ? (
              <TenantErrorState message={messages.error} onRetry={messages.reload} />
            ) : (messages.data?.items.length ?? 0) === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">Sin mensajes relacionados.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(messages.data?.items ?? []).map((item, index) => (
                  <li key={index} className="rounded-md bg-muted/50 p-3 text-sm">
                    {messageLabel(item)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

export function TenantTicketDetailView({ ticketId }: { ticketId: string }) {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Tickets"
      capabilityEnabled={isTicketsAvailable(capabilities)}
      canRead={canReadTickets({ permissions })}
    >
      <TenantTicketDetailInner ticketId={ticketId} />
    </TenantModuleGate>
  );
}
