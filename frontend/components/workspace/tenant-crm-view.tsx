'use client';

import { useMemo, useState } from 'react';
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
import { Switch } from '@/components/ui/switch';
import {
  assignCrmTag,
  bulkCrmTags,
  canReadCrm,
  createCrmContact,
  createCrmDepartment,
  createCrmTag,
  CRM_DELETE_BLOCKED_REASON,
  deactivateCrmDepartment,
  deleteCrmTag,
  isCrmAvailable,
  listCrmContacts,
  listCrmDepartments,
  listCrmTags,
  removeCrmTag,
  updateCrmContact,
  updateCrmTag,
  type TenantCrmContact,
} from '@/lib/shared/tenant-crm-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function contactLabel(contact: TenantCrmContact): string {
  return (
    [contact.name, contact.lastName].filter(Boolean).join(' ') || contact.phone || 'Sin nombre'
  );
}

function TenantCrmInner() {
  const gate = useTenantGate({
    capabilityEnabled: true,
    canRead: true,
  });
  const canWrite = gate.permissions.some((p) => p === 'tenant.crm.write');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([]);
  const [selected, setSelected] = useState<TenantCrmContact | undefined>(undefined);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<TenantCrmContact | 'new' | undefined>(undefined);
  const [form, setForm] = useState({ phone: '', name: '', lastName: '', email: '' });
  const [newTag, setNewTag] = useState('');
  const [bulkTagId, setBulkTagId] = useState('');
  const [deptForm, setDeptForm] = useState({ slug: '', name: '', description: '', keywords: '' });
  const [availabilitySlug, setAvailabilitySlug] = useState('');
  const [availability, setAvailability] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  const contacts = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listCrmContacts(
        tenantId,
        {
          limit: 20,
          ...(appliedSearch ? { search: appliedSearch } : {}),
          ...(cursor ? { cursor } : {}),
        },
        signal,
      ),
    [appliedSearch, cursor],
  );
  const tags = useTenantFetch(gate, (tenantId, signal) =>
    listCrmTags(tenantId, { limit: 100 }, signal),
  );
  const departments = useTenantFetch(gate, (tenantId, signal) =>
    listCrmDepartments(tenantId, { limit: 100 }, signal),
  );

  const tagById = useMemo(() => {
    const map = new Map<string, string>();
    for (const tag of tags.data?.items ?? []) map.set(tag.id, tag.name);
    return map;
  }, [tags.data]);

  const openCreate = () => {
    setForm({ phone: '', name: '', lastName: '', email: '' });
    setEditing('new');
  };

  const openEdit = (contact: TenantCrmContact) => {
    setForm({
      phone: contact.phone ?? '',
      name: contact.name ?? '',
      lastName: contact.lastName ?? '',
      email: contact.email ?? '',
    });
    setEditing(contact);
  };

  const saveContact = async () => {
    if (!gate.tenantId || editing === undefined) return;
    setSaving(true);
    try {
      const payload = {
        phone: form.phone.trim(),
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        ...(form.lastName.trim() ? { lastName: form.lastName.trim() } : {}),
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
      };
      if (editing === 'new') {
        await createCrmContact(gate.tenantId, payload);
        toast.success('Contacto creado');
      } else {
        await updateCrmContact(gate.tenantId, editing.id, payload);
        toast.success('Contacto actualizado');
      }
      setEditing(undefined);
      contacts.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo guardar el contacto.');
    } finally {
      setSaving(false);
    }
  };

  const toggleChecked = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const assignTagToSelected = async (tagId: string) => {
    if (!gate.tenantId || !selected) return;
    try {
      await assignCrmTag(gate.tenantId, selected.id, tagId);
      toast.success('Etiqueta asignada');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo asignar la etiqueta.');
    }
  };

  const removeTagFromSelected = async (tagId: string) => {
    if (!gate.tenantId || !selected) return;
    try {
      await removeCrmTag(gate.tenantId, selected.id, tagId);
      toast.success('Etiqueta eliminada del contacto');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo eliminar la etiqueta.');
    }
  };

  const bulkAssign = async () => {
    if (!gate.tenantId || !bulkTagId || checked.size === 0) return;
    try {
      await bulkCrmTags(gate.tenantId, {
        citizenIds: [...checked],
        tagIds: [bulkTagId],
        operation: 'assign',
      });
      toast.success('Etiqueta asignada a los contactos seleccionados');
      setChecked(new Set());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo asignar la etiqueta.');
    }
  };

  const createTag = async () => {
    if (!gate.tenantId || newTag.trim().length < 2) return;
    try {
      await createCrmTag(gate.tenantId, { name: newTag.trim() });
      setNewTag('');
      tags.reload();
      toast.success('Etiqueta creada');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo crear la etiqueta.');
    }
  };

  const createDepartment = async () => {
    if (!gate.tenantId || !deptForm.slug.trim() || !deptForm.name.trim()) return;
    try {
      await createCrmDepartment(gate.tenantId, {
        slug: deptForm.slug.trim(),
        name: deptForm.name.trim(),
        ...(deptForm.description.trim() ? { description: deptForm.description.trim() } : {}),
        ...(deptForm.keywords.trim()
          ? {
              keywords: deptForm.keywords
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean),
            }
          : {}),
      });
      setDeptForm({ slug: '', name: '', description: '', keywords: '' });
      departments.reload();
      toast.success('Departamento creado');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo crear el departamento.');
    }
  };

  const checkAvailability = async () => {
    if (!gate.tenantId || !availabilitySlug.trim()) return;
    try {
      const { getCrmDepartmentAvailability } = await import('@/lib/shared/tenant-crm-api');
      const result = await getCrmDepartmentAvailability(
        gate.tenantId,
        availabilitySlug.trim(),
        new Date().toISOString(),
      );
      setAvailability(JSON.stringify(result));
    } catch (error) {
      setAvailability(error instanceof Error ? error.message : 'Sin disponibilidad');
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Contactos</h1>
          <p className="text-sm text-muted-foreground">CRM de la empresa seleccionada.</p>
        </div>
        {canWrite ? (
          <Button onClick={openCreate}>Nuevo contacto</Button>
        ) : (
          <Badge variant="secondary">Solo lectura</Badge>
        )}
      </div>

      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setCursor(undefined);
          setCursorStack([]);
          setAppliedSearch(search.trim());
        }}
      >
        <Input
          aria-label="Buscar contactos"
          placeholder="Buscar por nombre, teléfono o correo…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-sm"
        />
        <Button type="submit" variant="outline">
          Buscar
        </Button>
      </form>

      {contacts.loading ? (
        <div className="space-y-2" aria-label="Cargando contactos">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : contacts.error ? (
        <TenantErrorState message={contacts.error} onRetry={contacts.reload} />
      ) : (contacts.data?.citizens.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin contactos"
          description="Todavía no hay contactos en esta empresa. Los nuevos registros aparecerán aquí."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="p-3" aria-label="Seleccionar" />
                <th className="p-3">Contacto</th>
                <th className="p-3">Teléfono</th>
                <th className="p-3">Estado</th>
                <th className="p-3">Consentimiento</th>
                <th className="p-3">Etiquetas</th>
                <th className="p-3">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {(contacts.data?.citizens ?? []).map((contact) => (
                <tr key={contact.id} className="border-b last:border-0">
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`Seleccionar ${contactLabel(contact)}`}
                      checked={checked.has(contact.id)}
                      onChange={() => toggleChecked(contact.id)}
                    />
                  </td>
                  <td className="p-3">
                    <button
                      type="button"
                      className="font-medium underline-offset-2 hover:underline"
                      onClick={() => setSelected(contact)}
                    >
                      {contactLabel(contact)}
                    </button>
                    <div className="text-xs text-muted-foreground">{contact.email ?? ''}</div>
                  </td>
                  <td className="p-3">{contact.phone ?? '—'}</td>
                  <td className="p-3">
                    <Badge variant="outline">{contact.leadStatus}</Badge>
                  </td>
                  <td className="p-3">{contact.consentGiven ? 'Sí' : 'No'}</td>
                  <td className="p-3">
                    <div className="flex flex-wrap gap-1">
                      {contact.interests.slice(0, 3).map((interest) => (
                        <Badge key={interest} variant="secondary">
                          {interest}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td className="p-3">
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href={`/admin/ciudadanos/${contact.id}`}
                        className="text-sm font-medium underline-offset-2 hover:underline"
                      >
                        Ver detalle
                      </Link>
                      {canWrite ? (
                        <button
                          type="button"
                          className="text-sm font-medium underline-offset-2 hover:underline"
                          onClick={() => openEdit(contact)}
                        >
                          Editar
                        </button>
                      ) : null}
                      <span
                        className="cursor-not-allowed text-sm text-muted-foreground"
                        title={CRM_DELETE_BLOCKED_REASON}
                      >
                        Eliminar bloqueado
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={cursorStack.length === 0}
          onClick={() => {
            const previous = cursorStack[cursorStack.length - 1];
            setCursorStack((stack) => stack.slice(0, -1));
            setCursor(previous);
          }}
        >
          Anterior
        </Button>
        <Button
          variant="outline"
          disabled={!contacts.data?.meta.hasNextPage}
          onClick={() => {
            const next = contacts.data?.meta.nextCursor;
            if (!next) return;
            setCursorStack((stack) => [...stack, cursor]);
            setCursor(next);
          }}
        >
          Siguiente
        </Button>
        {canWrite && checked.size > 0 ? (
          <>
            <select
              aria-label="Etiqueta para asignación masiva"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={bulkTagId}
              onChange={(event) => setBulkTagId(event.target.value)}
            >
              <option value="">Etiqueta…</option>
              {(tags.data?.items ?? []).map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
            <Button variant="outline" disabled={!bulkTagId} onClick={bulkAssign}>
              Asignar a {checked.size} seleccionados
            </Button>
          </>
        ) : null}
      </div>

      {selected ? (
        <section className="rounded-lg border p-4" aria-label="Contacto seleccionado">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold">{contactLabel(selected)}</h2>
              <p className="text-sm text-muted-foreground">
                {selected.phone ?? '—'} · {selected.email ?? 'sin correo'} · {selected.leadStatus}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setSelected(undefined)}>
              Cerrar
            </Button>
          </div>
          {canWrite ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {(tags.data?.items ?? []).map((tag) => (
                <span key={tag.id} className="inline-flex items-center gap-1">
                  <Badge variant="outline">{tag.name}</Badge>
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() => assignTagToSelected(tag.id)}
                  >
                    asignar
                  </button>
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() => removeTagFromSelected(tag.id)}
                  >
                    quitar
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">
            Etiquetas aplicadas (intereses):{' '}
            {selected.interests.length > 0 ? selected.interests.join(', ') : 'ninguna'}
            {tagById.size > 0 ? '' : ''}
          </p>
        </section>
      ) : null}

      <section aria-label="Etiquetas" className="rounded-lg border p-4">
        <h2 className="font-semibold">Etiquetas</h2>
        {tags.loading ? (
          <Skeleton className="mt-3 h-8 w-full" />
        ) : tags.error ? (
          <TenantErrorState message={tags.error} onRetry={tags.reload} />
        ) : (tags.data?.items.length ?? 0) === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Sin etiquetas.</p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
            {(tags.data?.items ?? []).map((tag) => (
              <li
                key={tag.id}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
              >
                <span>{tag.name}</span>
                {canWrite ? (
                  <>
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={async () => {
                        if (!gate.tenantId) return;
                        const name = window.prompt('Nuevo nombre', tag.name);
                        if (!name || name === tag.name) return;
                        try {
                          await updateCrmTag(gate.tenantId, tag.id, { name });
                          tags.reload();
                        } catch (error) {
                          toast.error(
                            error instanceof Error ? error.message : 'No se pudo editar.',
                          );
                        }
                      }}
                    >
                      editar
                    </button>
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={async () => {
                        if (!gate.tenantId) return;
                        try {
                          await deleteCrmTag(gate.tenantId, tag.id);
                          tags.reload();
                          toast.success('Etiqueta eliminada');
                        } catch (error) {
                          toast.error(
                            error instanceof Error ? error.message : 'No se pudo eliminar.',
                          );
                        }
                      }}
                    >
                      eliminar
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canWrite ? (
          <div className="mt-3 flex gap-2">
            <Input
              aria-label="Nueva etiqueta"
              placeholder="Nueva etiqueta"
              value={newTag}
              onChange={(event) => setNewTag(event.target.value)}
              className="max-w-xs"
            />
            <Button variant="outline" onClick={createTag} disabled={newTag.trim().length < 2}>
              Crear etiqueta
            </Button>
          </div>
        ) : null}
      </section>

      <section aria-label="Departamentos" className="rounded-lg border p-4">
        <h2 className="font-semibold">Departamentos</h2>
        {departments.loading ? (
          <Skeleton className="mt-3 h-8 w-full" />
        ) : departments.error ? (
          <TenantErrorState message={departments.error} onRetry={departments.reload} />
        ) : (departments.data?.items.length ?? 0) === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Sin departamentos.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {(departments.data?.items ?? []).map((department) => (
              <li key={department.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{department.name}</span>
                <Badge variant="outline">{department.slug}</Badge>
                <span className="text-muted-foreground">
                  {department.isActive ? 'Activo' : 'Inactivo'}
                </span>
                <span className="text-xs text-muted-foreground">
                  Palabras clave: {department.keywords.join(', ') || '—'}
                </span>
                {canWrite && department.isActive ? (
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={async () => {
                      if (!gate.tenantId) return;
                      if (!window.confirm(`¿Desactivar ${department.name}?`)) return;
                      try {
                        await deactivateCrmDepartment(gate.tenantId, department.id);
                        departments.reload();
                        toast.success('Departamento desactivado');
                      } catch (error) {
                        toast.error(
                          error instanceof Error ? error.message : 'No se pudo desactivar.',
                        );
                      }
                    }}
                  >
                    desactivar
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canWrite ? (
          <div className="mt-4 grid gap-2 md:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="dept-slug">Slug</Label>
              <Input
                id="dept-slug"
                value={deptForm.slug}
                onChange={(e) => setDeptForm((f) => ({ ...f, slug: e.target.value }))}
                placeholder="ventas"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dept-name">Nombre</Label>
              <Input
                id="dept-name"
                value={deptForm.name}
                onChange={(e) => setDeptForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dept-desc">Descripción</Label>
              <Input
                id="dept-desc"
                value={deptForm.description}
                onChange={(e) => setDeptForm((f) => ({ ...f, description: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dept-keywords">Palabras clave (coma)</Label>
              <Input
                id="dept-keywords"
                value={deptForm.keywords}
                onChange={(e) => setDeptForm((f) => ({ ...f, keywords: e.target.value }))}
              />
            </div>
            <Button
              variant="outline"
              onClick={createDepartment}
              disabled={!deptForm.slug.trim() || !deptForm.name.trim()}
            >
              Crear departamento
            </Button>
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Input
            aria-label="Slug para disponibilidad"
            placeholder="Slug del departamento"
            value={availabilitySlug}
            onChange={(e) => setAvailabilitySlug(e.target.value)}
            className="max-w-xs"
          />
          <Button variant="outline" onClick={checkAvailability}>
            Verificar disponibilidad ahora
          </Button>
          {availability ? (
            <span className="text-sm text-muted-foreground">{availability}</span>
          ) : null}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Horarios y excepciones se configuran sobre el departamento; la disponibilidad refleja el
          horario vigente del servidor.
        </p>
      </section>

      <Dialog open={editing !== undefined} onOpenChange={(open) => !open && setEditing(undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Nuevo contacto' : 'Editar contacto'}</DialogTitle>
            <DialogDescription>Los datos se guardan en la empresa seleccionada.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="crm-phone">Teléfono</Label>
              <Input
                id="crm-phone"
                value={form.phone}
                onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                required
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="crm-name">Nombre</Label>
                <Input
                  id="crm-name"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="crm-lastname">Apellido</Label>
                <Input
                  id="crm-lastname"
                  value={form.lastName}
                  onChange={(e) => setForm((f) => ({ ...f, lastName: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="crm-email">Correo</Label>
              <Input
                id="crm-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              />
            </div>
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch disabled aria-label="Consentimiento (gestionado por el registro)" /> El
              consentimiento se registra en el alta del contacto.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(undefined)}>
              Cancelar
            </Button>
            <Button onClick={saveContact} disabled={saving || form.phone.trim().length < 6}>
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TenantCrmView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Contactos (CRM)"
      capabilityEnabled={isCrmAvailable(capabilities)}
      canRead={canReadCrm({ permissions })}
    >
      <TenantCrmInner />
    </TenantModuleGate>
  );
}
