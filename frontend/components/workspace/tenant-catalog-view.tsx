'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Archive,
  Copy,
  Eye,
  ImagePlus,
  LayoutGrid,
  Link2,
  Package,
  Pencil,
  Plus,
  Send,
  Settings,
  Store,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  useTenantFetch,
  useTenantGate,
  describeTenantError,
} from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import {
  canManageCatalog,
  canPublishCatalog,
  canReadCatalog,
  createCatalogItem,
  deleteCatalogImage,
  getCatalogDashboard,
  getCatalogItem,
  getCatalogSettings,
  isCatalogAvailable,
  listCatalogCategories,
  listCatalogItems,
  listCatalogProducts,
  previewCatalogItem,
  saveCatalogSettings,
  setCatalogActive,
  transitionCatalogItem,
  updateCatalogImage,
  updateCatalogItem,
  updateCatalogVariant,
  uploadCatalogImage,
  type CatalogAvailability,
  type CatalogInventoryProduct,
  type CatalogItem,
  type CatalogItemStatus,
  type CatalogSettings,
  type PublicCatalogItem,
} from '@/lib/shared/tenant-catalog-api';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

const inputCls =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring/40 disabled:opacity-50';
const labelCls = 'text-xs font-medium text-muted-foreground';

const STATUS_LABEL: Record<CatalogItemStatus, string> = {
  draft: 'Borrador',
  published: 'Publicado',
  unpublished: 'Despublicado',
  archived: 'Archivado',
};

const AVAILABILITY_LABEL: Record<CatalogAvailability, string> = {
  available: 'Disponible',
  out_of_stock: 'Agotado',
  on_request: 'Bajo consulta',
  unavailable: 'No disponible',
};

function availabilityVariant(
  availability: CatalogAvailability,
): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (availability === 'available') return 'default';
  if (availability === 'out_of_stock') return 'destructive';
  if (availability === 'on_request') return 'secondary';
  return 'outline';
}

