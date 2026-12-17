'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  canReadCrm,
  createCrmDepartment,
  createCrmTag,
  deactivateCrmDepartment,
  deleteCrmTag,
  getCrmDepartmentAvailability,
  isCrmAvailable,
  listCrmDepartments,
  listCrmNeighborhoods,
  listCrmTags,
  updateCrmDepartment,
  updateCrmTag,
} from '@/lib/shared/tenant-crm-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function Gate({ moduleLabel, children }: { moduleLabel: string; children: React.ReactNode }) {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel={moduleLabel}
      capabilityEnabled={isCrmAvailable(capabilities)}
      canRead={canReadCrm({ permissions })}
    >
      {children}
    </TenantModuleGate>
  );
}

function DepartmentsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canWrite = gate.permissions.some((p) => p === 'tenant.crm.write');
  const [form, setForm] = useState({
    slug: '',
    name: '',
    description: '',
    keywords: '',
    schedule: '',
    exceptions: '',
  });
  const [availabilitySlug, setAvailabilitySlug] = useState('');
  const [availability, setAvailability] = useState<string | undefined>(undefined);
  const departments = useTenantFetch(gate, (tenantId, signal) =>
    listCrmDepartments(tenantId, { limit: 100 }, signal),
  );

  return (
    <div className="space-y-6 p-4 md:p-6">
      <h1 className="text-xl font-semibold">Departamentos</h1>
      {departments.loading ? (
        <Skeleton className="h-24 w-full" />
      ) : departments.error ? (
        <TenantErrorState message={departments.error} onRetry={departments.reload} />
      ) : (departments.data?.items.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin departamentos"
          description="No hay departamentos en esta empresa."
        />
      ) : (
        <ul className="space-y-2">
          {(departments.data?.items ?? []).map((department) => (
            <li
              key={department.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm"
            >
              <span className="font-medium">{department.name}</span>
              <Badge variant="outline">{department.slug}</Badge>
              <span className="text-muted-foreground">
                {department.isActive ? 'Activo' : 'Inactivo'}
              </span>
              <span className="text-xs text-muted-foreground">
                {department.keywords.join(', ') || 'sin palabras clave'}
              </span>
              {canWrite && department.isActive ? (
                <>
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={async () => {
                      if (!gate.tenantId) return;
                      const name = window.prompt('Nuevo nombre', department.name);
                      if (!name) return;
                      try {
                        await updateCrmDepartment(gate.tenantId, department.id, { name });
                        departments.reload();
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : 'No se pudo editar.');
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
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canWrite ? (
        <section
          className="grid gap-3 rounded-lg border p-4 md:grid-cols-3"
          aria-label="Crear departamento"
        >
          <div className="space-y-1">
            <Label htmlFor="dept-slug">Slug</Label>
            <Input
              id="dept-slug"
              value={form.slug}
              onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-name">Nombre</Label>
            <Input
              id="dept-name"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-desc">Descripción</Label>
            <Input
              id="dept-desc"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-keywords">Palabras clave (coma)</Label>
            <Input
              id="dept-keywords"
              value={form.keywords}
              onChange={(e) => setForm((f) => ({ ...f, keywords: e.target.value }))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-schedule">Horario (JSON)</Label>
            <Input
              id="dept-schedule"
              value={form.schedule}
              onChange={(e) => setForm((f) => ({ ...f, schedule: e.target.value }))}
              placeholder='[{"day":"MONDAY",...}]'
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dept-exceptions">Excepciones (JSON)</Label>
            <Input
              id="dept-exceptions"
              value={form.exceptions}
              onChange={(e) => setForm((f) => ({ ...f, exceptions: e.target.value }))}
            />
          </div>
          <Button
            variant="outline"
            disabled={!form.slug.trim() || !form.name.trim()}
            onClick={async () => {
              if (!gate.tenantId) return;
              try {
                const parseJson = (value: string) => (value.trim() ? JSON.parse(value) : undefined);
                await createCrmDepartment(gate.tenantId, {
                  slug: form.slug.trim(),
                  name: form.name.trim(),
                  ...(form.description.trim() ? { description: form.description.trim() } : {}),
                  ...(form.keywords.trim()
                    ? {
                        keywords: form.keywords
                          .split(',')
                          .map((k) => k.trim())
                          .filter(Boolean),
                      }
                    : {}),
                  schedule: parseJson(form.schedule),
                  scheduleExceptions: parseJson(form.exceptions),
                });
                setForm({
                  slug: '',
                  name: '',
                  description: '',
                  keywords: '',
                  schedule: '',
                  exceptions: '',
                });
                departments.reload();
                toast.success('Departamento creado');
              } catch (error) {
                toast.error(
                  error instanceof Error
                    ? error.message
                    : 'No se pudo crear. Revisá el JSON de horario/excepciones.',
                );
              }
            }}
          >
            Crear departamento
          </Button>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Slug para disponibilidad"
          placeholder="Slug"
          value={availabilitySlug}
          onChange={(e) => setAvailabilitySlug(e.target.value)}
          className="max-w-xs"
        />
        <Button
          variant="outline"
          onClick={async () => {
            if (!gate.tenantId || !availabilitySlug.trim()) return;
            try {
              const result = await getCrmDepartmentAvailability(
                gate.tenantId,
                availabilitySlug.trim(),
                new Date().toISOString(),
              );
              setAvailability(JSON.stringify(result));
            } catch (error) {
              setAvailability(error instanceof Error ? error.message : 'Sin disponibilidad');
            }
          }}
        >
          Verificar disponibilidad
        </Button>
        {availability ? (
          <span className="text-sm text-muted-foreground">{availability}</span>
        ) : null}
      </div>
    </div>
  );
}

function TagsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canWrite = gate.permissions.some((p) => p === 'tenant.crm.write');
  const [name, setName] = useState('');
  const tags = useTenantFetch(gate, (tenantId, signal) =>
    listCrmTags(tenantId, { limit: 100 }, signal),
  );

  return (
    <div className="space-y-6 p-4 md:p-6">
      <h1 className="text-xl font-semibold">Etiquetas</h1>
      {tags.loading ? (
        <Skeleton className="h-24 w-full" />
      ) : tags.error ? (
        <TenantErrorState message={tags.error} onRetry={tags.reload} />
      ) : (tags.data?.items.length ?? 0) === 0 ? (
        <TenantEmptyState title="Sin etiquetas" description="No hay etiquetas en esta empresa." />
      ) : (
        <ul className="flex flex-wrap gap-2">
          {(tags.data?.items ?? []).map((tag) => (
            <li
              key={tag.id}
              className="inline-flex items-center gap-2 rounded-md border px-2 py-1 text-sm"
            >
              <span>{tag.name}</span>
              {tag.color ? <Badge variant="secondary">{tag.color}</Badge> : null}
              {canWrite ? (
                <>
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={async () => {
                      if (!gate.tenantId) return;
                      const next = window.prompt('Nuevo nombre', tag.name);
                      if (!next || next === tag.name) return;
                      try {
                        await updateCrmTag(gate.tenantId, tag.id, { name: next });
                        tags.reload();
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : 'No se pudo editar.');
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
                      if (!window.confirm(`¿Eliminar la etiqueta ${tag.name}?`)) return;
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
        <div className="flex gap-2">
          <Input
            aria-label="Nueva etiqueta"
            placeholder="Nueva etiqueta"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="max-w-xs"
          />
          <Button
            variant="outline"
            disabled={name.trim().length < 2}
            onClick={async () => {
              if (!gate.tenantId) return;
              try {
                await createCrmTag(gate.tenantId, { name: name.trim() });
                setName('');
                tags.reload();
                toast.success('Etiqueta creada');
              } catch (error) {
                toast.error(error instanceof Error ? error.message : 'No se pudo crear.');
              }
            }}
          >
            Crear etiqueta
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function NeighborhoodsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const neighborhoods = useTenantFetch(gate, (tenantId, signal) =>
    listCrmNeighborhoods(tenantId, signal),
  );
  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">Territorio</h1>
        <p className="text-sm text-muted-foreground">
          Catálogo geográfico compartido, solo lectura.
        </p>
      </div>
      {neighborhoods.loading ? (
        <Skeleton className="h-24 w-full" />
      ) : neighborhoods.error ? (
        <TenantErrorState message={neighborhoods.error} onRetry={neighborhoods.reload} />
      ) : (neighborhoods.data?.length ?? 0) === 0 ? (
        <TenantEmptyState title="Sin barrios" description="El catálogo geográfico está vacío." />
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(neighborhoods.data ?? []).map((item) => (
            <li key={item.id} className="rounded-lg border p-3 text-sm">
              <span className="font-medium">{item.name}</span>
              <span className="block text-xs text-muted-foreground">
                {[item.postalCode, item.municipality].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TenantDepartmentsView() {
  return (
    <Gate moduleLabel="Departamentos (CRM)">
      <DepartmentsInner />
    </Gate>
  );
}

export function TenantTagsView() {
  return (
    <Gate moduleLabel="Etiquetas (CRM)">
      <TagsInner />
    </Gate>
  );
}

export function TenantNeighborhoodsView() {
  return (
    <Gate moduleLabel="Territorio (CRM)">
      <NeighborhoodsInner />
    </Gate>
  );
}
