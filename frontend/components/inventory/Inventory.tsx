'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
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
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('restock');
  const [notes, setNotes] = useState('');
  const [movements, setMovements] = useState<Movement[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);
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
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nombre</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Precio</TableHead>
                <TableHead>Existencia</TableHead>
                <TableHead>Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>{p.name}</TableCell>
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
                    <div className="flex gap-2">
                      <Button variant="outline" onClick={() => showForm(p)}>
                        Editar
                      </Button>
                      {p.trackInventory && (
                        <Button variant="outline" onClick={() => void showStock(p)}>
                          Ajustar stock
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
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
            <h3 className="font-medium">Campos personalizados</h3>
            {form.fields.map((field, i) => (
              <div className="flex gap-2" key={i}>
                <Input
                  aria-label={`Clave ${i + 1}`}
                  placeholder="Clave"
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
                <Input
                  aria-label={`Valor ${i + 1}`}
                  placeholder="Valor"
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
                <Button
                  variant="outline"
                  onClick={() =>
                    setForm({ ...form, fields: form.fields.filter((_, j) => j !== i) })
                  }
                >
                  Quitar
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              onClick={() => setForm({ ...form, fields: [...form.fields, { key: '', value: '' }] })}
            >
              Agregar campo
            </Button>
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
    </div>
  );
}
