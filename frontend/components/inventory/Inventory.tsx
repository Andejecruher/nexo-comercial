'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ArrowUpDown, Eye, History, MoreHorizontal, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { commerce, type Movement, type Product } from '@/lib/inventory/api';
import { ProductDetailsSheet } from '@/components/inventory/ProductDetailsSheet';

type Form = {
  sku: string;
  name: string;
  description: string;
  price: string;
  cost: string;
  stock: string;
  trackInventory: boolean;
  fields: { key: string; value: string; original?: unknown; unchanged?: boolean }[];
};
const blank = (): Form => ({
  sku: '',
  name: '',
  description: '',
  price: '',
  cost: '0',
  stock: '0',
  trackInventory: true,
  fields: [],
});
function customFieldLabel(value: unknown) {
  if (value == null) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? String(value);
}

export function Inventory() {
  const requestId = useRef(0);
  const movementRequestId = useRef(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form>(blank);
  const [editing, setEditing] = useState<Product>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stockProduct, setStockProduct] = useState<Product>();
  const [detailProduct, setDetailProduct] = useState<Product>();
  const [archiveCandidate, setArchiveCandidate] = useState<Product>();
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('restock');
  const [notes, setNotes] = useState('');
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);
  const [movementError, setMovementError] = useState('');
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const data = await commerce<Product[]>(
        `/products?q=${encodeURIComponent(q)}&limit=100&offset=${offset}`,
      );
      if (id === requestId.current) {
        setProducts(data);
        setError('');
      }
    } catch (e) {
      if (id === requestId.current) setError((e as Error).message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [q, offset]);
  useEffect(() => {
    void load();
  }, [load]);
  const showForm = (p?: Product) => {
    setEditing(p);
    setForm(
      p
        ? {
            ...p,
            description: p.description ?? '',
            stock: String(p.stock),
            fields: Object.entries(p.customFields).map(([key, value]) => ({
              key,
              value: typeof value === 'string' ? value : JSON.stringify(value),
              original: value,
              unchanged: true,
            })),
          }
        : blank(),
    );
    setError('');
    setOpen(true);
  };
  const save = async () => {
    const keys = form.fields.map((f) => f.key.trim());
    if (
      !form.name.trim() ||
      !form.sku.trim() ||
      !/^\d{1,12}(\.\d{1,2})?$/.test(form.price) ||
      !/^\d{1,12}(\.\d{1,2})?$/.test(form.cost) ||
      (!editing &&
        form.trackInventory &&
        (!/^\d+$/.test(form.stock) || Number(form.stock) > 2147483647)) ||
      keys.some((k) => !k) ||
      new Set(keys).size !== keys.length
    ) {
      setError(
        'Revisa el nombre, SKU, importes, existencias y campos personalizados. Las claves deben ser únicas.',
      );
      return;
    }
    setBusy(true);
    try {
      const customFields = Object.fromEntries(
        form.fields
          .filter((f) => f.key.trim())
          .map((f) => [f.key.trim(), f.unchanged ? f.original : f.value]),
      );
      const payload = {
        sku: form.sku,
        name: form.name,
        description: form.description,
        price: form.price,
        cost: form.cost,
        trackInventory: form.trackInventory,
        customFields,
        ...(!editing ? { stock: form.trackInventory ? Number(form.stock) : 0 } : {}),
      };
      await commerce(
        `/products${editing ? `/${editing.id}` : ''}`,
        editing ? 'PATCH' : 'POST',
        payload,
      );
      setOpen(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const showStock = async (p: Product) => {
    const request = ++movementRequestId.current;
    setError('');
    setMovementError('');
    setDetailProduct(undefined);
    setStockProduct(p);
    setDelta('');
    setNotes('');
    setReason('restock');
    setMovements([]);
    setLoadingMovements(true);
    try {
      const data = await commerce<Movement[]>(`/products/${p.id}/movements`);
      if (request === movementRequestId.current) setMovements(data);
    } catch (e) {
      if (request === movementRequestId.current) setError((e as Error).message);
    } finally {
      if (request === movementRequestId.current) setLoadingMovements(false);
    }
  };
  const showDetails = async (p: Product) => {
    const request = ++movementRequestId.current;
    setStockProduct(undefined);
    setDetailProduct(p);
    setMovements([]);
    setMovementError('');
    setLoadingMovements(true);
    try {
      const data = await commerce<Movement[]>(`/products/${p.id}/movements`);
      if (request === movementRequestId.current) setMovements(data);
    } catch (e) {
      if (request === movementRequestId.current) {
        setMovementError((e as Error).message || 'No se pudo cargar el historial.');
      }
    } finally {
      if (request === movementRequestId.current) setLoadingMovements(false);
    }
  };
  const archiveProduct = async () => {
    if (!archiveCandidate) return;
    setArchiveBusy(true);
    try {
      await commerce<unknown>(`/products/${archiveCandidate.id}`, 'DELETE');
      setDetailProduct(undefined);
      setArchiveCandidate(undefined);
      await load();
    } catch (e) {
      setError((e as Error).message || 'No se pudo archivar el producto.');
    } finally {
      setArchiveBusy(false);
    }
  };
  const adjust = async () => {
    if (!stockProduct) return;
    if (
      !Number.isInteger(Number(delta)) ||
      Number(delta) === 0 ||
      (reason === 'restock' && Number(delta) < 1)
    ) {
      setError('Ingresa una cantidad entera válida. La reposición debe ser positiva.');
      return;
    }
    setBusy(true);
    try {
      await commerce(`/products/${stockProduct.id}/adjust-stock`, 'POST', {
        delta: Number(delta),
        reason,
        ...(notes ? { notes } : {}),
      });
      setStockProduct(undefined);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">Inventario</h2>
          <p className="text-muted-foreground">Consulta tus productos y servicios.</p>
        </div>
        <Button className="cursor-pointer" onClick={() => showForm()}>
          Agregar producto
        </Button>
      </header>
      <Input
        aria-label="Buscar productos"
        placeholder="Buscar productos"
        value={q}
        onChange={(e) => {
          setOffset(0);
          setQ(e.target.value);
        }}
      />
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {loading ? (
        <Skeleton className="h-32 w-full bg-muted" />
      ) : products.length === 0 ? (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No hay productos para mostrar</EmptyTitle>
            <EmptyDescription>Agrega uno o cambia la búsqueda.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
          <Table className="min-w-[850px]">
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Precio</TableHead>
                <TableHead>Existencia</TableHead>
                <TableHead>Campos personalizados</TableHead>
                <TableHead className="text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => {
                const fields = Object.entries(p.customFields ?? {});
                return (
                  <TableRow key={p.id}>
                    <TableCell>
                      <Button
                        type="button"
                        variant="link"
                        className="h-auto justify-start p-0 text-left font-medium"
                        onClick={() => void showDetails(p)}
                      >
                        {p.name}
                      </Button>
                    </TableCell>
                    <TableCell>{p.sku}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{p.trackInventory ? 'Producto' : 'Servicio'}</Badge>
                    </TableCell>
                    <TableCell>{p.price}</TableCell>
                    <TableCell>
                      {p.trackInventory
                        ? p.stock
                          ? `${p.stock} disponibles`
                          : 'Sin existencias'
                        : 'No aplica'}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {fields.slice(0, 2).map(([key, value]) => (
                          <Badge key={key} variant="secondary" className="max-w-44 truncate">
                            {key}: {customFieldLabel(value)}
                          </Badge>
                        ))}
                        {fields.length > 2 && (
                          <Popover>
                            <PopoverTrigger asChild>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                aria-label={`Ver ${fields.length - 2} ${fields.length === 3 ? 'campo personalizado' : 'campos personalizados'} más de ${p.name}`}
                              >
                                +{fields.length - 2}
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent
                              align="start"
                              className="max-h-72 max-w-sm overflow-y-auto"
                            >
                              <dl className="grid gap-3">
                                {fields.slice(2).map(([key, value]) => (
                                  <div key={key} className="min-w-0">
                                    <dt className="truncate text-xs font-medium text-muted-foreground">
                                      {key}
                                    </dt>
                                    <dd className="break-words text-sm">
                                      {customFieldLabel(value)}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </PopoverContent>
                          </Popover>
                        )}
                        {fields.length === 0 && (
                          <span className="text-sm text-muted-foreground">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-2">
                        {p.trackInventory && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void showStock(p)}
                          >
                            <ArrowUpDown data-icon="inline-start" />± Stock
                          </Button>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Más acciones para ${p.name}`}
                            >
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              <DropdownMenuItem onSelect={() => void showDetails(p)}>
                                <Eye data-icon="inline-start" />
                                Ver detalle
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => showForm(p)}>
                                <Pencil data-icon="inline-start" />
                                Editar
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => void showDetails(p)}>
                                <History data-icon="inline-start" />
                                Historial de movimientos
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setArchiveCandidate(p)}>
                              <Archive data-icon="inline-start" />
                              Archivar producto
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <div className="flex items-center gap-3" aria-label="Páginas del inventario">
        <Button
          variant="outline"
          disabled={loading || offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 100))}
        >
          Anterior
        </Button>
        <span>Página {offset / 100 + 1}</span>
        <Button
          variant="outline"
          disabled={loading || products.length < 100}
          onClick={() => setOffset(offset + 100)}
        >
          Siguiente
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={false} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? 'Editar producto' : 'Agregar producto'}</DialogTitle>
            <DialogDescription>Completa los datos del catálogo.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            {(
              [
                'name',
                'sku',
                'description',
                'price',
                'cost',
                ...(!editing && form.trackInventory ? ['stock'] : []),
              ] as (keyof Form)[]
            ).map((key) => (
              <label key={key} className="grid gap-1 text-sm">
                {
                  (
                    {
                      name: 'Nombre',
                      sku: 'SKU',
                      description: 'Descripción',
                      price: 'Precio',
                      cost: 'Costo',
                      stock: 'Existencia inicial',
                    } as Record<string, string>
                  )[key]
                }
                <Input
                  required={key === 'name' || key === 'sku' || key === 'price'}
                  type={['price', 'cost', 'stock'].includes(key) ? 'number' : 'text'}
                  min={['price', 'cost', 'stock'].includes(key) ? '0' : undefined}
                  step={key === 'stock' ? '1' : '0.01'}
                  value={String(form[key])}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                />
              </label>
            ))}
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={form.trackInventory}
                onChange={(e) => setForm({ ...form, trackInventory: e.target.checked })}
              />{' '}
              Controlar existencias
            </label>
            <section className="flex flex-col gap-3" aria-labelledby="product-custom-fields-label">
              <div>
                <h3 id="product-custom-fields-label" className="font-medium">
                  Campos personalizados
                </h3>
                <p className="text-sm text-muted-foreground">
                  Agrega pares clave y valor; las claves deben ser únicas.
                </p>
              </div>
              <div className="flex flex-col gap-3">
                {form.fields.map((field, i) => (
                  <div className="flex items-end gap-2" key={i}>
                    <FieldGroup className="grid flex-1 gap-2 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor={`product-custom-key-${i}`}>Clave</FieldLabel>
                        <Input
                          id={`product-custom-key-${i}`}
                          value={field.key}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              fields: form.fields.map((f, j) =>
                                j === i ? { ...f, key: e.target.value } : f,
                              ),
                            })
                          }
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`product-custom-value-${i}`}>Valor</FieldLabel>
                        <Input
                          id={`product-custom-value-${i}`}
                          value={field.value}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              fields: form.fields.map((f, j) =>
                                j === i ? { ...f, value: e.target.value, unchanged: false } : f,
                              ),
                            })
                          }
                        />
                      </Field>
                    </FieldGroup>
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={`Quitar campo personalizado ${i + 1}`}
                      onClick={() =>
                        setForm({ ...form, fields: form.fields.filter((_, j) => j !== i) })
                      }
                    >
                      Quitar
                    </Button>
                  </div>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setForm({ ...form, fields: [...form.fields, { key: '', value: '' }] })
                }
              >
                Agregar campo
              </Button>
            </section>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cerrar
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!stockProduct}
        onOpenChange={(v) => {
          if (!v) {
            movementRequestId.current++;
            setStockProduct(undefined);
          }
        }}
      >
        <DialogContent showCloseButton={false} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Ajustar stock: {stockProduct?.name}</DialogTitle>
            <DialogDescription>
              Indica el cambio en unidades. Usa un número negativo para reducir existencias.
            </DialogDescription>
          </DialogHeader>
          <label>
            Cantidad
            <Input
              type="number"
              step="1"
              value={delta}
              onChange={(e) => setDelta(e.target.value)}
            />
          </label>
          <label>
            Motivo
            <Select value={reason} onValueChange={setReason}>
              <SelectTrigger aria-label="Motivo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="restock">Reposición</SelectItem>
                <SelectItem value="manual_adjustment">Ajuste manual</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label>
            Notas
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <Button disabled={busy || !delta || Number(delta) === 0} onClick={() => void adjust()}>
            Guardar ajuste
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              movementRequestId.current++;
              setStockProduct(undefined);
            }}
          >
            Cerrar
          </Button>
          <h3 className="font-medium">Historial de movimientos</h3>
          {loadingMovements ? (
            <Skeleton className="h-12 w-full bg-muted" />
          ) : movements.length ? (
            <ul>
              {movements.map((m) => (
                <li key={m.id}>
                  {new Date(m.createdAt).toLocaleDateString('es-MX')} · {m.delta} ·{' '}
                  {(
                    {
                      sale: 'Venta',
                      restock: 'Reposición',
                      manual_adjustment: 'Ajuste manual',
                      cancellation: 'Cancelación',
                    } as Record<string, string>
                  )[m.reason] ?? m.reason}{' '}
                  {m.notes}
                </li>
              ))}
            </ul>
          ) : (
            <p>No hay movimientos registrados.</p>
          )}
        </DialogContent>
      </Dialog>
      <ProductDetailsSheet
        product={detailProduct}
        movements={movements}
        movementsLoading={loadingMovements}
        movementError={movementError}
        open={Boolean(detailProduct)}
        onOpenChange={(next) => {
          if (!next) {
            movementRequestId.current++;
            setDetailProduct(undefined);
          }
        }}
        onEdit={(product) => {
          setDetailProduct(undefined);
          showForm(product);
        }}
        onAdjustStock={(product) => void showStock(product)}
      />
      <ConfirmDialog
        open={Boolean(archiveCandidate)}
        title="Archivar producto"
        description={
          archiveCandidate
            ? `¿Archivar ${archiveCandidate.name}? Dejará de aparecer en el inventario activo.`
            : undefined
        }
        confirmText="Archivar producto"
        confirmingText="Archivando…"
        confirming={archiveBusy}
        variant="destructive"
        onOpenChange={(next) => {
          if (!next) setArchiveCandidate(undefined);
        }}
        onConfirm={archiveProduct}
      />
    </div>
  );
}
