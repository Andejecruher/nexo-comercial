'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowRightLeft,
  Boxes,
  PackageMinus,
  PackagePlus,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useTenantFetch,
  useTenantGate,
  describeTenantError,
} from '@/hooks/workspace/use-tenant-data';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import {
  addInventoryVariant,
  canManageInventoryProducts,
  canManageInventoryWarehouses,
  canReadInventory,
  canRegisterInventoryMovements,
  createInventoryCategory,
  createInventoryLocation,
  createInventoryMovement,
  createInventoryProduct,
  createInventoryWarehouse,
  getInventoryDashboard,
  isInventoryAvailable,
  listInventoryBalances,
  listInventoryCategories,
  listInventoryMovements,
  listInventoryProducts,
  listInventoryWarehouses,
  reverseInventoryMovement,
  updateInventoryCategory,
  updateInventoryProduct,
  updateInventoryWarehouse,
  type InventoryMovement,
} from '@/lib/shared/tenant-inventory-api';
import { TenantEmptyState, TenantErrorState, TenantModuleGate } from './tenant-module-gate';

const inputCls =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring/40 disabled:opacity-50';
const labelCls = 'text-xs font-medium text-muted-foreground';

function quantityOf(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function TenantInventoryView() {
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  const workspace = { permissions };
  return (
    <TenantModuleGate
      moduleLabel="Inventario"
      capabilityEnabled={isInventoryAvailable(capabilities)}
      canRead={canReadInventory(workspace)}
    >
      <TenantInventoryInner
        canProducts={canManageInventoryProducts(workspace)}
        canWarehouses={canManageInventoryWarehouses(workspace)}
        canMovements={canRegisterInventoryMovements(workspace)}
      />
    </TenantModuleGate>
  );
}

function TenantInventoryInner({
  canProducts,
  canWarehouses,
  canMovements,
}: {
  canProducts: boolean;
  canWarehouses: boolean;
  canMovements: boolean;
}) {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const [search, setSearch] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string | undefined>(undefined);
  const [movementKind, setMovementKind] = useState<'input' | 'output' | 'adjustment' | 'transfer'>(
    'input',
  );

  const dashboard = useTenantFetch(
    gate,
    (tenantId, signal) => getInventoryDashboard(tenantId, signal),
    [],
  );
  const products = useTenantFetch(
    gate,
    (tenantId, signal) =>
      listInventoryProducts(tenantId, { limit: 50, search: search || undefined }, signal),
    [search],
  );
  const categories = useTenantFetch(
    gate,
    (tenantId, signal) => listInventoryCategories(tenantId, { limit: 50 }, signal),
    [],
  );
  const warehouses = useTenantFetch(
    gate,
    (tenantId, signal) => listInventoryWarehouses(tenantId, { limit: 50 }, signal),
    [],
  );
  const balances = useTenantFetch(
    gate,
    (tenantId, signal) => listInventoryBalances(tenantId, { limit: 100 }, signal),
    [],
  );
  const movements = useTenantFetch(
    gate,
    (tenantId, signal) => listInventoryMovements(tenantId, { limit: 25 }, signal),
    [],
  );

  const tenantId = gate.tenantId;
  const reloadAll = () => {
    dashboard.reload();
    products.reload();
    categories.reload();
    warehouses.reload();
    balances.reload();
    movements.reload();
  };

  const stockByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const balance of balances.data?.items ?? []) {
      map.set(balance.variantId, (map.get(balance.variantId) ?? 0) + quantityOf(balance.quantity));
    }
    return map;
  }, [balances.data]);

  const physicalVariants = useMemo(
    () =>
      (products.data?.items ?? [])
        .filter((p) => p.kind === 'physical' && p.isActive)
        .flatMap((p) =>
          p.variants
            .filter((v) => v.isActive)
            .map((v) => ({ variantId: v.id, label: `${p.name} · ${v.sku}` })),
        ),
    [products.data],
  );

  const selectedProduct = (products.data?.items ?? []).find((p) => p.id === selectedProductId);

  const submitMovement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId) return;
    const form = new FormData(event.currentTarget);
    const variantId = String(form.get('variantId') ?? '');
    const warehouseId = String(form.get('warehouseId') ?? '');
    const toWarehouseId = String(form.get('toWarehouseId') ?? '');
    const quantity = String(form.get('quantity') ?? '');
    const reason = String(form.get('reason') ?? '') || undefined;
    const reference = String(form.get('reference') ?? '') || undefined;
    try {
      if (movementKind === 'transfer') {
        await createInventoryMovement(tenantId, {
          type: 'transfer',
          reason,
          reference,
          items: [{ variantId, quantity, fromWarehouseId: warehouseId, toWarehouseId }],
        });
      } else if (movementKind === 'adjustment') {
        await createInventoryMovement(tenantId, {
          type: 'adjustment',
          reason,
          reference,
          items: [{ variantId, delta: quantity, warehouseId }],
        });
      } else {
        await createInventoryMovement(tenantId, {
          type: movementKind,
          reason,
          reference,
          items: [{ variantId, quantity, warehouseId }],
        });
      }
      toast.success('Movimiento registrado');
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo registrar el movimiento.',
      );
    }
  };

  const submitProduct = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId) return;
    const form = new FormData(event.currentTarget);
    const price = String(form.get('priceMinor') ?? '').trim();
    try {
      await createInventoryProduct(tenantId, {
        name: String(form.get('name') ?? ''),
        currency: String(form.get('currency') ?? 'MXN') || 'MXN',
        categoryId: String(form.get('categoryId') ?? '') || undefined,
        kind: String(form.get('kind') ?? 'physical') === 'service' ? 'service' : 'physical',
        unit: String(form.get('unit') ?? '') || undefined,
        sku: String(form.get('sku') ?? '') || undefined,
        variants: price
          ? [
              {
                sku: String(form.get('sku') ?? ''),
                referencePriceMinor: Number(price),
                minStock: String(form.get('minStock') ?? '') || undefined,
              },
            ]
          : undefined,
      });
      toast.success('Producto creado');
      event.currentTarget.reset();
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo crear el producto.',
      );
    }
  };

  const submitVariant = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId || !selectedProduct) return;
    const form = new FormData(event.currentTarget);
    const price = String(form.get('priceMinor') ?? '').trim();
    try {
      await addInventoryVariant(tenantId, selectedProduct.id, {
        sku: String(form.get('sku') ?? ''),
        barcode: String(form.get('barcode') ?? '') || undefined,
        minStock: String(form.get('minStock') ?? '') || undefined,
        referencePriceMinor: price ? Number(price) : undefined,
      });
      toast.success('Variante creada');
      event.currentTarget.reset();
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo crear la variante.',
      );
    }
  };

  const submitCategory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId) return;
    const form = new FormData(event.currentTarget);
    try {
      await createInventoryCategory(tenantId, { name: String(form.get('name') ?? '') });
      toast.success('Categoría creada');
      event.currentTarget.reset();
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo crear la categoría.',
      );
    }
  };

  const submitWarehouse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId) return;
    const form = new FormData(event.currentTarget);
    try {
      await createInventoryWarehouse(tenantId, {
        name: String(form.get('name') ?? ''),
        code: String(form.get('code') ?? ''),
      });
      toast.success('Almacén creado (con ubicación predeterminada)');
      event.currentTarget.reset();
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo crear el almacén.',
      );
    }
  };

  const submitLocation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!tenantId) return;
    const form = new FormData(event.currentTarget);
    try {
      await createInventoryLocation(tenantId, String(form.get('warehouseId') ?? ''), {
        name: String(form.get('name') ?? ''),
        code: String(form.get('code') ?? ''),
      });
      toast.success('Ubicación creada');
      event.currentTarget.reset();
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo crear la ubicación.',
      );
    }
  };

  const reverse = async (movement: InventoryMovement) => {
    if (!tenantId) return;
    const reason = window.prompt('Motivo del movimiento compensatorio:');
    if (!reason) return;
    try {
      await reverseInventoryMovement(tenantId, movement.id, reason);
      toast.success('Movimiento compensatorio registrado');
      reloadAll();
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? describeTenantError(cause.message)
          : 'No se pudo revertir el movimiento.',
      );
    }
  };

  const dash = dashboard.data;
  const loading = dashboard.loading || products.loading;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-semibold">
            <Boxes className="h-5 w-5" /> Inventario
          </h2>
          <p className="text-sm text-muted-foreground">
            Existencias por almacén, movimientos inmutables y alertas de stock.
          </p>
        </div>
        <div className="flex gap-2">
          {(['input', 'output', 'adjustment', 'transfer'] as const).map((kind) => (
            <Button
              key={kind}
              type="button"
              size="sm"
              variant={movementKind === kind ? 'default' : 'outline'}
              onClick={() => setMovementKind(kind)}
            >
              {kind === 'input' ? <PackagePlus className="mr-1 h-4 w-4" /> : null}
              {kind === 'output' ? <PackageMinus className="mr-1 h-4 w-4" /> : null}
              {kind === 'adjustment' ? <SlidersHorizontal className="mr-1 h-4 w-4" /> : null}
              {kind === 'transfer' ? <ArrowRightLeft className="mr-1 h-4 w-4" /> : null}
              {kind === 'input'
                ? 'Entrada'
                : kind === 'output'
                  ? 'Salida'
                  : kind === 'adjustment'
                    ? 'Ajuste'
                    : 'Transferencia'}
            </Button>
          ))}
        </div>
      </div>

      {dashboard.error ? (
        <TenantErrorState message={dashboard.error} onRetry={dashboard.reload} />
      ) : null}

      <div className="grid gap-4 md:grid-cols-4">
        {[
          {
            title: 'Productos activos',
            value: dash?.products.active,
            hint: `${dash?.products.physical ?? 0} físicos · ${dash?.products.service ?? 0} servicios`,
          },
          {
            title: 'Almacenes activos',
            value: dash?.warehouses.active,
            hint: `${dash?.warehouses.total ?? 0} en total`,
          },
          { title: 'Agotados', value: dash?.outOfStock.length, hint: 'Variantes físicas en cero' },
          {
            title: 'Bajo el mínimo',
            value: dash?.lowStock.length,
            hint: 'Sobre el stock mínimo configurado',
          },
        ].map((card) => (
          <Card key={card.title}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {card.title}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <Skeleton className="h-8 w-16" />
              ) : (
                <p className="text-2xl font-semibold">{card.value ?? 0}</p>
              )}
              <p className="mt-1 text-xs text-muted-foreground">{card.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {(dash?.outOfStock.length ?? 0) > 0 || (dash?.lowStock.length ?? 0) > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-amber-500" /> Alertas de inventario
            </CardTitle>
            <CardDescription>
              Consulta determinista sobre existencias reales; sin notificaciones externas.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {(dash?.outOfStock ?? []).map((a) => (
              <p key={a.variantId}>
                <Badge variant="destructive">Agotado</Badge> {a.productName} · {a.sku} · mínimo{' '}
                {a.minStock} {a.unit}
              </p>
            ))}
            {(dash?.lowStock ?? []).map((a) => (
              <p key={a.variantId}>
                <Badge variant="outline">Bajo</Badge> {a.productName} · {a.sku} · quedan{' '}
                {a.totalQuantity} de {a.minStock} {a.unit}
              </p>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Registrar movimiento</CardTitle>
          <CardDescription>
            {movementKind === 'adjustment'
              ? 'El ajuste guarda el saldo previo autoritativo leído en la transacción.'
              : 'Cada movimiento actualiza existencias y trazabilidad en una sola transacción.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!canMovements ? (
            <p className="text-sm text-muted-foreground">
              Tu usuario solo puede consultar el inventario (sin permiso de movimientos).
            </p>
          ) : (
            <form onSubmit={submitMovement} className="grid gap-3 md:grid-cols-5">
              <div>
                <label className={labelCls}>Variante</label>
                <select name="variantId" required className={inputCls}>
                  <option value="">Seleccionar…</option>
                  {physicalVariants.map((v) => (
                    <option key={v.variantId} value={v.variantId}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>
                  {movementKind === 'adjustment' ? 'Delta (+/−)' : 'Cantidad'}
                </label>
                <Input
                  name="quantity"
                  required
                  inputMode="decimal"
                  placeholder={movementKind === 'adjustment' ? '-2 o 3' : '10'}
                />
              </div>
              <div>
                <label className={labelCls}>
                  {movementKind === 'transfer' ? 'Almacén origen' : 'Almacén'}
                </label>
                <select name="warehouseId" required className={inputCls}>
                  <option value="">Seleccionar…</option>
                  {(warehouses.data?.items ?? [])
                    .filter((w) => w.isActive)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                </select>
              </div>
              {movementKind === 'transfer' ? (
                <div>
                  <label className={labelCls}>Almacén destino</label>
                  <select name="toWarehouseId" required className={inputCls}>
                    <option value="">Seleccionar…</option>
                    {(warehouses.data?.items ?? [])
                      .filter((w) => w.isActive)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} ({w.code})
                        </option>
                      ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className={labelCls}>Referencia</label>
                  <Input name="reference" placeholder="Opcional" />
                </div>
              )}
              <div>
                <label className={labelCls}>Motivo</label>
                <Input name="reason" placeholder="Opcional" />
              </div>
              <Button type="submit" className="md:col-span-5">
                Registrar
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Productos</CardTitle>
            <CardDescription>
              Los servicios no generan existencias. El stock solo cambia con movimientos.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por nombre, SKU o código de barras…"
            />
            {products.error ? (
              <TenantErrorState message={products.error} onRetry={products.reload} />
            ) : null}
            {loading ? (
              <Skeleton className="h-40 w-full" />
            ) : (products.data?.items.length ?? 0) === 0 ? (
              <TenantEmptyState
                title="Sin productos"
                description="Todavía no hay productos en esta empresa."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-2">Producto</th>
                      <th className="py-2 pr-2">Tipo</th>
                      <th className="py-2 pr-2">Variantes</th>
                      <th className="py-2 pr-2">Stock</th>
                      <th className="py-2">Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(products.data?.items ?? []).map((product) => (
                      <tr key={product.id} className="border-b last:border-0">
                        <td className="py-2 pr-2">
                          <button
                            type="button"
                            className="font-medium underline-offset-2 hover:underline"
                            onClick={() => setSelectedProductId(product.id)}
                          >
                            {product.name}
                          </button>
                          <span className="block text-xs text-muted-foreground">
                            {product.currency} · {product.unit}
                          </span>
                        </td>
                        <td className="py-2 pr-2">
                          {product.kind === 'service' ? 'Servicio' : 'Físico'}
                        </td>
                        <td className="py-2 pr-2">
                          {product.variants.map((v) => v.sku).join(', ')}
                        </td>
                        <td className="py-2 pr-2">
                          {product.kind === 'service'
                            ? '—'
                            : product.variants.reduce(
                                (acc, v) => acc + (stockByVariant.get(v.id) ?? 0),
                                0,
                              )}
                        </td>
                        <td className="py-2">
                          <Badge variant={product.isActive ? 'secondary' : 'outline'}>
                            {product.isActive ? 'Activo' : 'Inactivo'}
                          </Badge>
                          {canProducts ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={async () => {
                                if (!tenantId) return;
                                try {
                                  await updateInventoryProduct(tenantId, product.id, {
                                    isActive: !product.isActive,
                                  });
                                  reloadAll();
                                } catch (cause) {
                                  toast.error(
                                    cause instanceof Error
                                      ? describeTenantError(cause.message)
                                      : 'No se pudo actualizar.',
                                  );
                                }
                              }}
                            >
                              {product.isActive ? 'Desactivar' : 'Activar'}
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {selectedProduct ? (
              <div className="space-y-2 rounded-md border p-3">
                <p className="text-sm font-medium">Detalle: {selectedProduct.name}</p>
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {selectedProduct.variants.map((v) => (
                    <li key={v.id}>
                      {v.sku}
                      {v.isDefault ? ' (predeterminada)' : ''} · stock mín. {v.minStock}
                      {v.referencePriceMinor
                        ? ` · precio ref. ${v.referencePriceMinor} (${selectedProduct.currency})`
                        : ''}
                      {!v.isActive ? ' · inactiva' : ''}
                    </li>
                  ))}
                </ul>
                {canProducts ? (
                  <form onSubmit={submitVariant} className="grid gap-2 md:grid-cols-4">
                    <Input name="sku" required placeholder="SKU nuevo" />
                    <Input name="barcode" placeholder="Código de barras (opcional)" />
                    <Input name="minStock" inputMode="decimal" placeholder="Stock mínimo" />
                    <Input
                      name="priceMinor"
                      inputMode="numeric"
                      placeholder="Precio ref. (minor units)"
                    />
                    <Button type="submit" size="sm" className="md:col-span-4">
                      Agregar variante
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : null}

            {canProducts ? (
              <form onSubmit={submitProduct} className="grid gap-2 md:grid-cols-3">
                <Input name="name" required placeholder="Nombre del producto" />
                <Input name="sku" required placeholder="SKU de la variante predeterminada" />
                <select name="categoryId" className={inputCls}>
                  <option value="">Sin categoría</option>
                  {(categories.data?.items ?? [])
                    .filter((c) => c.isActive)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
                <select name="kind" className={inputCls}>
                  <option value="physical">Físico</option>
                  <option value="service">Servicio</option>
                </select>
                <Input
                  name="currency"
                  defaultValue="MXN"
                  maxLength={3}
                  placeholder="Moneda (MXN)"
                />
                <Input name="unit" placeholder="Unidad (ej. piece)" />
                <Input name="minStock" inputMode="decimal" placeholder="Stock mínimo variante" />
                <Input
                  name="priceMinor"
                  inputMode="numeric"
                  placeholder="Precio ref. (minor units)"
                />
                <Button type="submit" className="md:col-span-3">
                  Crear producto
                </Button>
              </form>
            ) : null}
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Categorías</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(categories.data?.items ?? []).length === 0 && !categories.loading ? (
                <p className="text-sm text-muted-foreground">Sin categorías.</p>
              ) : (
                (categories.data?.items ?? []).map((category) => (
                  <div key={category.id} className="flex items-center justify-between text-sm">
                    <span>
                      {category.name}{' '}
                      <span className="text-muted-foreground">({category.slug})</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Badge variant={category.isActive ? 'secondary' : 'outline'}>
                        {category.isActive ? 'Activa' : 'Inactiva'}
                      </Badge>
                      {canProducts && tenantId ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              await updateInventoryCategory(tenantId, category.id, {
                                isActive: !category.isActive,
                              });
                              reloadAll();
                            } catch (cause) {
                              toast.error(
                                cause instanceof Error
                                  ? describeTenantError(cause.message)
                                  : 'No se pudo actualizar.',
                              );
                            }
                          }}
                        >
                          {category.isActive ? 'Desactivar' : 'Activar'}
                        </Button>
                      ) : null}
                    </span>
                  </div>
                ))
              )}
              {canProducts ? (
                <form onSubmit={submitCategory} className="flex gap-2">
                  <Input name="name" required placeholder="Nueva categoría" />
                  <Button type="submit" size="sm">
                    Crear
                  </Button>
                </form>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Almacenes y ubicaciones</CardTitle>
              <CardDescription>
                No se puede desactivar un almacén o ubicación con existencias.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {(warehouses.data?.items ?? []).map((warehouse) => (
                <div key={warehouse.id} className="flex items-center justify-between text-sm">
                  <span>
                    {warehouse.name}{' '}
                    <span className="text-muted-foreground">
                      ({warehouse.code}) — {warehouse.locations.map((l) => l.name).join(', ')}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge variant={warehouse.isActive ? 'secondary' : 'outline'}>
                      {warehouse.isActive ? 'Activo' : 'Inactivo'}
                    </Badge>
                    {canWarehouses && tenantId ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          try {
                            await updateInventoryWarehouse(tenantId, warehouse.id, {
                              isActive: !warehouse.isActive,
                            });
                            reloadAll();
                          } catch (cause) {
                            toast.error(
                              cause instanceof Error
                                ? describeTenantError(cause.message)
                                : 'No se pudo actualizar.',
                            );
                          }
                        }}
                      >
                        {warehouse.isActive ? 'Desactivar' : 'Activar'}
                      </Button>
                    ) : null}
                  </span>
                </div>
              ))}
              {canWarehouses ? (
                <>
                  <form onSubmit={submitWarehouse} className="flex gap-2">
                    <Input name="name" required placeholder="Nombre del almacén" />
                    <Input name="code" required placeholder="Código" />
                    <Button type="submit" size="sm">
                      Crear
                    </Button>
                  </form>
                  <form onSubmit={submitLocation} className="grid gap-2 md:grid-cols-4">
                    <select name="warehouseId" required className={inputCls}>
                      <option value="">Almacén…</option>
                      {(warehouses.data?.items ?? []).map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                    <Input name="name" required placeholder="Ubicación" />
                    <Input name="code" required placeholder="Código" />
                    <Button type="submit" size="sm">
                      Crear ubicación
                    </Button>
                  </form>
                </>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Existencias por almacén</CardTitle>
        </CardHeader>
        <CardContent>
          {balances.loading ? (
            <Skeleton className="h-32 w-full" />
          ) : (balances.data?.items.length ?? 0) === 0 ? (
            <TenantEmptyState
              title="Sin existencias"
              description="Registrá una entrada para ver saldos reales."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-2">Producto</th>
                    <th className="py-2 pr-2">SKU</th>
                    <th className="py-2 pr-2">Almacén</th>
                    <th className="py-2 pr-2">Ubicación</th>
                    <th className="py-2">Cantidad</th>
                  </tr>
                </thead>
                <tbody>
                  {(balances.data?.items ?? []).map((b) => (
                    <tr key={b.id} className="border-b last:border-0">
                      <td className="py-2 pr-2">{b.productName}</td>
                      <td className="py-2 pr-2">{b.sku}</td>
                      <td className="py-2 pr-2">{b.warehouseName}</td>
                      <td className="py-2 pr-2">{b.locationName}</td>
                      <td className="py-2">{b.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Historial de movimientos</CardTitle>
          <CardDescription>
            Los movimientos confirmados son inmutables; se corrigen con un movimiento compensatorio.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {movements.loading ? (
            <Skeleton className="h-32 w-full" />
          ) : (movements.data?.items.length ?? 0) === 0 ? (
            <TenantEmptyState
              title="Sin movimientos"
              description="Todavía no se registró ningún movimiento."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-2">Fecha</th>
                    <th className="py-2 pr-2">Tipo</th>
                    <th className="py-2 pr-2">Detalle</th>
                    <th className="py-2">Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {(movements.data?.items ?? []).map((movement) => (
                    <tr key={movement.id} className="border-b last:border-0">
                      <td className="py-2 pr-2 whitespace-nowrap">
                        {new Date(movement.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-2">
                        <Badge variant="outline">{movement.type}</Badge>
                      </td>
                      <td className="py-2 pr-2">
                        {movement.items.map((item) => `${item.sku}: ${item.quantity}`).join(', ')}
                        {movement.reason ? (
                          <span className="block text-xs text-muted-foreground">
                            {movement.reason}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2">
                        {canMovements && movement.type !== 'reversal' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void reverse(movement)}
                          >
                            <Undo2 className="mr-1 h-3.5 w-3.5" /> Revertir
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
