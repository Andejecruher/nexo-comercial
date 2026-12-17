'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  assignCrmTag,
  canReadCrm,
  createCrmTag,
  CRM_DELETE_BLOCKED_REASON,
  getCrmContact,
  isCrmAvailable,
  listCrmTags,
  removeCrmTag,
  updateCrmContact,
} from '@/lib/shared/tenant-crm-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function TenantCrmDetailInner({ contactId }: { contactId: string }) {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canWrite = gate.permissions.some((p) => p === 'tenant.crm.write');
  const [form, setForm] = useState({ name: '', lastName: '', email: '', phone: '' });
  const [initializedFor, setInitializedFor] = useState<string | undefined>(undefined);
  const [newTag, setNewTag] = useState('');

  const contact = useTenantFetch(
    gate,
    (tenantId, signal) => getCrmContact(tenantId, contactId, signal),
    [contactId],
  );
  const tags = useTenantFetch(gate, (tenantId, signal) =>
    listCrmTags(tenantId, { limit: 100 }, signal),
  );

  useEffect(() => {
    if (contact.data && initializedFor !== contact.data.id) {
      setInitializedFor(contact.data.id);
      setForm({
        name: contact.data.name ?? '',
        lastName: contact.data.lastName ?? '',
        email: contact.data.email ?? '',
        phone: contact.data.phone ?? '',
      });
    }
  }, [contact.data, initializedFor]);

  const save = async () => {
    if (!gate.tenantId) return;
    try {
      await updateCrmContact(gate.tenantId, contactId, {
        phone: form.phone.trim(),
        name: form.name.trim() || null,
        lastName: form.lastName.trim() || null,
        email: form.email.trim() || null,
      });
      toast.success('Contacto actualizado');
      contact.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo guardar.');
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <Link
        href="/admin/ciudadanos"
        className="text-sm font-medium underline-offset-2 hover:underline"
      >
        ← Volver a contactos
      </Link>
      {contact.loading ? (
        <Skeleton className="h-40 w-full" />
      ) : contact.error ? (
        <TenantErrorState message={contact.error} onRetry={contact.reload} />
      ) : contact.data ? (
        <>
          <div>
            <h1 className="text-xl font-semibold">
              {[contact.data.name, contact.data.lastName].filter(Boolean).join(' ') || 'Contacto'}
            </h1>
            <p className="text-sm text-muted-foreground">
              {contact.data.phone ?? '—'} · {contact.data.email ?? 'sin correo'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{contact.data.leadStatus}</Badge>
            <Badge variant="secondary">
              Consentimiento: {contact.data.consentGiven ? 'otorgado' : 'no otorgado'}
            </Badge>
            <Badge variant="outline">Canal: {contact.data.sourceChannel}</Badge>
            {contact.data.interests.map((interest) => (
              <Badge key={interest} variant="secondary">
                {interest}
              </Badge>
            ))}
          </div>
          <p className="text-xs text-muted-foreground" title={CRM_DELETE_BLOCKED_REASON}>
            La eliminación de este contacto está bloqueada por el servidor.
          </p>

          {canWrite ? (
            <section
              className="grid max-w-2xl gap-3 rounded-lg border p-4"
              aria-label="Editar contacto"
            >
              <h2 className="font-semibold">Editar</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="detail-name">Nombre</Label>
                  <Input
                    id="detail-name"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="detail-lastname">Apellido</Label>
                  <Input
                    id="detail-lastname"
                    value={form.lastName}
                    onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="detail-phone">Teléfono</Label>
                  <Input
                    id="detail-phone"
                    value={form.phone}
                    onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="detail-email">Correo</Label>
                  <Input
                    id="detail-email"
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <Button onClick={save}>Guardar cambios</Button>
              </div>
            </section>
          ) : null}

          <section className="rounded-lg border p-4" aria-label="Etiquetas del contacto">
            <h2 className="font-semibold">Etiquetas</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {(tags.data?.items ?? []).map((tag) => (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
                >
                  {tag.name}
                  {canWrite ? (
                    <>
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={async () => {
                          if (!gate.tenantId) return;
                          try {
                            await assignCrmTag(gate.tenantId, contactId, tag.id);
                            toast.success('Etiqueta asignada');
                          } catch (error) {
                            toast.error(
                              error instanceof Error ? error.message : 'No se pudo asignar.',
                            );
                          }
                        }}
                      >
                        asignar
                      </button>
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={async () => {
                          if (!gate.tenantId) return;
                          try {
                            await removeCrmTag(gate.tenantId, contactId, tag.id);
                            toast.success('Etiqueta eliminada');
                          } catch (error) {
                            toast.error(
                              error instanceof Error ? error.message : 'No se pudo eliminar.',
                            );
                          }
                        }}
                      >
                        quitar
                      </button>
                    </>
                  ) : null}
                </span>
              ))}
            </div>
            {canWrite ? (
              <div className="mt-3 flex gap-2">
                <Input
                  aria-label="Nueva etiqueta"
                  placeholder="Nueva etiqueta"
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  className="max-w-xs"
                />
                <Button
                  variant="outline"
                  disabled={newTag.trim().length < 2}
                  onClick={async () => {
                    if (!gate.tenantId) return;
                    try {
                      await createCrmTag(gate.tenantId, { name: newTag.trim() });
                      setNewTag('');
                      tags.reload();
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : 'No se pudo crear.');
                    }
                  }}
                >
                  Crear
                </Button>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}

export function TenantCrmDetailView({ contactId }: { contactId: string }) {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Contactos (CRM)"
      capabilityEnabled={isCrmAvailable(capabilities)}
      canRead={canReadCrm({ permissions })}
    >
      <TenantCrmDetailInner contactId={contactId} />
    </TenantModuleGate>
  );
}
