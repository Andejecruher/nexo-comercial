'use client';

import { ArrowUpDown, History, Pencil } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { Movement, Product } from '@/lib/inventory/api';

function valueLabel(value: unknown) {
  if (value == null) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? String(value);
}

const movementLabels: Record<string, string> = {
  sale: 'Venta',
  restock: 'Reposición',
  manual_adjustment: 'Ajuste manual',
  cancellation: 'Cancelación',
};

export function ProductDetailsSheet({
  product,
  movements,
  movementsLoading,
  movementError,
  open,
  onOpenChange,
  onEdit,
  onAdjustStock,
}: {
  product?: Product;
  movements: Movement[];
  movementsLoading: boolean;
  movementError: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: (product: Product) => void;
  onAdjustStock: (product: Product) => void;
}) {
  const customFields = Object.entries(product?.customFields ?? {});

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-xl [&>button>svg]:!text-foreground"
      >
        <SheetHeader>
          <SheetTitle>{product?.name ?? 'Detalle del producto'}</SheetTitle>
          <SheetDescription>
            Ficha del catálogo, existencias y movimientos registrados.
          </SheetDescription>
        </SheetHeader>

        {product && (
          <div className="flex flex-col gap-6 px-4 pb-4">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{product.trackInventory ? 'Producto' : 'Servicio'}</Badge>
              <Badge variant="secondary">
                {product.trackInventory ? `${product.stock} disponibles` : 'Sin control de stock'}
              </Badge>
            </div>

            <dl className="grid grid-cols-2 gap-4 rounded-lg border bg-muted/30 p-4 text-sm">
              <div>
                <dt className="text-muted-foreground">SKU</dt>
                <dd className="mt-1 font-medium">{product.sku}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Existencias</dt>
                <dd className="mt-1 font-medium">
                  {product.trackInventory ? product.stock : 'No aplica'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Precio</dt>
                <dd className="mt-1 font-medium">{product.price}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Costo</dt>
                <dd className="mt-1 font-medium">{product.cost}</dd>
              </div>
            </dl>

            <section className="flex flex-col gap-2" aria-labelledby="product-description-heading">
              <h3 id="product-description-heading" className="text-sm font-semibold">
                Descripción
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {product.description?.trim() || 'Sin descripción.'}
              </p>
            </section>

            <section className="flex flex-col gap-3" aria-labelledby="product-fields-heading">
              <div className="flex items-center justify-between gap-3">
                <h3 id="product-fields-heading" className="text-sm font-semibold">
                  Campos personalizados
                </h3>
                <Badge variant="outline">{customFields.length}</Badge>
              </div>
              {customFields.length ? (
                <dl className="grid gap-3 sm:grid-cols-2">
                  {customFields.map(([key, value]) => (
                    <div key={key} className="min-w-0 rounded-lg border p-3">
                      <dt className="truncate text-xs font-medium text-muted-foreground">{key}</dt>
                      <dd className="mt-1 break-words text-sm">{valueLabel(value)}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">No hay campos personalizados.</p>
              )}
            </section>

            <section className="flex flex-col gap-3" aria-labelledby="product-movements-heading">
              <div className="flex items-center gap-2">
                <History className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 id="product-movements-heading" className="text-sm font-semibold">
                  Historial de movimientos
                </h3>
              </div>
              {movementError && (
                <p role="alert" className="text-sm text-destructive">
                  {movementError}
                </p>
              )}
              {movementsLoading ? (
                <Skeleton className="h-20 w-full" />
              ) : movements.length ? (
                <ol className="flex flex-col gap-2">
                  {movements.map((movement) => (
                    <li
                      key={movement.id}
                      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-lg border p-3 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-medium">
                          {movementLabels[movement.reason] ?? movement.reason}
                          {movement.notes ? ` · ${movement.notes}` : ''}
                        </p>
                        <time
                          className="text-xs text-muted-foreground"
                          dateTime={movement.createdAt}
                        >
                          {new Date(movement.createdAt).toLocaleString('es-MX')}
                        </time>
                      </div>
                      <Badge variant={movement.delta < 0 ? 'destructive' : 'secondary'}>
                        {movement.delta > 0 ? '+' : ''}
                        {movement.delta}
                      </Badge>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">No hay movimientos registrados.</p>
              )}
            </section>
          </div>
        )}

        {product && (
          <SheetFooter className="flex-row justify-end gap-2 border-t">
            {product.trackInventory && (
              <Button variant="outline" onClick={() => onAdjustStock(product)}>
                <ArrowUpDown data-icon="inline-start" />± Stock
              </Button>
            )}
            <Button variant="outline" onClick={() => onEdit(product)}>
              <Pencil data-icon="inline-start" />
              Editar
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
