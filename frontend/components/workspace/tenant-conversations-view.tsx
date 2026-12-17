'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/shallow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  assignTenantConversation,
  canAttemptOutboundSend,
  canManageConversations,
  canReadMessaging,
  getTenantConversation,
  isMessagingReadable,
  listTenantConversationMessages,
  listTenantConversations,
  markTenantConversationRead,
  releaseTenantConversation,
  sendTenantConversationMessage,
  transferTenantConversation,
  updateTenantConversationStatus,
  type TenantConversation,
} from '@/lib/shared/tenant-messaging-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function citizenLabel(conversation: TenantConversation): string {
  const citizen = conversation.citizen;
  if (citizen) {
    const name = [citizen.name, citizen.lastName].filter(Boolean).join(' ');
    return name || citizen.phone || citizen.id.slice(0, 8);
  }
  return conversation.citizenId.slice(0, 8);
}

function TenantConversationsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const workspace = useTenantWorkspaceStore(
    useShallow((s) => ({ permissions: s.permissions, capabilities: s.capabilities })),
  );
  const canManage = canManageConversations(workspace);
  const canSend = canAttemptOutboundSend(workspace);
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState('open');
  const [assigneeId, setAssigneeId] = useState('');
  const [departmentSlug, setDepartmentSlug] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const conversations = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listTenantConversations(
        tenantId,
        {
          limit: 20,
          ...(search.trim() ? { search: search.trim() } : {}),
          ...(cursor ? { cursor } : {}),
        },
        signal,
      ),
    [search, cursor],
  );
  const detail = useTenantFetch(
    gate,
    (tenantId, signal) =>
      selectedId
        ? getTenantConversation(tenantId, selectedId, signal)
        : Promise.reject(new Error('Sin selección')),
    [selectedId],
  );
  const messages = useTenantFetch(
    gate,
    (tenantId, signal) =>
      selectedId
        ? listTenantConversationMessages(tenantId, selectedId, { limit: 50 }, signal)
        : Promise.reject(new Error('Sin selección')),
    [selectedId],
  );

  const run = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      toast.success(success);
      conversations.reload();
      detail.reload();
      messages.reload();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'La operación fue rechazada por el servidor.',
      );
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">Conversaciones</h1>
        <p className="text-sm text-muted-foreground">Bandeja de la empresa seleccionada.</p>
      </div>
      <Input
        aria-label="Buscar conversaciones"
        placeholder="Buscar por contacto…"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setCursor(undefined);
        }}
        className="max-w-sm"
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
        <section aria-label="Listado de conversaciones" className="rounded-lg border">
          {conversations.loading ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : conversations.error ? (
            <TenantErrorState message={conversations.error} onRetry={conversations.reload} />
          ) : (conversations.data?.items.length ?? 0) === 0 ? (
            <TenantEmptyState
              title="Sin conversaciones"
              description="No hay conversaciones para la búsqueda actual en esta empresa."
            />
          ) : (
            <ul className="divide-y">
              {(conversations.data?.items ?? []).map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className={`flex w-full flex-col gap-1 p-3 text-left text-sm hover:bg-muted/50 ${selectedId === conversation.id ? 'bg-muted' : ''}`}
                    onClick={() => setSelectedId(conversation.id)}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-medium">{citizenLabel(conversation)}</span>
                      <Badge variant="outline">{conversation.status}</Badge>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {conversation.channel}
                      {conversation.departmentSlug ? ` · ${conversation.departmentSlug}` : ''}
                      {conversation.assignedDept ? ` · ${conversation.assignedDept}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {conversations.data?.nextCursor ? (
            <div className="border-t p-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCursor(conversations.data!.nextCursor!)}
              >
                Cargar más
              </Button>
            </div>
          ) : null}
        </section>

        <section aria-label="Detalle de conversación" className="min-w-0 rounded-lg border p-4">
          {!selectedId ? (
            <p className="text-sm text-muted-foreground">
              Seleccioná una conversación para ver su historial.
            </p>
          ) : detail.loading || messages.loading ? (
            <Skeleton className="h-40 w-full" />
          ) : detail.error ? (
            <TenantErrorState message={detail.error} onRetry={detail.reload} />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">
                  {detail.data ? citizenLabel(detail.data) : 'Conversación'}
                </h2>
                {detail.data ? <Badge variant="outline">{detail.data.status}</Badge> : null}
                {detail.data?.attendanceMode ? (
                  <Badge variant="secondary">{detail.data.attendanceMode}</Badge>
                ) : null}
              </div>

              <div className="max-h-[420px] space-y-2 overflow-y-auto">
                {messages.error ? (
                  <TenantErrorState message={messages.error} onRetry={messages.reload} />
                ) : (messages.data?.items.length ?? 0) === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Sin mensajes en esta conversación.
                  </p>
                ) : (
                  (messages.data?.items ?? []).map((message) => (
                    <div
                      key={message.id}
                      className={`max-w-[85%] rounded-lg p-3 text-sm ${message.direction === 'inbound' ? 'bg-muted' : 'ml-auto bg-primary text-primary-foreground'}`}
                    >
                      <p>{message.body}</p>
                      <p className="mt-1 text-[11px] opacity-70">
                        {new Date(message.createdAt).toLocaleString()}
                      </p>
                    </div>
                  ))
                )}
              </div>

              {canManage ? (
                <div className="grid gap-3 border-t pt-3 md:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="conv-status">Estado</Label>
                    <div className="flex gap-2">
                      <Input
                        id="conv-status"
                        value={status}
                        onChange={(e) => setStatus(e.target.value)}
                        placeholder="open"
                      />
                      <Button
                        variant="outline"
                        onClick={() =>
                          gate.tenantId &&
                          run(
                            () =>
                              updateTenantConversationStatus(gate.tenantId!, selectedId, status),
                            'Estado actualizado',
                          )
                        }
                      >
                        Aplicar
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="conv-assignee">Asignar (usuario del tenant)</Label>
                    <div className="flex gap-2">
                      <Input
                        id="conv-assignee"
                        value={assigneeId}
                        onChange={(e) => setAssigneeId(e.target.value)}
                        placeholder="UUID"
                      />
                      <Button
                        variant="outline"
                        disabled={!assigneeId.trim()}
                        onClick={() =>
                          gate.tenantId &&
                          run(
                            () =>
                              assignTenantConversation(gate.tenantId!, selectedId, {
                                userId: assigneeId.trim(),
                              }),
                            'Conversación asignada',
                          )
                        }
                      >
                        Asignar
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="conv-transfer">Transferir / liberar</Label>
                    <div className="flex gap-2">
                      <Input
                        id="conv-transfer"
                        value={departmentSlug}
                        onChange={(e) => setDepartmentSlug(e.target.value)}
                        placeholder="departamento"
                      />
                      <Button
                        variant="outline"
                        disabled={!departmentSlug.trim()}
                        onClick={() =>
                          gate.tenantId &&
                          run(
                            () =>
                              transferTenantConversation(gate.tenantId!, selectedId, {
                                departmentSlug: departmentSlug.trim(),
                              }),
                            'Conversación transferida',
                          )
                        }
                      >
                        Transferir
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() =>
                          gate.tenantId &&
                          run(
                            () => releaseTenantConversation(gate.tenantId!, selectedId, {}),
                            'Control liberado',
                          )
                        }
                      >
                        Liberar control
                      </Button>
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    className="md:col-span-3"
                    onClick={() =>
                      gate.tenantId &&
                      run(
                        () => markTenantConversationRead(gate.tenantId!, selectedId),
                        'Marcada como leída',
                      )
                    }
                  >
                    Marcar como leída
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Tu usuario puede consultar, pero no gestionar conversaciones.
                </p>
              )}

              <div className="space-y-2 border-t pt-3">
                <Label htmlFor="conv-send">Mensaje saliente</Label>
                {canSend ? (
                  <div className="flex gap-2">
                    <Input
                      id="conv-send"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="Escribí un mensaje…"
                    />
                    <Button
                      disabled={!draft.trim() || sending}
                      onClick={async () => {
                        if (!gate.tenantId) return;
                        setSending(true);
                        try {
                          await sendTenantConversationMessage(
                            gate.tenantId,
                            selectedId,
                            draft.trim(),
                          );
                          setDraft('');
                          messages.reload();
                          toast.success('Mensaje enviado');
                        } catch (error) {
                          toast.error(
                            error instanceof Error
                              ? `Envío bloqueado por el servidor: ${error.message}`
                              : 'Envío bloqueado por el servidor.',
                          );
                        } finally {
                          setSending(false);
                        }
                      }}
                    >
                      Enviar
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Los envíos están deshabilitados para esta empresa (capacidad o permiso de envío
                    ausente). El servidor mantiene su gate operativo apagado por defecto.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function TenantConversationsView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Conversaciones"
      capabilityEnabled={isMessagingReadable(capabilities)}
      canRead={canReadMessaging({ permissions })}
    >
      <TenantConversationsInner />
    </TenantModuleGate>
  );
}
