'use client';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { ApiResponse } from '@/lib/shared/api-client';
import { geoApi, type GeoAddressValue, type GeoAsentamiento } from '@/lib/shared/geo-api';
import { cn } from '@/lib/shared/utils';
import { Check, ChevronsUpDown } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface PostalAddressLookupProps {
  value: GeoAddressValue | null;
  /** Emite también valores parciales mientras se completa la dirección. */
  onChange: (value: GeoAddressValue) => void;
  /** Indica una edición del usuario, no la hidratación automática de un CP precargado. */
  onEdit?: () => void;
  /** Indica que la consulta de CP sigue en curso o no pudo completarse. */
  onLookupBlockedChange?: (blocked: boolean) => void;
  disabled?: boolean;
  error?: string;
  required?: boolean;
  defaultCp?: string;
  layout?: 'filter';
}

const emptyAddress: GeoAddressValue = {
  asentamientoId: null,
  codigoPostal: '',
  estado: '',
  municipio: '',
  colonia: '',
};
const inputClass = 'h-11 rounded-lg bg-background';
const selectClass = `border-input w-full min-w-0 rounded-md border px-3 text-base shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 md:text-sm ${inputClass}`;
const locationGrid = 'grid min-w-0 gap-3 @sm:grid-cols-2';
const filterGrid = 'grid min-w-0 grid-cols-2 items-start gap-3 @2xl:grid-cols-4';

function postalDigits(input: string) {
  return input.replace(/[^0-9]/g, '').slice(0, 5);
}

function withColony(address: GeoAddressValue, colony: GeoAsentamiento): GeoAddressValue {
  return {
    ...address,
    asentamientoId: colony.id,
    codigoPostal: colony.codigoPostal,
    colonia: colony.nombre,
  };
}

function useGeoRequest<T>(load: (() => Promise<ApiResponse<T>>) | undefined) {
  const [settled, setSettled] = useState<{ load: typeof load; response: ApiResponse<T> }>();

  useEffect(() => {
    if (!load) return;
    let active = true;
    void load().then((response) => {
      if (active) setSettled({ load, response });
    });
    return () => {
      active = false;
    };
  }, [load]);

  // Una respuesta anterior no se muestra mientras cambia el código o el filtro.
  const response = load && settled?.load === load ? settled.response : undefined;
  return { response, loading: Boolean(load && !response) };
}