/** Exact minor units → readable amount without floating point. */
export function formatMinor(amountMinor: string | undefined, currency: string): string {
  if (amountMinor === undefined) return '—';
  const digits = amountMinor.replace(/^0+(?=\d)/, '').padStart(3, '0');
  return `${currency} ${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function TenantCatalogView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  const workspace = { permissions };
  return (
    <TenantModuleGate
      moduleLabel="Catálogo comercial"
      capabilityEnabled={isCatalogAvailable(capabilities)}
      canRead={canReadCatalog(workspace)}
    >
      <TenantCatalogInner
        canManage={canManageCatalog(workspace)}
        canPublish={canPublishCatalog(workspace)}
      />
    </TenantModuleGate>
  );
}

function TenantCatalogInner({
  canManage,
  canPublish,
}: {
  canManage: boolean;
  canPublish: boolean;
}) {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const [statusFilter, setStatusFilter] = useState<CatalogItemStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(undefined);

  const dashboard = useTenantFetch(
    gate,
    (tenantId, signal) => getCatalogDashboard(tenantId, signal),
    [],
  );
  const settings = useTenantFetch(
    gate,
    (tenantId, signal) => getCatalogSettings(tenantId, signal),
    [],
  );
  const items = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listCatalogItems(
        tenantId,
        {
          status: statusFilter === 'all' ? undefined : statusFilter,
          search: search || undefined,
          limit: 50,
        },
        signal,
      ),
    [statusFilter, search],
  );
  const products = useTenantFetch(
    gate,
    (tenantId, signal) => listCatalogProducts(tenantId, {}, signal),
    [],
  );
  const categories = useTenantFetch(
    gate,
    (tenantId, signal) => listCatalogCategories(tenantId, signal),
    [],
  );
  const selected = useTenantFetch(
    gate,
    (tenantId, signal) =>
      selectedItemId
        ? getCatalogItem(tenantId, selectedItemId, signal)
        : Promise.resolve(undefined),
    [selectedItemId],
  );

  const catalog = settings.data?.catalog ?? dashboard.data?.catalog;
  const reloadAll = () => {
    dashboard.reload();
    settings.reload();
    items.reload();
    products.reload();
    categories.reload();
    selected.reload();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Store className="size-5" /> Catálogo comercial
          </h1>
          <p className="text-sm text-muted-foreground">
            Publicá productos y servicios de tu inventario en un escaparate propio por empresa.
          </p>
        </div>
        {catalog ? (
          <Badge variant={catalog.isActive ? 'default' : 'secondary'}>
            {catalog.isActive ? 'Escaparate activo' : 'Escaparate inactivo'}
          </Badge>
        ) : null}
      </div>

      <Tabs defaultValue="items">
        <TabsList>
          <TabsTrigger value="items">
            <LayoutGrid className="mr-1 size-4" /> Publicaciones
          </TabsTrigger>
          <TabsTrigger value="settings">
            <Settings className="mr-1 size-4" /> Configuración
          </TabsTrigger>
          <TabsTrigger value="new">
            <Plus className="mr-1 size-4" /> Nueva publicación
          </TabsTrigger>
        </TabsList>

        <TabsContent value="items" className="space-y-4">
          {dashboard.loading ? (
            <Skeleton className="h-24 w-full" />
          ) : dashboard.error ? (
            <TenantErrorState message={dashboard.error} onRetry={dashboard.reload} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(
                [
                  ['Publicadas', dashboard.data?.counts.published ?? 0],
                  ['Borradores', dashboard.data?.counts.draft ?? 0],
                  ['Despublicadas', dashboard.data?.counts.unpublished ?? 0],
                  ['Archivadas', dashboard.data?.counts.archived ?? 0],
                ] as const
              ).map(([label, value]) => (
                <Card key={label}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium text-muted-foreground">
                      {label}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-2xl font-semibold">{value}</p>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          <Card>
            <CardHeader className="gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-base">Publicaciones</CardTitle>
                <CardDescription>
                  El stock se lee del inventario; acá solo se administra lo comercial.
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  className={`${inputCls} w-auto`}
                  value={statusFilter}
                  onChange={(event) =>
                    setStatusFilter(event.target.value as CatalogItemStatus | 'all')
                  }
                  aria-label="Filtrar por estado"
                >
                  <option value="all">Todos los estados</option>
                  {Object.entries(STATUS_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <Input
                  className="w-48"
                  placeholder="Buscar…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {items.loading ? (
                <Skeleton className="h-20 w-full" />
              ) : items.error ? (
                <TenantErrorState message={items.error} onRetry={items.reload} />
              ) : (items.data?.items.length ?? 0) === 0 ? (
                <TenantEmptyState
                  title="Sin publicaciones"
                  description="Creá una publicación desde un producto de tu inventario."
                />
              ) : (
                items.data?.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedItemId(item.id)}
                    className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-left text-sm transition hover:bg-muted/50 ${
                      selectedItemId === item.id ? 'border-primary' : ''
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Package className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium">{item.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {item.productName}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{STATUS_LABEL[item.status]}</Badge>
                      <Badge variant={availabilityVariant(item.availability)}>
                        {AVAILABILITY_LABEL[item.availability]}
                      </Badge>
                      {item.minPriceMinor !== undefined ? (
                        <span className="text-xs text-muted-foreground">
                          {formatMinor(item.minPriceMinor, item.currency)}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">Sin precio</span>
                      )}
                    </span>
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          {selectedItemId ? (
            <ItemEditor
              item={selected.data}
              loading={selected.loading}
              error={selected.error}
              canManage={canManage}
              canPublish={canPublish}
              publicPath={catalog?.publicPath}
              onReload={() => {
                selected.reload();
                items.reload();
                dashboard.reload();
              }}
              onClose={() => setSelectedItemId(undefined)}
            />
          ) : null}
        </TabsContent>

        <TabsContent value="settings" className="space-y-4">
          <SettingsPanel
            catalog={catalog}
            loading={settings.loading}
            error={settings.error}
            canManage={canManage}
            canPublish={canPublish}
            onSaved={reloadAll}
          />
        </TabsContent>

        <TabsContent value="new" className="space-y-4">
          <NewItemPanel
            products={products.data?.items ?? []}
            categories={categories.data?.items ?? []}
            loading={products.loading}
            error={products.error}
            canManage={canManage}
            onCreated={(item) => {
              toast.success('Publicación creada como borrador.');
              setSelectedItemId(item.id);
              items.reload();
              dashboard.reload();
            }}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function SettingsPanel({
  catalog,
  loading,
  error,
  canManage,
  canPublish,
  onSaved,
}: {
  catalog: CatalogSettings | undefined;
  loading: boolean;
  error: string | undefined;
  canManage: boolean;
  canPublish: boolean;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId) ?? '';

  if (loading) return <Skeleton className="h-48 w-full" />;
  if (error) return <TenantErrorState message={error} onRetry={onSaved} />;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Configuración del escaparate</CardTitle>
        <CardDescription>
          El branding (colores y logotipo) proviene de la configuración de la empresa.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <CatalogSettingsForm
          catalog={catalog}
          canManage={canManage}
          saving={saving}
          onSubmit={async (tenantId, input) => {
            setSaving(true);
            try {
              await saveCatalogSettings(tenantId, input);
              toast.success('Configuración guardada.');
              onSaved();
            } catch (cause) {
              toast.error(cause instanceof Error ? cause.message : 'No se pudo guardar.');
            } finally {
              setSaving(false);
            }
          }}
        />
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
          <Button
            variant={catalog?.isActive ? 'outline' : 'default'}
            disabled={!canPublish || !catalog || toggling}
            onClick={async () => {
              if (!catalog) return;
              setToggling(true);
              try {
                await setCatalogActive(tenantId, !catalog.isActive);
                toast.success(catalog.isActive ? 'Escaparate cerrado.' : 'Escaparate abierto.');
                onSaved();
              } catch (cause) {
                toast.error(cause instanceof Error ? cause.message : 'No se pudo cambiar.');
              } finally {
                setToggling(false);
              }
            }}
          >
            {catalog?.isActive ? 'Cerrar escaparate' : 'Abrir escaparate'}
          </Button>
          {!canPublish ? (
            <span className="text-xs text-muted-foreground">
              Necesitás el permiso de publicación para abrir o cerrar el escaparate.
            </span>
          ) : null}
          {catalog ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const url = `${window.location.origin}${catalog.publicPath}`;
                void navigator.clipboard?.writeText(url);
                toast.success('Enlace copiado.');
              }}
            >
              <Copy className="mr-1 size-4" /> Copiar enlace
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function CatalogSettingsForm({
  catalog,
  canManage,
  saving,
  onSubmit,
}: {
  catalog: CatalogSettings | undefined;
  canManage: boolean;
  saving: boolean;
  onSubmit: (
    tenantId: string,
    input: {
      name: string;
      description?: string;
      publicSlug: string;
      contactEmail?: string;
      contactPhone?: string;
      whatsappPhone?: string;
      showPrices: boolean;
      outOfStockBehavior: 'show_unavailable' | 'hide';
    },
  ) => Promise<void>;
}) {
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId) ?? '';
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void onSubmit(tenantId, {
          name: String(form.get('name') ?? '').trim(),
          description: String(form.get('description') ?? '').trim() || undefined,
          publicSlug: String(form.get('publicSlug') ?? '').trim(),
          contactEmail: String(form.get('contactEmail') ?? '').trim() || undefined,
          contactPhone: String(form.get('contactPhone') ?? '').trim() || undefined,
          whatsappPhone: String(form.get('whatsappPhone') ?? '').trim() || undefined,
          showPrices: form.get('showPrices') === 'on',
          outOfStockBehavior:
            form.get('outOfStockBehavior') === 'hide' ? 'hide' : 'show_unavailable',
        });
      }}
    >
      <label className="space-y-1">
        <span className={labelCls}>Nombre comercial</span>
        <Input name="name" defaultValue={catalog?.name ?? ''} required disabled={!canManage} />
      </label>
      <label className="space-y-1">
        <span className={labelCls}>Slug público</span>
        <Input
          name="publicSlug"
          defaultValue={catalog?.publicSlug ?? ''}
          placeholder="mi-empresa"
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          required
          disabled={!canManage}
        />
      </label>
      <label className="space-y-1 sm:col-span-2">
        <span className={labelCls}>Descripción</span>
        <Textarea
          name="description"
          defaultValue={catalog?.description ?? ''}
          rows={2}
          disabled={!canManage}
        />
      </label>
      <label className="space-y-1">
        <span className={labelCls}>Correo comercial público</span>
        <Input
          name="contactEmail"
          type="email"
          defaultValue={catalog?.contactEmail ?? ''}
          disabled={!canManage}
        />
      </label>
      <label className="space-y-1">
        <span className={labelCls}>Teléfono comercial público</span>
        <Input
          name="contactPhone"
          defaultValue={catalog?.contactPhone ?? ''}
          disabled={!canManage}
        />
      </label>
      <label className="space-y-1">
        <span className={labelCls}>WhatsApp comercial (solo dígitos, + opcional)</span>
        <Input
          name="whatsappPhone"
          defaultValue={catalog?.whatsappPhone ?? ''}
          placeholder="+5215500000000"
          disabled={!canManage}
        />
      </label>
      <label className="space-y-1">
        <span className={labelCls}>Productos agotados</span>
        <select
          name="outOfStockBehavior"
          className={inputCls}
          defaultValue={catalog?.outOfStockBehavior ?? 'show_unavailable'}
          disabled={!canManage}
        >
          <option value="show_unavailable">Mostrar como agotado</option>
          <option value="hide">Ocultar del escaparate</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="showPrices"
          defaultChecked={catalog?.showPrices ?? true}
          disabled={!canManage}
        />
        Mostrar precios en el escaparate
      </label>
      <div className="sm:col-span-2">
        <Button type="submit" disabled={!canManage || saving}>
          {saving ? 'Guardando…' : 'Guardar configuración'}
        </Button>
      </div>
    </form>
  );
}

function NewItemPanel({
  products,
  categories,
  loading,
  error,
  canManage,
  onCreated,
}: {
  products: CatalogInventoryProduct[];
  categories: Array<{ id: string; name: string; isActive: boolean }>;
  loading: boolean;
  error: string | undefined;
  canManage: boolean;
  onCreated: (item: CatalogItem) => void;
}) {
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId) ?? '';
  const [productId, setProductId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [priceVisibility, setPriceVisibility] = useState<'visible' | 'hidden' | 'on_request'>(
    'visible',
  );
  const [variantIds, setVariantIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const product = useMemo(
    () => products.find((candidate) => candidate.id === productId),
    [products, productId],
  );

  if (loading) return <Skeleton className="h-48 w-full" />;
  if (error) return <TenantErrorState message={error} />;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Nueva publicación</CardTitle>
        <CardDescription>
          Elegí un producto del inventario. Se crea como borrador; después configurás precio,
          variantes e imágenes.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!productId || !canManage) return;
            setCreating(true);
            try {
              const item = await createCatalogItem(tenantId, {
                productId,
                title: title.trim() || product?.name || 'Publicación',
                description: description.trim() || undefined,
                categoryId: categoryId || undefined,
                priceVisibility,
                variantIds: variantIds.length > 0 ? variantIds : undefined,
              });
              onCreated(item);
              setProductId('');
              setTitle('');
              setDescription('');
              setCategoryId('');
              setVariantIds([]);
            } catch (cause) {
              toast.error(cause instanceof Error ? cause.message : 'No se pudo crear.');
            } finally {
              setCreating(false);
            }
          }}
        >
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>Producto de inventario</span>
            <select
              className={inputCls}
              value={productId}
              onChange={(event) => {
                setProductId(event.target.value);
                const chosen = products.find((candidate) => candidate.id === event.target.value);
                setTitle(chosen?.name ?? '');
                setCategoryId(chosen?.categoryId ?? '');
                setVariantIds(chosen?.variants.map((variant) => variant.id) ?? []);
              }}
              required
              disabled={!canManage}
            >
              <option value="">Seleccioná un producto…</option>
              {products.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} ({candidate.kind === 'service' ? 'servicio' : 'físico'})
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelCls}>Título comercial</span>
            <Input value={title} onChange={(event) => setTitle(event.target.value)} required />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>Categoría</span>
            <select
              className={inputCls}
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
            >
              <option value="">Sin categoría</option>
              {categories
                .filter((category) => category.isActive)
                .map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>Descripción comercial</span>
            <Textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
            />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>Visibilidad de precio</span>
            <select
              className={inputCls}
              value={priceVisibility}
              onChange={(event) =>
                setPriceVisibility(event.target.value as 'visible' | 'hidden' | 'on_request')
              }
            >
              <option value="visible">Mostrar precio</option>
              <option value="on_request">Precio bajo consulta</option>
              <option value="hidden">Ocultar precio</option>
            </select>
          </label>
          {product ? (
            <fieldset className="space-y-1 sm:col-span-2">
              <legend className={labelCls}>Variantes incluidas</legend>
              <div className="flex flex-wrap gap-3">
                {product.variants.map((variant) => (
                  <label key={variant.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={variantIds.includes(variant.id)}
                      onChange={(event) =>
                        setVariantIds((current) =>
                          event.target.checked
                            ? [...current, variant.id]
                            : current.filter((id) => id !== variant.id),
                        )
                      }
                    />
                    {variant.label} · {variant.sku}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <div className="sm:col-span-2">
            <Button type="submit" disabled={!canManage || creating || !productId}>
              <Plus className="mr-1 size-4" />
              {creating ? 'Creando…' : 'Crear borrador'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function ItemEditor({
  item,
  loading,
  error,
  canManage,
  canPublish,
  publicPath,
  onReload,
  onClose,
}: {
  item: CatalogItem | undefined;
  loading: boolean;
  error: string | undefined;
  canManage: boolean;
  canPublish: boolean;
  publicPath: string | undefined;
  onReload: () => void;
  onClose: () => void;
}) {
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId) ?? '';
  const [preview, setPreview] = useState<PublicCatalogItem | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  if (loading) return <Skeleton className="h-64 w-full" />;
  if (error) return <TenantErrorState message={describeTenantError(error)} onRetry={onReload} />;
  if (!item) return null;

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(message);
      onReload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'No se pudo completar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Pencil className="size-4" /> {item.title}
          </CardTitle>
          <CardDescription>
            Producto de inventario: {item.productName} ·{' '}
            {item.productKind === 'service' ? 'servicio' : 'físico'} · slug público{' '}
            <code>{item.slug}</code>
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(
                () => previewCatalogItem(tenantId, item.id).then(setPreview),
                'Vista previa generada.',
              )
            }
          >
            <Eye className="mr-1 size-4" /> Vista previa
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !canPublish || item.status === 'archived'}
            onClick={() =>
              void run(
                () =>
                  transitionCatalogItem(
                    tenantId,
                    item.id,
                    item.status === 'published' ? 'unpublish' : 'publish',
                  ),
                item.status === 'published'
                  ? 'Publicación despublicada.'
                  : 'Publicación publicada.',
              )
            }
          >
            {item.status === 'published' ? (
              <>
                <Undo2 className="mr-1 size-4" /> Despublicar
              </>
            ) : (
              <>
                <Send className="mr-1 size-4" /> Publicar
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || !canPublish || item.status === 'archived'}
            onClick={() =>
              void run(
                () => transitionCatalogItem(tenantId, item.id, 'archive'),
                'Publicación archivada.',
              )
            }
          >
            <Archive className="mr-1 size-4" /> Archivar
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cerrar
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant="outline">{STATUS_LABEL[item.status]}</Badge>
          <Badge variant={availabilityVariant(item.availability)}>
            {AVAILABILITY_LABEL[item.availability]}
          </Badge>
          {publicPath ? (
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => {
                const url = `${window.location.origin}${publicPath}`;
                void navigator.clipboard?.writeText(url);
                toast.success('Enlace del catálogo copiado.');
              }}
            >
              <Link2 className="mr-1 size-4" /> Copiar enlace del catálogo
            </Button>
          ) : null}
        </div>

        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void run(
              () =>
                updateCatalogItem(tenantId, item.id, {
                  title: String(form.get('title') ?? '').trim(),
                  description: String(form.get('description') ?? '').trim() || null,
                  priceVisibility: form.get('priceVisibility') as
                    | 'visible'
                    | 'hidden'
                    | 'on_request',
                  isFeatured: form.get('isFeatured') === 'on',
                }),
              'Datos comerciales guardados.',
            );
          }}
        >
          <label className="space-y-1">
            <span className={labelCls}>Título comercial</span>
            <Input name="title" defaultValue={item.title} disabled={!canManage} required />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>Visibilidad de precio</span>
            <select
              name="priceVisibility"
              className={inputCls}
              defaultValue={item.priceVisibility}
              disabled={!canManage}
            >
              <option value="visible">Mostrar precio</option>
              <option value="on_request">Bajo consulta</option>
              <option value="hidden">Ocultar precio</option>
            </select>
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className={labelCls}>Descripción comercial</span>
            <Textarea
              name="description"
              defaultValue={item.description ?? ''}
              rows={2}
              disabled={!canManage}
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="isFeatured"
              defaultChecked={item.isFeatured}
              disabled={!canManage}
            />
            Destacar en el escaparate
          </label>
          <div>
            <Button type="submit" size="sm" disabled={!canManage || busy}>
              Guardar datos
            </Button>
          </div>
        </form>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Variantes y precios</h3>
          <p className="text-xs text-muted-foreground">
            Precio en unidades menores exactas (129900 = 1299.00). Vacío = sin precio (nunca cero).
          </p>
          <div className="space-y-2">
            {item.variants.map((variant) => (
              <VariantRow
                key={variant.id}
                itemId={item.id}
                tenantId={tenantId}
                variant={variant}
                canManage={canManage}
                onSaved={onReload}
              />
            ))}
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Imágenes</h3>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const file = form.get('image');
              if (!(file instanceof File) || file.size === 0) {
                toast.error('Elegí una imagen PNG, JPEG o WebP.');
                return;
              }
              void run(() => uploadCatalogImage(tenantId, item.id, file), 'Imagen cargada.');
              (event.currentTarget as HTMLFormElement).reset();
            }}
          >
            <Input
              type="file"
              name="image"
              accept="image/png,image/jpeg,image/webp"
              disabled={!canManage || busy}
              className="max-w-xs"
            />
            <Button type="submit" size="sm" variant="outline" disabled={!canManage || busy}>
              <ImagePlus className="mr-1 size-4" /> Subir imagen
            </Button>
          </form>
          {item.images.length === 0 ? (
            <p className="text-xs text-muted-foreground">Sin imágenes cargadas.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {item.images.map((image) => (
                <div key={image.id} className="flex items-center gap-3 rounded-md border p-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={image.url}
                    alt="Imagen de la publicación"
                    className="h-14 w-14 rounded object-cover"
                  />
                  <div className="min-w-0 flex-1 text-xs">
                    <p>
                      {image.width}×{image.height} · orden {image.sortOrder}
                    </p>
                    <p className="text-muted-foreground">
                      {image.isPrimary ? 'Principal' : 'Secundaria'} ·{' '}
                      {image.isPublished ? 'Publicada' : 'Privada'}
                    </p>
                  </div>
                  <div className="flex flex-col gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!canManage || busy || !image.isPublished}
                      onClick={() =>
                        void run(
                          () =>
                            updateCatalogImage(tenantId, item.id, image.id, { isPrimary: true }),
                          'Imagen principal actualizada.',
                        )
                      }
                    >
                      Principal
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!canManage || busy}
                      onClick={() =>
                        void run(
                          () => deleteCatalogImage(tenantId, item.id, image.id),
                          'Imagen eliminada.',
                        )
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {preview ? (
          <section className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
            <h3 className="text-sm font-semibold">Vista previa pública</h3>
            <p className="font-medium">{preview.title}</p>
            <p className="text-muted-foreground">{preview.description ?? 'Sin descripción'}</p>
            <p>
              {AVAILABILITY_LABEL[preview.availability]} ·{' '}
              {preview.priceMinor !== undefined
                ? formatMinor(preview.priceMinor, preview.currency ?? item.currency)
                : 'Sin precio'}
            </p>
            <p className="text-xs text-muted-foreground">
              {preview.variants.length} variante(s) · {preview.images.length} imagen(es)
            </p>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

function VariantRow({
  tenantId,
  itemId,
  variant,
  canManage,
  onSaved,
}: {
  tenantId: string;
  itemId: string;
  variant: CatalogItem['variants'][number];
  canManage: boolean;
  onSaved: () => void;
}) {
  const [price, setPrice] = useState(variant.priceMinor ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border p-2 text-sm">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{variant.label}</p>
        <p className="text-xs text-muted-foreground">
          {variant.sku} · {AVAILABILITY_LABEL[variant.availability]} · existencia total{' '}
          {variant.totalQuantity}
        </p>
      </div>
      <Input
        className="w-32"
        inputMode="numeric"
        placeholder="Precio menor"
        value={price}
        onChange={(event) => setPrice(event.target.value.replace(/[^0-9]/g, ''))}
        disabled={!canManage}
      />
      <label className="flex items-center gap-1 text-xs">
        <input
          type="checkbox"
          defaultChecked={variant.isPublished}
          onChange={(event) =>
            void (async () => {
              setBusy(true);
              try {
                await updateCatalogVariant(tenantId, itemId, variant.id, {
                  isPublished: event.target.checked,
                });
                onSaved();
              } catch (cause) {
                toast.error(cause instanceof Error ? cause.message : 'No se pudo actualizar.');
              } finally {
                setBusy(false);
              }
            })()
          }
          disabled={!canManage || busy}
        />
        Publicada
      </label>
      <Button
        size="sm"
        variant="outline"
        disabled={!canManage || busy}
        onClick={() =>
          void (async () => {
            setBusy(true);
            try {
              await updateCatalogVariant(tenantId, itemId, variant.id, {
                priceMinor: price === '' ? null : price,
              });
              toast.success('Precio actualizado.');
              onSaved();
            } catch (cause) {
              toast.error(cause instanceof Error ? cause.message : 'No se pudo actualizar.');
            } finally {
              setBusy(false);
            }
          })()
        }
      >
        Guardar
      </Button>
    </div>
  );
}
