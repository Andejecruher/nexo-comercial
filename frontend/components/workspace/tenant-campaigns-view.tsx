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
  canExecuteCampaigns,
  canReadCampaigns,
  createTenantCampaign,
  executeTenantCampaign,
  getTenantCampaign,
  getTenantCampaignResults,
  isCampaignsAvailable,
  listTenantCampaigns,
  type TenantCampaignAudience,
} from '@/lib/shared/tenant-campaigns-api';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

function parseCsv(text: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = lines[0]!.split(',').map((h) => h.trim());
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(',');
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] ?? '').trim();
    });
    return row;
  });
  return { headers, rows };
}

function TenantCampaignsInner() {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const canManage = gate.permissions.some((p) => p === 'tenant.campaigns.manage');
  const canExecute = canExecuteCampaigns({ permissions: gate.permissions });
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  const [audienceMode, setAudienceMode] = useState<'citizen' | 'csv'>('citizen');
  const [csvText, setCsvText] = useState('');
  const [form, setForm] = useState({
    name: '',
    purpose: '',
    lineId: '',
    templateId: '',
    consentConfirmed: false,
    citizenIds: '',
  });
  const [executing, setExecuting] = useState(false);

  const campaigns = useTenantFetch(
    gate,
    (tenantId, signal) => listTenantCampaigns(tenantId, { page }, signal),
    [page],
  );
  const detail = useTenantFetch(
    gate,
    (tenantId, signal) =>
      selectedId
        ? getTenantCampaign(tenantId, selectedId, { page: 1 }, signal)
        : Promise.reject(new Error('Sin selección')),
    [selectedId],
  );
  const results = useTenantFetch(
    gate,
    (tenantId, signal) =>
      selectedId
        ? getTenantCampaignResults(tenantId, selectedId, signal)
        : Promise.reject(new Error('Sin selección')),
    [selectedId],
  );

  const save = async () => {
    if (!gate.tenantId) return;
    let audience: TenantCampaignAudience;
    if (audienceMode === 'citizen') {
      const citizenIds = form.citizenIds
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (citizenIds.length === 0) {
        toast.error('Indicá al menos un ID de contacto en la audiencia.');
        return;
      }
      audience = { source: 'citizen', citizenIds };
    } else {
      const { headers, rows } = parseCsv(csvText);
      const phoneColumn = headers.find((h) => /tel|phone|movil|móvil/i.test(h)) ?? headers[0];
      if (!phoneColumn || rows.length === 0) {
        toast.error('El CSV necesita encabezado y al menos una fila.');
        return;
      }
      audience = { source: 'csv', phoneColumn, rows };
    }
    try {
      const created = await createTenantCampaign(
        gate.tenantId,
        {
          name: form.name.trim(),
          purpose: form.purpose.trim(),
          lineId: form.lineId.trim(),
          templateId: form.templateId.trim(),
          consentConfirmed: true,
          mappings: {},
          audience,
        },
        crypto.randomUUID(),
      );
      toast.success(`Campaña creada (${created.total} destinatarios). No se envió nada.`);
      setCreating(false);
      campaigns.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo crear la campaña.');
    }
  };

  const execute = async () => {
    if (!gate.tenantId || !selectedId) return;
    if (
      !window.confirm(
        '¿Autorizar la ejecución? El gate operativo del servidor decide si puede despachar; “preparado” no significa enviado.',
      )
    )
      return;
    setExecuting(true);
    try {
      const result = await executeTenantCampaign(gate.tenantId, selectedId, crypto.randomUUID());
      toast.success(
        `Ejecución ${result.status}: ${result.preparedRecipients} preparados, ${result.blockedRecipients} bloqueados.`,
      );
      detail.reload();
      results.reload();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'La ejecución fue rechazada por el servidor.',
      );
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Campañas</h1>
          <p className="text-sm text-muted-foreground">
            Campañas de la empresa seleccionada. Crear no envía mensajes.
          </p>
        </div>
        {canManage ? (
          <Button onClick={() => setCreating(true)}>Nueva campaña</Button>
        ) : (
          <Badge variant="secondary">Solo lectura</Badge>
        )}
      </div>

      {campaigns.loading ? (
        <div className="space-y-2" aria-label="Cargando campañas">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : campaigns.error ? (
        <TenantErrorState message={campaigns.error} onRetry={campaigns.reload} />
      ) : (campaigns.data?.rows.length ?? 0) === 0 ? (
        <TenantEmptyState
          title="Sin campañas"
          description="Todavía no hay campañas en esta empresa."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50 text-left">
                <th className="p-3">Campaña</th>
                <th className="p-3">Estado</th>
                <th className="p-3">Destinatarios</th>
                <th className="p-3">Creada</th>
                <th className="p-3">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {(campaigns.data?.rows ?? []).map((campaign) => (
                <tr key={campaign.id} className="border-b last:border-0">
                  <td className="p-3">
                    <button
                      type="button"
                      className="font-medium underline-offset-2 hover:underline"
                      onClick={() => setSelectedId(campaign.id)}
                    >
                      {campaign.name}
                    </button>
                    <div className="text-xs text-muted-foreground">{campaign.purpose}</div>
                  </td>
                  <td className="p-3">
                    <Badge variant="outline">{campaign.status}</Badge>
                  </td>
                  <td className="p-3">{campaign.total}</td>
                  <td className="p-3">{new Date(campaign.createdAt).toLocaleDateString()}</td>
                  <td className="p-3">
                    <button
                      type="button"
                      className="text-sm font-medium underline-offset-2 hover:underline"
                      onClick={() => setSelectedId(campaign.id)}
                    >
                      Ver detalle
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {campaigns.data &&
      campaigns.data.page < Math.ceil(campaigns.data.total / campaigns.data.pageSize) ? (
        <Button variant="outline" onClick={() => setPage((p) => p + 1)}>
          Siguiente página
        </Button>
      ) : null}

      {selectedId ? (
        <section className="rounded-lg border p-4" aria-label="Detalle de campaña">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{detail.data?.name ?? 'Campaña'}</h2>
            <div className="flex gap-2">
              {canExecute ? (
                <Button variant="outline" disabled={executing} onClick={execute}>
                  Autorizar ejecución
                </Button>
              ) : (
                <Badge variant="secondary">Ejecución sin permiso</Badge>
              )}
              <Button variant="ghost" size="sm" onClick={() => setSelectedId(undefined)}>
                Cerrar
              </Button>
            </div>
          </div>
          {detail.loading ? (
            <Skeleton className="mt-3 h-24 w-full" />
          ) : detail.error ? (
            <TenantErrorState message={detail.error} onRetry={detail.reload} />
          ) : detail.data ? (
            <>
              <div className="mt-3 flex flex-wrap gap-2 text-sm">
                <Badge variant="outline">Estado: {detail.data.status}</Badge>
                <Badge variant="secondary">Total: {detail.data.total}</Badge>
                <Badge variant="outline">Enviados: {detail.data.sentTotal}</Badge>
                <Badge variant="outline">Entregados: {detail.data.deliveredTotal}</Badge>
                <Badge variant="outline">Inciertos: {detail.data.uncertain}</Badge>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Los conteos de destinatarios son agregados del servidor; el despacho real depende
                del gate operativo y no se afirma desde esta pantalla.
              </p>
              <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto text-sm">
                {detail.data.recipients.map((recipient) => (
                  <li key={recipient.id} className="flex flex-wrap gap-2">
                    <span className="font-mono text-xs">{recipient.phone}</span>
                    <Badge variant="outline">{recipient.status}</Badge>
                    <Badge variant="secondary">{recipient.dispatchState}</Badge>
                    {recipient.errorCode ? (
                      <span className="text-xs text-destructive">{recipient.errorCode}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {results.data ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  Cobertura de audiencia:{' '}
                  {results.data.rates.audienceCoverage === null
                    ? '—'
                    : `${Math.round(results.data.rates.audienceCoverage * 100)}%`}{' '}
                  · Aceptación:{' '}
                  {results.data.rates.acceptance === null
                    ? '—'
                    : `${Math.round(results.data.rates.acceptance * 100)}%`}{' '}
                  · Entrega:{' '}
                  {results.data.rates.delivery === null
                    ? '—'
                    : `${Math.round(results.data.rates.delivery * 100)}%`}
                </p>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      <Dialog open={creating} onOpenChange={(open) => !open && setCreating(false)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nueva campaña</DialogTitle>
            <DialogDescription>
              La creación no envía mensajes. Revisá la audiencia y el consentimiento.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="campaign-name">Nombre</Label>
              <Input
                id="campaign-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="campaign-purpose">Propósito</Label>
              <Input
                id="campaign-purpose"
                value={form.purpose}
                onChange={(e) => setForm((f) => ({ ...f, purpose: e.target.value }))}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="campaign-line">Línea autorizada (ID)</Label>
                <Input
                  id="campaign-line"
                  value={form.lineId}
                  onChange={(e) => setForm((f) => ({ ...f, lineId: e.target.value }))}
                  placeholder="UUID de la línea"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="campaign-template">Plantilla (ID)</Label>
                <Input
                  id="campaign-template"
                  value={form.templateId}
                  onChange={(e) => setForm((f) => ({ ...f, templateId: e.target.value }))}
                  placeholder="ID de plantilla"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="campaign-audience-mode">Audiencia</Label>
              <select
                id="campaign-audience-mode"
                className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                value={audienceMode}
                onChange={(e) => setAudienceMode(e.target.value as 'citizen' | 'csv')}
              >
                <option value="citizen">Contactos de la empresa (IDs)</option>
                <option value="csv">Importar CSV</option>
              </select>
            </div>
            {audienceMode === 'citizen' ? (
              <div className="space-y-1">
                <Label htmlFor="campaign-citizen-ids">IDs de contactos (separados por coma)</Label>
                <Input
                  id="campaign-citizen-ids"
                  value={form.citizenIds}
                  onChange={(e) => setForm((f) => ({ ...f, citizenIds: e.target.value }))}
                />
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor="campaign-csv">CSV (encabezado + filas)</Label>
                <Input
                  id="campaign-csv-file"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setCsvText(await file.text());
                  }}
                />
                <textarea
                  id="campaign-csv"
                  className="min-h-24 w-full rounded-md border bg-background p-2 text-sm"
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={'telefono,nombre\n5215500000000,Ana'}
                />
              </div>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={form.consentConfirmed}
                onChange={(e) => setForm((f) => ({ ...f, consentConfirmed: e.target.checked }))}
              />
              Confirmo que la audiencia otorgó consentimiento para recibir esta campaña.
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              Cancelar
            </Button>
            <Button
              onClick={save}
              disabled={
                !form.name.trim() ||
                !form.purpose.trim() ||
                !form.lineId.trim() ||
                !form.templateId.trim() ||
                !form.consentConfirmed
              }
            >
              Crear campaña
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TenantCampaignsView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  return (
    <TenantModuleGate
      moduleLabel="Campañas"
      capabilityEnabled={isCampaignsAvailable(capabilities)}
      canRead={canReadCampaigns({ permissions })}
    >
      <TenantCampaignsInner />
    </TenantModuleGate>
  );
}
