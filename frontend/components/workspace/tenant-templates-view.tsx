'use client';

import { useState } from 'react';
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
  canReadTemplates,
  createTenantTemplate,
  deleteTenantTemplate,
  getTenantTemplateAnalytics,
  isTemplatesAvailable,
  listTenantTemplateLines,
  listTenantTemplates,
} from '@/lib/shared/tenant-templates-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function TenantTemplatesInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canManage = gate.permissions.some((p) => p === 'tenant.templates.manage');
  const [lineId, setLineId] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  const [analyticsFor, setAnalyticsFor] = useState<string | undefined>(undefined);
  const [analytics, setAnalytics] = useState<string | undefined>(undefined);
  const [form, setForm] = useState({ name: '', language: 'es', category: 'UTILITY', body: '' });

  const lines = useTenantFetch(gate, (tenantId, signal) =>
    listTenantTemplateLines(tenantId, signal),
  );
  const effectiveLineId = lineId ?? lines.data?.[0]?.id;

  const templates = useTenantFetch(
    gate,
    (tenantId, signal) =>
      effectiveLineId
        ? listTenantTemplates(tenantId, effectiveLineId, { limit: 50 }, signal)
        : Promise.reject(new Error('Sin línea seleccionada')),
    [effectiveLineId],
  );

  const save = async () => {
    if (!gate.tenantId || !effectiveLineId) return;
    try {
      await createTenantTemplate(gate.tenantId, effectiveLineId, {
        name: form.name.trim(),
        language: form.language as 'es' | 'es_MX' | 'en_US' | 'pt_BR',
        category: form.category as 'MARKETING' | 'UTILITY' | 'AUTHENTICATION',
        parameterFormat: 'POSITIONAL',
        headerType: 'NONE',
        body: form.body.trim(),
        examples: {},
        buttons: [],
      });
      toast.success('Plantilla creada');
      setCreating(false);
      templates.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo crear la plantilla.');
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Plantillas</h1>
          <p className="text-sm text-muted-foreground">
            Plantillas de mensajes de la empresa seleccionada.
          </p>
        </div>
        {canManage ? (
          <Button disabled={!effectiveLineId} onClick={() => setCreating(true)}>
            Nueva plantilla
          </Button>
        ) : (
          <Badge variant="secondary">Solo lectura</Badge>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor="template-line">Línea de comunicación</Label>
        {lines.loading ? (
          <Skeleton className="h-9 max-w-sm" />
        ) : lines.error ? (
          <TenantErrorState message={lines.error} onRetry={lines.reload} />
        ) : (lines.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            No hay líneas autorizadas para esta empresa.
          </p>
        ) : (
          <select
            id="template-line"
            className="h-9 w-full max-w-sm rounded-md border bg-background px-2 text-sm"
            value={effectiveLineId}
            onChange={(e) => setLineId(e.target.value)}
          >
            {(lines.data ?? []).map((line) => (
              <option key={line.id} value={line.id}>
                {line.name} {line.phone ? `· ${line.phone}` : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {!effectiveLineId ? null : templates.loading ? (
        <div className="space-y-2" aria-label="Cargando plantillas">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : templates.error ? (
        <TenantErrorState message={templates.error} onRetry={templates.reload} />
      ) : (templates.data?.data.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin plantillas"
          description="No hay plantillas en la línea seleccionada."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="p-3">Plantilla</th>
                <th className="p-3">Idioma</th>
                <th className="p-3">Categoría</th>
                <th className="p-3">Estado</th>
                <th className="p-3">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {(templates.data?.data ?? []).map((template) => (
                <tr key={template.id} className="border-b last:border-0">
                  <td className="p-3 font-medium">{template.name}</td>
                  <td className="p-3">{template.language}</td>
                  <td className="p-3">{template.category}</td>
                  <td className="p-3">
                    <Badge variant="outline">{template.status}</Badge>
                    {template.rejected_reason ? (
                      <span className="ml-2 text-xs text-destructive">
                        {template.rejected_reason}
                      </span>
                    ) : null}
                  </td>
                  <td className="p-3">
                    <div className="flex flex-wrap gap-3">
                      <button
                        type="button"
                        className="text-sm font-medium underline-offset-2 hover:underline"
                        onClick={async () => {
                          if (!gate.tenantId || !effectiveLineId) return;
                          setAnalyticsFor(template.id);
                          try {
                            const result = await getTenantTemplateAnalytics(
                              gate.tenantId,
                              effectiveLineId,
                              template.id,
                            );
                            setAnalytics(JSON.stringify(result));
                          } catch (error) {
                            setAnalytics(error instanceof Error ? error.message : 'Sin analítica');
                          }
                        }}
                      >
                        Analítica
                      </button>
                      {canManage ? (
                        <button
                          type="button"
                          className="text-sm font-medium text-destructive underline-offset-2 hover:underline"
                          onClick={async () => {
                            if (!gate.tenantId || !effectiveLineId) return;
                            if (!window.confirm(`¿Eliminar la plantilla ${template.name}?`)) return;
                            try {
                              await deleteTenantTemplate(
                                gate.tenantId,
                                effectiveLineId,
                                template.name,
                              );
                              toast.success('Plantilla eliminada');
                              templates.reload();
                            } catch (error) {
                              toast.error(
                                error instanceof Error ? error.message : 'No se pudo eliminar.',
                              );
                            }
                          }}
                        >
                          Eliminar
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {analyticsFor ? (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground">
          Analítica ({analyticsFor}): {analytics ?? '…'}
        </p>
      ) : null}

      <Dialog open={creating} onOpenChange={(open) => !open && setCreating(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nueva plantilla</DialogTitle>
            <DialogDescription>
              Se crea sobre la línea seleccionada de esta empresa.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="tpl-name">Nombre</Label>
              <Input
                id="tpl-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="tpl-language">Idioma</Label>
                <select
                  id="tpl-language"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={form.language}
                  onChange={(e) => setForm((f) => ({ ...f, language: e.target.value }))}
                >
                  <option value="es">Español</option>
                  <option value="es_MX">Español (MX)</option>
                  <option value="en_US">English (US)</option>
                  <option value="pt_BR">Português (BR)</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-category">Categoría</Label>
                <select
                  id="tpl-category"
                  className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={form.category}
                  onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                >
                  <option>MARKETING</option>
                  <option>UTILITY</option>
                  <option>AUTHENTICATION</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="tpl-body">Cuerpo</Label>
              <textarea
                id="tpl-body"
                className="min-h-24 w-full rounded-md border bg-background p-2 text-sm"
                value={form.body}
                onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              Cancelar
            </Button>
            <Button disabled={!form.name.trim() || !form.body.trim()} onClick={save}>
              Crear plantilla
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TenantTemplatesView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Plantillas"
      capabilityEnabled={isTemplatesAvailable(capabilities)}
      canRead={canReadTemplates({ permissions })}
    >
      <TenantTemplatesInner />
    </TenantModuleGate>
  );
}