export function PostalAddressLookup({
  value,
  onChange,
  onEdit,
  onLookupBlockedChange,
  disabled = false,
  error,
  required = false,
  defaultCp,
  layout,
}: PostalAddressLookupProps) {
  const id = useId();
  const errorId = error ? `${id}-error` : undefined;
  const current = value ?? emptyAddress;
  const [initialCp, setInitialCp] = useState(() => postalDigits(defaultCp ?? ''));
  const [reverse, setReverse] = useState<{ cEstado: string; municipioId: string }>();
  const [manualCp, setManualCp] = useState<string>();
  const manualInput = useRef<HTMLInputElement>(null);
  const cp = current.codigoPostal || initialCp;
  const compact = layout === 'filter';
  const gridNotice = compact ? 'col-span-full order-last empty:absolute' : undefined;
  const lookup = useCallback(() => geoApi.getByPostalCode(cp), [cp]);
  const { response, loading } = useGeoRequest(
    !reverse && !disabled && /^[0-9]{5}$/.test(cp) ? lookup : undefined,
  );
  const postal = response?.ok ? response.data : undefined;
  const notFound = response?.ok === false && response.status === 404;
  const lookupFailed = response?.ok === false && !notFound;
  const manual =
    notFound && (manualCp === cp || Boolean(current.colonia && !current.asentamientoId));
  const cpDescription = [!reverse && errorId, notFound && `${id}-not-found`]
    .filter(Boolean)
    .join(' ');

  useEffect(() => {
    if (manual && manualCp === cp) manualInput.current?.focus();
  }, [cp, manual, manualCp]);

  useEffect(() => {
    if (current.codigoPostal && initialCp) setInitialCp('');
    if (notFound && current.codigoPostal !== cp) {
      onChange({ ...emptyAddress, codigoPostal: cp });
    }
    if (!postal) return;

    const { estado, municipio, asentamientos } = postal;
    const colony =
      asentamientos.find(({ id }) => id === current.asentamientoId) ??
      (asentamientos.length === 1 ? asentamientos[0] : undefined);
    const location = {
      ...emptyAddress,
      codigoPostal: cp,
      estado: estado.nombre,
      municipio: municipio.nombre,
    };
    const next = colony ? withColony(location, colony) : location;
    if (
      next.asentamientoId !== current.asentamientoId ||
      next.codigoPostal !== current.codigoPostal ||
      next.estado !== current.estado ||
      next.municipio !== current.municipio ||
      next.colonia !== current.colonia
    ) {
      onChange(next);
    }
  }, [cp, current, initialCp, notFound, onChange, postal]);

  useEffect(() => {
    onLookupBlockedChange?.(loading || lookupFailed);
  }, [loading, lookupFailed, onLookupBlockedChange]);

  function editCp(input: string) {
    const nextCp = postalDigits(input);
    if (nextCp === cp) return;
    setInitialCp('');
    setManualCp(undefined);
    editAddress({ ...emptyAddress, codigoPostal: nextCp });
  }

  function editAddress(address: GeoAddressValue) {
    onEdit?.();
    onChange(address);
  }

  const switchSearch = (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        'min-h-11 max-w-full px-2 text-primary whitespace-normal',
        compact && 'col-span-full justify-self-start',
      )}
      onClick={() => {
        setReverse(
          reverse
            ? undefined
            : {
                cEstado: postal?.estado.clave ?? '',
                municipioId: postal?.municipio.id ?? '',
              },
        );
      }}
    >
      {reverse
        ? 'Volver a buscar por código postal'
        : compact
          ? 'Buscar por colonia'
          : 'No sé mi código postal'}
    </Button>
  );

  return (
    <fieldset disabled={disabled} className="@container min-w-0 space-y-3">
      <legend className="sr-only">Dirección postal</legend>
      <div className={compact ? filterGrid : 'space-y-3'}>
        <div className={compact ? 'contents' : 'flex flex-wrap items-end gap-x-3 gap-y-1'}>
          <div className="min-w-0 flex-1 basis-32 space-y-1.5">
            <Label htmlFor={`${id}-cp`}>{compact ? 'CP' : 'Código postal'}</Label>
            <Input
              id={`${id}-cp`}
              className={inputClass}
              autoComplete={compact ? 'off' : 'postal-code'}
              inputMode="numeric"
              value={reverse ? current.codigoPostal : cp}
              readOnly={Boolean(reverse)}
              required={required && !reverse}
              pattern="[0-9]{5}"
              aria-invalid={Boolean((error && !reverse) || (notFound && !manual))}
              aria-describedby={cpDescription || undefined}
              onChange={(event) => editCp(event.target.value)}
            />
          </div>
          {!compact && switchSearch}
        </div>

        {reverse ? (
          <ReverseFields
            id={id}
            initial={reverse}
            current={current}
            onChange={editAddress}
            disabled={disabled}
            errorId={errorId}
            required={required}
            compact={compact}
          />
        ) : (
          <>
            <div role="status" className={cn('text-sm text-muted-foreground', gridNotice)}>
              {loading && 'Buscando el código postal…'}
              {notFound && (
                <span id={`${id}-not-found`}>No encontramos el código postal en el catálogo.</span>
              )}
            </div>
            {lookupFailed && (
              <p role="alert" className={cn('text-sm text-destructive', gridNotice)}>
                No pudimos consultar el código postal. Puedes buscar por estado y municipio.
              </p>
            )}

            <div className={compact ? 'contents' : locationGrid}>
              <ReadOnlyField id={`${id}-state`} label="Estado" value={current.estado} />
              <ReadOnlyField
                id={`${id}-municipality`}
                label="Municipio"
                value={current.municipio}
              />
            </div>

            {postal && postal.asentamientos.length > 1 ? (
              <ColonyPicker
                key={cp}
                id={`${id}-colony`}
                selected={current}
                items={postal.asentamientos}
                disabled={disabled}
                required={required}
                errorId={errorId}
                onSelect={(colony) => editAddress(withColony(current, colony))}
              />
            ) : manual ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-colony`}>Colonia</Label>
                <Input
                  ref={manualInput}
                  id={`${id}-colony`}
                  className={inputClass}
                  required={required}
                  value={current.colonia}
                  aria-invalid={Boolean(error)}
                  aria-describedby={errorId}
                  onChange={(event) =>
                    editAddress({ ...emptyAddress, codigoPostal: cp, colonia: event.target.value })
                  }
                />
              </div>
            ) : (
              <ReadOnlyField id={`${id}-colony`} label="Colonia" value={current.colonia} />
            )}

            {notFound && !manual && (
              <Button
                type="button"
                variant="outline"
                className={cn('h-11', compact && 'col-span-full justify-self-start')}
                onClick={() => setManualCp(cp)}
              >
                Escribir colonia
              </Button>
            )}
          </>
        )}

        {compact && switchSearch}
        {error && (
          <p id={errorId} role="alert" className={cn('text-sm text-destructive', gridNotice)}>
            {error}
          </p>
        )}
      </div>
    </fieldset>
  );
}

function ReadOnlyField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className={inputClass} readOnly value={value} />
    </div>
  );
}

interface ReverseFieldsProps extends Pick<PostalAddressLookupProps, 'onChange'> {
  id: string;
  initial: { cEstado: string; municipioId: string };
  current: GeoAddressValue;
  disabled: boolean;
  required: boolean;
  errorId?: string;
  compact: boolean;
}

function ReverseFields({
  id,
  initial,
  current,
  onChange,
  disabled,
  required,
  errorId,
  compact,
}: ReverseFieldsProps) {
  const [{ cEstado, municipioId }, setScope] = useState(initial);
  const states = useGeoRequest(disabled ? undefined : geoApi.getEstados);
  const loadMunicipalities = useCallback(() => geoApi.getMunicipios(cEstado), [cEstado]);
  const municipalities = useGeoRequest(!disabled && cEstado ? loadMunicipalities : undefined);
  const stateItems = states.response?.ok ? states.response.data : [];
  const municipalityItems = municipalities.response?.ok ? municipalities.response.data : [];
  const estado = stateItems.find(({ clave }) => clave === cEstado)?.nombre ?? '';
  const municipio = municipalityItems.find(({ id }) => id === municipioId)?.nombre ?? '';

  return (
    <>
      <div className={compact ? 'contents' : locationGrid}>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-state`}>Estado</Label>
          <select
            id={`${id}-state`}
            className={selectClass}
            required={required}
            disabled={!stateItems.length}
            value={cEstado}
            onChange={(event) => {
              const clave = event.target.value;
              setScope({ cEstado: clave, municipioId: '' });
              onChange({
                ...emptyAddress,
                estado: stateItems.find((item) => item.clave === clave)?.nombre ?? '',
              });
            }}
          >
            <option value="">
              {states.loading ? 'Cargando estados…' : 'Selecciona un estado'}
            </option>
            {stateItems.map(({ clave, nombre }) => (
              <option key={clave} value={clave}>
                {nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${id}-municipality`}>Municipio</Label>
          <select
            id={`${id}-municipality`}
            className={selectClass}
            required={required}
            disabled={!municipalityItems.length}
            value={municipioId}
            onChange={(event) => {
              const selected = event.target.value;
              setScope({ cEstado, municipioId: selected });
              onChange({
                ...emptyAddress,
                estado,
                municipio: municipalityItems.find((item) => item.id === selected)?.nombre ?? '',
              });
            }}
          >
            <option value="">
              {municipalities.loading ? 'Cargando municipios…' : 'Selecciona un municipio'}
            </option>
            {municipalityItems.map(({ id, nombre }) => (
              <option key={id} value={id}>
                {nombre}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div
        role="status"
        className={cn(
          'text-sm text-muted-foreground',
          compact && 'col-span-full order-last empty:absolute',
        )}
      >
        {states.loading && 'Cargando estados…'}
        {municipalities.loading && 'Cargando municipios…'}
        {municipalities.response?.ok &&
          !municipalityItems.length &&
          'No hay municipios disponibles para este estado.'}
      </div>
      {(states.response?.ok === false || municipalities.response?.ok === false) && (
        <p
          role="alert"
          className={cn('text-sm text-destructive', compact && 'col-span-full order-last')}
        >
          {states.response?.ok === false
            ? 'No pudimos cargar los estados.'
            : 'No pudimos cargar los municipios.'}
        </p>
      )}
      <ColonyPicker
        key={`${cEstado}:${municipioId}`}
        id={`${id}-colony`}
        selected={
          current.estado === estado && current.municipio === municipio ? current : emptyAddress
        }
        scope={{ cEstado, municipioId }}
        disabled={disabled || !municipio}
        required={required}
        errorId={errorId}
        onSelect={(colony) => onChange(withColony({ ...emptyAddress, estado, municipio }, colony))}
      />
    </>
  );
}

interface ColonyPickerProps {
  id: string;
  selected: GeoAddressValue;
  items?: GeoAsentamiento[];
  scope?: { cEstado: string; municipioId: string };
  disabled: boolean;
  required: boolean;
  errorId?: string;
  onSelect: (colony: GeoAsentamiento) => void;
}

function ColonyPicker({
  id,
  selected,
  items,
  scope,
  disabled,
  required,
  errorId,
  onSelect,
}: ColonyPickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [portalContainer, setPortalContainer] = useState<HTMLElement>();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const cEstado = scope?.cEstado;
  const municipioId = scope?.municipioId;
  const isOpen = open && !disabled;
  const search = query.trim();
  const remote = Boolean(scope);
  const waiting = remote && search !== debouncedQuery;

  useEffect(() => {
    if (!isOpen || !waiting) return;
    const timer = setTimeout(() => setDebouncedQuery(search), 300);
    return () => clearTimeout(timer);
  }, [isOpen, search, waiting]);

  const load = useCallback(
    () => geoApi.searchAsentamientos({ cEstado, municipioId, search: debouncedQuery || undefined }),
    [cEstado, municipioId, debouncedQuery],
  );
  const { response, loading } = useGeoRequest(isOpen && remote && !waiting ? load : undefined);
  const colonies = items ?? (response?.ok ? response.data : []);

  function changeOpen(next: boolean) {
    if (next) {
      const host = trigger.current?.closest(
        '[data-slot="dialog-content"], [data-slot="drawer-content"]',
      );
      setPortalContainer(host instanceof HTMLElement ? host : undefined);
    } else {
      setQuery('');
      setDebouncedQuery('');
    }
    setOpen(next);
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id}>
        Colonia{required && <span className="sr-only"> (obligatoria)</span>}
      </Label>
      <Popover open={isOpen} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={trigger}
            id={id}
            type="button"
            variant="outline"
            className={cn(
              inputClass,
              'w-full justify-between font-normal shadow-xs',
              !selected.colonia && 'text-muted-foreground',
            )}
            aria-labelledby={`${id}-label ${id}-selection`}
            aria-invalid={Boolean(errorId)}
            aria-describedby={errorId}
            disabled={disabled}
          >
            <span id={`${id}-selection`} className="min-w-0 truncate">
              {selected.colonia || 'Selecciona una colonia'}
            </span>
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          {...(portalContainer ? { container: portalContainer } : {})}
          align="start"
          sideOffset={6}
          aria-label="Elegir colonia"
          onWheel={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
          className="pointer-events-auto z-60 w-(--radix-popover-trigger-width) max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg p-0 motion-reduce:animate-none"
        >
          <Command label="Buscar colonia" shouldFilter={!remote}>
            <CommandInput
              value={query}
              onValueChange={setQuery}
              autoComplete="off"
              placeholder="Buscar colonia…"
            />
            {(loading || waiting) && (
              <p role="status" className="px-3 py-2 text-sm">
                Buscando colonias…
              </p>
            )}
            {response?.ok === false && (
              <p role="alert" className="px-3 py-2 text-sm text-destructive">
                No pudimos buscar colonias.
              </p>
            )}
            <CommandList label="Colonias" className="max-h-60 overscroll-contain">
              {!remote && <CommandEmpty>No encontramos colonias.</CommandEmpty>}
              {response?.ok && !colonies.length && (
                <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                  No encontramos colonias.
                </p>
              )}
              <CommandGroup>
                {colonies.map((colony) => (
                  <CommandItem
                    key={colony.id}
                    value={colony.id}
                    keywords={[colony.nombre]}
                    className="min-h-11 cursor-pointer aria-selected:bg-primary/12"
                    onSelect={() => {
                      onSelect(colony);
                      changeOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        'size-4 shrink-0 text-primary',
                        selected.asentamientoId !== colony.id && 'opacity-0',
                      )}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words">{colony.nombre}</span>
                      {remote && (
                        <span className="text-xs text-muted-foreground">{colony.codigoPostal}</span>
                      )}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
