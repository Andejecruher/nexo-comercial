'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { Copy, Mail, MessageCircle } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useOptionalTenant } from '@/hooks/shared/useTenant';
import { ordersApi, type ContactDetail } from '@/lib/orders/api';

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

function fieldValue(value: unknown) {
  if (value == null) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? String(value);
}

export function OrderContactDialog({
  contactId,
  open,
  onOpenChange,
}: {
  contactId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [copyError, setCopyError] = useState('');
  const [copied, setCopied] = useState(false);
  const tenantId = useOptionalTenant()?.activeTenant?.tenant.id;
  const {
    data: contact,
    error,
    isLoading,
  } = useSWR<ContactDetail>(
    open && tenantId && contactId ? ['commerce-contact', tenantId, contactId] : null,
    () => ordersApi.contact(contactId!),
    { shouldRetryOnError: false },
  );
  const customFields = Object.entries(contact?.customFields ?? {});
  const phoneDigits = contact?.phone?.replace(/\D/g, '') ?? '';

  async function copyPhone() {
    if (!contact?.phone) return;
    setCopyError('');
    setCopied(false);
    try {
      await navigator.clipboard.writeText(contact.phone);
      setCopied(true);
    } catch {
      setCopyError('No se pudo copiar el teléfono desde este navegador.');
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setCopyError('');
          setCopied(false);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Ficha del contacto</DialogTitle>
          <DialogDescription>Datos obtenidos del registro del contacto.</DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <div className="flex flex-col gap-3" role="status" aria-label="Cargando contacto">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error instanceof Error
              ? error.message
              : 'No se pudieron cargar los datos del contacto.'}
          </p>
        ) : contact ? (
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-3 rounded-lg border p-4">
              <Avatar className="size-11">
                <AvatarFallback>{initials(contact.name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <h3 className="truncate font-semibold">{contact.name}</h3>
                <p className="text-xs text-muted-foreground">ID {contact.id}</p>
              </div>
            </div>

            <section className="flex flex-col gap-3" aria-label="Datos de contacto">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div className="flex min-w-0 items-center gap-2">
                  <MessageCircle className="size-4 text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">Teléfono</p>
                    <p className="break-all text-sm font-medium">
                      {contact.phone || 'No registrado'}
                    </p>
                  </div>
                </div>
                {contact.phone && (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copyPhone()}
                      aria-label={`${copied ? 'Teléfono copiado' : 'Copiar teléfono'} ${contact.phone}`}
                    >
                      <Copy data-icon="inline-start" />
                      {copied ? 'Copiado' : 'Copiar'}
                    </Button>
                    {copied && (
                      <span role="status" className="text-xs text-muted-foreground">
                        Teléfono copiado
                      </span>
                    )}
                    {phoneDigits && (
                      <Button type="button" variant="outline" size="sm" asChild>
                        <a href={`https://wa.me/${phoneDigits}`} target="_blank" rel="noreferrer">
                          <MessageCircle data-icon="inline-start" />
                          WhatsApp
                        </a>
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {copyError && (
                <p role="alert" className="text-sm text-destructive">
                  {copyError}
                </p>
              )}

              <div className="flex items-center gap-2 rounded-lg border p-3">
                <Mail className="size-4 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Correo electrónico</p>
                  {contact.email ? (
                    <a
                      className="break-all text-sm font-medium text-primary underline-offset-4 hover:underline"
                      href={`mailto:${contact.email}`}
                    >
                      {contact.email}
                    </a>
                  ) : (
                    <p className="text-sm">No registrado</p>
                  )}
                </div>
              </div>
            </section>

            <section className="flex flex-col gap-3" aria-labelledby="contact-fields-heading">
              <h3 id="contact-fields-heading" className="text-sm font-semibold">
                Campos personalizados
              </h3>
              {customFields.length ? (
                <dl className="grid gap-3 sm:grid-cols-2">
                  {customFields.map(([key, value]) => (
                    <div key={key} className="min-w-0 rounded-lg border p-3">
                      <dt className="truncate text-xs font-medium text-muted-foreground">{key}</dt>
                      <dd className="mt-1 break-words text-sm">{fieldValue(value)}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-sm text-muted-foreground">No hay campos personalizados.</p>
              )}
            </section>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Selecciona un contacto para ver su ficha.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
