'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { OrderContactDialog } from '@/components/orders/OrderContactDialog';
import { OrderDetailDialog } from '@/components/orders/OrderDetailDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  cents,
  money,
  ordersApi,
  type Contact,
  type Order,
  type OrderDetail,
  type Product,
  type Status,
} from '@/lib/orders/api';

const statuses: Record<Status, string> = {
  draft: 'Borrador',
  pending: 'Pendiente',
  paid: 'Pagado',
  shipped: 'Enviado',
  completed: 'Completado',
  cancelled: 'Cancelado',
};
type Line = { product: Product; quantity: number };
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Ocurrió un error. Intenta de nuevo.';

export function OrdersPage() {
  const [status, setStatus] = useState('all');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<OrderDetail>();
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [contactId, setContactId] = useState<string>();
  const [contactDialogOpen, setContactDialogOpen] = useState(false);
  const [cancel, setCancel] = useState<Order>();
  const [busy, setBusy] = useState(false);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const load = useCallback(
    async (offset = 0) => {
      const request = ++listRequest.current;
      setLoading(true);
      setError('');
      try {
        const data = await ordersApi.list(status === 'all' ? '' : status, offset);
        if (request !== listRequest.current) return;
        setOrders((previous) => (offset ? [...previous, ...data] : data));
        setMore(data.length === 100);
      } catch (e) {
        if (request === listRequest.current) setError(errorMessage(e));
      } finally {
        if (request === listRequest.current) setLoading(false);
      }
    },
    [status],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function showDetail(id: string) {
    const request = ++detailRequest.current;
    setError('');
    setDetail(undefined);
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      const orderDetail = await ordersApi.detail(id);
      if (request === detailRequest.current) setDetail(orderDetail);
    } catch (e) {
      if (request === detailRequest.current) {
        setDetailOpen(false);
        setError(errorMessage(e));
      }
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }
  const showContact = (id: string) => {
    setContactId(id);
    setContactDialogOpen(true);
  };
  async function cancelOrder() {
    if (!cancel) return;
    setBusy(true);
    try {
      await ordersApi.cancel(cancel.id);
      setCancel(undefined);
      setDetailOpen(false);
      setDetail(undefined);
      await load();
    } catch (e) {
      const message = errorMessage(e);
      setCancel(undefined);
      await load();
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="h-full space-y-6 overflow-y-auto p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">Pedidos</h2>
          <p className="text-muted-foreground">
            Consulta y administra los pedidos de tus contactos.
          </p>
        </div>
        <Button className="cursor-pointer" onClick={() => setOpen(true)}>
          Nuevo pedido
        </Button>
      </div>
      <div className="max-w-64 space-y-2">
        <Label htmlFor="order-status">Estado</Label>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger id="order-status" className="cursor-pointer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos los estados</SelectItem>
            {Object.entries(statuses).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error && (
        <div role="alert" className="text-destructive">
          {error}{' '}
          <Button variant="link" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b bg-muted/50 text-xs font-semibold tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3">
                Folio
              </th>
              <th scope="col" className="px-4 py-3">
                Contacto
              </th>
              <th scope="col" className="px-4 py-3">
                Fecha
              </th>
              <th scope="col" className="px-4 py-3">
                Estado
              </th>
              <th scope="col" className="px-4 py-3">
                Total
              </th>
              <th scope="col" className="px-4 py-3 text-right">
                Acciones
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && orders.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-4">
                  <Skeleton className="h-12 w-full" />
                  <span className="sr-only">Cargando pedidos</span>
                </td>
              </tr>
            ) : (
              orders.map((order) => {
                const initials = order.contact.name
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((part) => part[0])
                  .join('')
                  .toLocaleUpperCase('es-MX');
                return (
                  <tr
                    key={order.id}
                    className="border-b border-border/70 transition-colors hover:bg-muted/40"
                  >
                    <td className="px-4 py-3.5 font-mono text-xs">
                      #{order.id.slice(0, 8).toLocaleUpperCase('es-MX')}
                    </td>
                    <td className="px-4 py-3.5">
                      <Button
                        type="button"
                        variant="link"
                        className="h-auto justify-start gap-2 p-0 text-left text-foreground"
                        aria-label={`Ver contacto ${order.contact.name}`}
                        onClick={() => showContact(order.contact.id)}
                      >
                        <Avatar className="size-8">
                          <AvatarFallback>{initials || '—'}</AvatarFallback>
                        </Avatar>
                        <span>{order.contact.name}</span>
                      </Button>
                    </td>
                    <td className="px-4 py-3.5">
                      {new Date(order.createdAt).toLocaleDateString('es-MX', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge variant={order.status === 'cancelled' ? 'destructive' : 'outline'}>
                        {statuses[order.status] ?? order.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5 font-medium">{money(cents(order.total))}</td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void showDetail(order.id)}
                        >
                          Ver detalle
                        </Button>
                        {order.status !== 'cancelled' && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label={`Más acciones para pedido ${order.id.slice(0, 8)}`}
                              >
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  className="text-destructive focus:text-destructive"
                                  onSelect={() => setCancel(order)}
                                >
                                  Cancelar pedido
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
            {!loading && orders.length === 0 && !error && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-muted-foreground">
                  No hay pedidos para este estado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {more && (
        <Button variant="outline" disabled={loading} onClick={() => void load(orders.length)}>
          Cargar más
        </Button>
      )}
      {open && (
        <NewOrder
          onClose={() => setOpen(false)}
          onCreated={() => {
            setOpen(false);
            void load();
          }}
        />
      )}
      <OrderDetailDialog
        open={detailOpen}
        detail={detail}
        loading={detailLoading}
        onOpenChange={(value) => {
          setDetailOpen(value);
          if (!value) {
            detailRequest.current++;
            setDetail(undefined);
          }
        }}
        onContactClick={showContact}
        onCancel={() => {
          if (detail) setCancel(detail);
        }}
      />
      <OrderContactDialog
        contactId={contactId}
        open={contactDialogOpen}
        onOpenChange={(value) => {
          setContactDialogOpen(value);
          if (!value) setContactId(undefined);
        }}
      />
      <ConfirmDialog
        open={!!cancel}
        title="Cancelar pedido"
        description="Se devolverá al inventario el stock descontado de este pedido."
        confirmText="Cancelar pedido"
        variant="destructive"
        confirming={busy}
        onOpenChange={(value) => {
          if (!value) setCancel(undefined);
        }}
        onConfirm={cancelOrder}
      />
    </section>
  );
}

function NewOrder({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [contactQuery, setContactQuery] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [contact, setContact] = useState<Contact>();
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [contactsLoading, setContactsLoading] = useState(true);
  const [productsLoading, setProductsLoading] = useState(true);
  const contactsRequest = useRef(0);
  const productsRequest = useRef(0);
  const searchContacts = useCallback(async () => {
    const request = ++contactsRequest.current;
    setContactsLoading(true);
    try {
      const found = await ordersApi.contacts(contactQuery);
      if (request === contactsRequest.current) setContacts(found);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (request === contactsRequest.current) setContactsLoading(false);
    }
  }, [contactQuery]);
  const searchProducts = useCallback(async () => {
    const request = ++productsRequest.current;
    setProductsLoading(true);
    try {
      const found = await ordersApi.products(productQuery);
      if (request !== productsRequest.current) return;
      setProducts(found);
      setLines((current) =>
        current.map((line) => ({
          ...line,
          product: found.find((p) => p.id === line.product.id) ?? line.product,
        })),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (request === productsRequest.current) setProductsLoading(false);
    }
  }, [productQuery]);
  useEffect(() => {
    const timer = setTimeout(() => void searchContacts(), 250);
    return () => clearTimeout(timer);
  }, [searchContacts]);
  useEffect(() => {
    const timer = setTimeout(() => void searchProducts(), 250);
    return () => clearTimeout(timer);
  }, [searchProducts]);
  const invalid = lines.some(
    (line) =>
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 2147483647 ||
      (line.product.trackInventory && line.quantity > line.product.stock),
  );
  const total = lines.reduce(
    (sum, line) =>
      sum +
      cents(line.product.price) * BigInt(Number.isSafeInteger(line.quantity) ? line.quantity : 0),
    BigInt(0),
  );
  async function createContact() {
    if (!contactQuery.trim()) return;
    setBusy(true);
    setError('');
    try {
      const created = await ordersApi.createContact(contactQuery.trim());
      setContact(created);
      setContacts([created]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!contact || !lines.length || invalid) return;
    setBusy(true);
    setError('');
    try {
      await ordersApi.create({
        contactId: contact.id,
        items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity })),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      onCreated();
    } catch (e) {
      const message = errorMessage(e);
      const updated = await Promise.allSettled(
        lines.map((line) => ordersApi.product(line.product.id)),
      );
      setLines(
        lines.map((line, index) => ({
          ...line,
          product:
            updated[index].status === 'fulfilled'
              ? updated[index].value
              : { ...line.product, stock: 0, trackInventory: true },
        })),
      );
      await searchProducts();
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Nuevo pedido</DialogTitle>
          <DialogDescription>
            El precio y la disponibilidad se confirman al crear el pedido.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor="contact-search">Buscar contacto</Label>
          <Input
            id="contact-search"
            value={contactQuery}
            onChange={(e) => setContactQuery(e.target.value)}
            placeholder="Nombre, correo o teléfono"
          />
          {contact && (
            <p>
              Contacto seleccionado: <strong>{contact.name}</strong>
            </p>
          )}
          <div className="max-h-32 overflow-y-auto">
            {contactsLoading ? (
              <p>Cargando contactos…</p>
            ) : (
              contacts.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  className="w-full justify-start"
                  onClick={() => setContact(item)}
                >
                  {item.name}
                </Button>
              ))
            )}
          </div>
          {!contactsLoading && contacts.length === 0 && (
            <p className="text-sm text-muted-foreground">No se encontraron contactos.</p>
          )}
          <Button
            variant="outline"
            disabled={busy || !contactQuery.trim()}
            onClick={() => void createContact()}
          >
            Crear contacto con este nombre
          </Button>
        </div>
        <div className="space-y-2">
          <Label htmlFor="product-search">Buscar productos o servicios</Label>
          <Input
            id="product-search"
            value={productQuery}
            onChange={(e) => setProductQuery(e.target.value)}
            placeholder="Nombre o SKU"
          />
          <div className="max-h-40 overflow-y-auto">
            {productsLoading ? (
              <p>Cargando productos…</p>
            ) : (
              products.map((product) => (
                <div
                  key={product.id}
                  className="flex items-center justify-between gap-2 border-b py-2"
                >
                  <div>
                    <p>
                      {product.name} <span className="text-muted-foreground">({product.sku})</span>
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {money(cents(product.price))} ·{' '}
                      {product.trackInventory ? `Disponibles: ${product.stock}` : 'Servicio'}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    disabled={
                      lines.some((line) => line.product.id === product.id) ||
                      (product.trackInventory && product.stock < 1)
                    }
                    onClick={() => setLines([...lines, { product, quantity: 1 }])}
                  >
                    Agregar
                  </Button>
                </div>
              ))
            )}
          </div>
          {!productsLoading && products.length === 0 && (
            <p className="text-sm text-muted-foreground">No se encontraron productos.</p>
          )}
        </div>
        <div className="space-y-3">
          <h3 className="font-semibold">Productos seleccionados</h3>
          {lines.length === 0 && (
            <p className="text-sm text-muted-foreground">Agrega al menos un producto o servicio.</p>
          )}
          {lines.map((line) => (
            <div key={line.product.id} className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <p>{line.product.name}</p>
                <p className="text-sm text-muted-foreground">
                  {money(cents(line.product.price))} por unidad
                  {line.product.trackInventory && ` · ${line.product.stock} disponibles`}
                </p>
              </div>
              <div>
                <Label htmlFor={`quantity-${line.product.id}`}>Cantidad</Label>
                <Input
                  className="w-24"
                  id={`quantity-${line.product.id}`}
                  type="number"
                  min={1}
                  max={line.product.trackInventory ? line.product.stock : 2147483647}
                  value={line.quantity || ''}
                  aria-invalid={
                    !Number.isSafeInteger(line.quantity) ||
                    line.quantity < 1 ||
                    (line.product.trackInventory && line.quantity > line.product.stock)
                  }
                  onChange={(e) =>
                    setLines(
                      lines.map((l) =>
                        l.product.id === line.product.id
                          ? { ...l, quantity: Number(e.target.value) }
                          : l,
                      ),
                    )
                  }
                />
              </div>
              <Button
                variant="ghost"
                aria-label={`Quitar ${line.product.name}`}
                onClick={() => setLines(lines.filter((l) => l.product.id !== line.product.id))}
              >
                Quitar
              </Button>
              {(!Number.isSafeInteger(line.quantity) ||
                line.quantity < 1 ||
                (line.product.trackInventory && line.quantity > line.product.stock)) && (
                <p role="alert" className="w-full text-sm text-destructive">
                  Ingresa una cantidad entera disponible.
                </p>
              )}
            </div>
          ))}
        </div>
        <div className="space-y-2">
          <Label htmlFor="order-notes">Notas (opcional)</Label>
          <Textarea
            id="order-notes"
            maxLength={5000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
        <div aria-live="polite" className="space-y-1 text-right">
          <p>Subtotal: {money(total)}</p>
          <p>Impuestos: {money(BigInt(0))}</p>
          <p className="font-semibold">Total estimado: {money(total)}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cerrar
          </Button>
          <Button
            disabled={busy || !contact || !lines.length || invalid}
            onClick={() => void submit()}
          >
            {busy ? 'Guardando…' : 'Crear pedido'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
