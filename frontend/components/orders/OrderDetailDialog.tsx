'use client';

import { MoreHorizontal } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cents, money, type OrderDetail, type Status } from '@/lib/orders/api';

const statusLabels: Record<Status, string> = {
  draft: 'Borrador',
  pending: 'Pendiente',
  paid: 'Pagado',
  shipped: 'Enviado',
  completed: 'Completado',
  cancelled: 'Cancelado',
};

function initials(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toLocaleUpperCase('es-MX') ?? '')
      .join('') || '—'
  );
}

export function OrderDetailDialog({
  detail,
  loading,
  open,
  onOpenChange,
  onContactClick,
  onCancel,
}: {
  detail?: OrderDetail;
  loading: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onContactClick: (contactId: string) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Detalle del pedido</DialogTitle>
          <DialogDescription>
            {detail
              ? `Pedido ${detail.id} · ${statusLabels[detail.status]}`
              : 'Consulta el folio, contacto, conceptos y totales.'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex flex-col gap-3" role="status" aria-label="Cargando pedido">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : detail ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar className="size-10">
                  <AvatarFallback>{initials(detail.contact.name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Contacto</p>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto p-0 text-base font-semibold"
                    onClick={() => onContactClick(detail.contact.id)}
                  >
                    {detail.contact.name}
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <Badge variant={detail.status === 'cancelled' ? 'destructive' : 'secondary'}>
                  {statusLabels[detail.status]}
                </Badge>
                <time dateTime={detail.createdAt} className="text-muted-foreground">
                  {new Date(detail.createdAt).toLocaleString('es-MX')}
                </time>
              </div>
            </div>

            <section className="flex flex-col gap-3" aria-labelledby="order-items-heading">
              <h3 id="order-items-heading" className="text-sm font-semibold">
                Productos y servicios
              </h3>
              <div className="overflow-x-auto rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Producto o servicio</TableHead>
                      <TableHead className="text-right">Cantidad</TableHead>
                      <TableHead className="text-right">Precio unitario</TableHead>
                      <TableHead className="text-right">Importe</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <p className="font-medium">{item.product.name}</p>
                          <p className="text-xs text-muted-foreground">SKU {item.product.sku}</p>
                        </TableCell>
                        <TableCell className="text-right">{item.quantity}</TableCell>
                        <TableCell className="text-right">{money(cents(item.unitPrice))}</TableCell>
                        <TableCell className="text-right font-medium">
                          {money(cents(item.lineTotal))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>

            <dl className="ml-auto flex w-full max-w-sm flex-col gap-2 rounded-lg border p-4 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd>{money(cents(detail.subtotal))}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Impuestos</dt>
                <dd>{money(cents(detail.tax))}</dd>
              </div>
              <div className="flex justify-between gap-4 border-t pt-2 text-base font-semibold">
                <dt>Total</dt>
                <dd>{money(cents(detail.total))}</dd>
              </div>
            </dl>

            <section className="flex flex-col gap-2" aria-labelledby="order-notes-heading">
              <h3 id="order-notes-heading" className="text-sm font-semibold">
                Notas
              </h3>
              <p className="rounded-lg bg-muted/40 p-3 text-sm leading-relaxed">
                {detail.notes?.trim() || 'Sin notas para este pedido.'}
              </p>
            </section>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            No se encontró el detalle del pedido.
          </p>
        )}

        {detail && !loading && (
          <DialogFooter className="flex-row items-center justify-between gap-2">
            <p className="mr-auto min-w-0 truncate text-xs text-muted-foreground" title={detail.id}>
              Folio: {detail.id}
            </p>
            {detail.status !== 'cancelled' && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" aria-label="Más acciones del pedido">
                    <MoreHorizontal data-icon="inline-start" />
                    Acciones
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={onCancel}>Cancelar pedido</DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
