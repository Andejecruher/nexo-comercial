'use client';

import { PostalAddressLookup } from '@/components/shared/catalogs/PostalAddressLookup';
import { Badge } from '@/components/ui/badge';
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
import {
  geoApi,
  type GeoAddressSuggestion,
  type GeoAddressValue,
  type GeoBarrioOption,
  type GeoBarrioPostalCode,
  type GeoEstado,
  type GeoMunicipio,
} from '@/lib/shared/geo-api';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

export type PostalArea = {
  kind: 'codigoPostal' | 'asentamientoId';
  id: string;
  label: string;
};

type AreaKind = PostalArea['kind'];
type FilterMode = 'catalog' | 'search';

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50';

export function PostalAreaPicker({
  onSelect,
  disabled = false,
  layout,
  activeArea,
}: {
  onSelect: (area: PostalArea) => void;
  disabled?: boolean;
  layout?: 'filter';
  activeArea?: PostalArea;
}) {
  if (layout === 'filter') {
    return (
      <FilterPostalAreaPicker onSelect={onSelect} disabled={disabled} activeArea={activeArea} />
    );
  }
  return <ClassicPostalAreaPicker onSelect={onSelect} disabled={disabled} />;
}

function suggestionLabel(suggestion: GeoAddressSuggestion) {
  return `${suggestion.nombre} · ${suggestion.municipio.nombre}, ${suggestion.estado.nombre} · ${suggestion.codigoPostal}`;
}

function toAddress(suggestion: GeoAddressSuggestion): GeoAddressValue {
  return {
    asentamientoId: suggestion.id,
    codigoPostal: suggestion.codigoPostal,
    estado: suggestion.estado.nombre,
    municipio: suggestion.municipio.nombre,
    colonia: suggestion.nombre,
  };
}

function toArea(kind: AreaKind, address: GeoAddressValue): PostalArea {
  return kind === 'codigoPostal'
    ? { kind, id: address.codigoPostal, label: address.codigoPostal }
    : { kind, id: address.asentamientoId ?? '', label: address.colonia };
}

function FilterPostalAreaPicker({
  onSelect,
  disabled,
}: {
  onSelect: (area: PostalArea) => void;
  disabled: boolean;
  activeArea?: PostalArea;
}) {
  const id = useId();
  const kind: AreaKind = 'codigoPostal';
  const [mode, setMode] = useState<FilterMode>('catalog');
  const [draft, setDraft] = useState<GeoAddressValue>();
  const [barrioCps, setBarrioCps] = useState<GeoBarrioPostalCode[]>();
  const [editing, setEditing] = useState(true);

  const applyAddress = useCallback(
    (address: GeoAddressValue, codigosPostales?: GeoBarrioPostalCode[]) => {
      setDraft(address);
      setBarrioCps(codigosPostales);
      setEditing(false);
      onSelect(toArea(kind, address));
    },
    [kind, onSelect],
  );

  const changeBarrioCp = (cp: GeoBarrioPostalCode) => {
    if (!draft) return;
    const next = { ...draft, codigoPostal: cp.codigoPostal, asentamientoId: cp.asentamientoId };
    setDraft(next);
    onSelect(toArea(kind, next));
  };

  const toggleMode = () => setMode((current) => (current === 'catalog' ? 'search' : 'catalog'));

  return (
    <div className="@container min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {draft && <Badge variant="secondary">Autocompletado</Badge>}
        {draft && !editing && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-9 sm:ml-auto"
            disabled={disabled}
            onClick={() => setEditing(true)}
          >
            Cambiar ubicación
          </Button>
        )}
        {editing && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="min-h-9 sm:ml-auto"
            aria-pressed={mode === 'search'}
            disabled={disabled}
            onClick={toggleMode}
          >
            {mode === 'catalog' ? 'Buscar por texto' : 'Elegir del catálogo'}
          </Button>
        )}
      </div>

      {editing &&
        (mode === 'catalog' ? (
          <CatalogPostalAreaPicker
            disabled={disabled}
            onAddress={applyAddress}
            onReset={() => {
              setDraft(undefined);
              setBarrioCps(undefined);
              setEditing(true);
            }}
          />
        ) : (
          <UnifiedPostalAreaPicker disabled={disabled} onAddress={applyAddress} />
        ))}

      {draft && (
        <LocationSummary
          id={id}
          draft={draft}
          kind={kind}
          cpOptions={barrioCps}
          disabled={disabled}
          onCpChange={changeBarrioCp}
        />
      )}

      {!draft && !editing && (
        <p className="text-sm text-muted-foreground">
          Elegí un estado y un municipio para ver todas las colonias.
        </p>
      )}
    </div>
  );
}

function LocationSummary({
  id,
  draft,
  kind,
  cpOptions,
  disabled,
  onCpChange,
}: {
  id: string;
  draft: GeoAddressValue;
  kind: AreaKind;
  cpOptions?: GeoBarrioPostalCode[];
  disabled: boolean;
  onCpChange: (cp: GeoBarrioPostalCode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Ubicación seleccionada"
      className="rounded-md border bg-muted/30 p-3"
    >
      <p role="status" className="mb-2 text-xs text-muted-foreground">
        {kind === 'codigoPostal'
          ? `Filtrando por código postal ${draft.codigoPostal}`
          : `Filtrando por colonia ${draft.colonia}`}
      </p>
      <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
        <ReadOnlySummary label="CP" value={draft.codigoPostal} />
        <ReadOnlySummary label="Estado" value={draft.estado} />
        <ReadOnlySummary label="Municipio" value={draft.municipio} />
        <ReadOnlySummary label="Colonia" value={draft.colonia} />
      </div>
      {cpOptions && cpOptions.length > 1 && (
        <div className="mt-3 max-w-56 space-y-1">
          <Label htmlFor={`${id}-cp`}>Código postal de la colonia</Label>
          <select
            id={`${id}-cp`}
            className={selectClass}
            value={draft.codigoPostal}
            disabled={disabled}
            onChange={(event) => {
              const found = cpOptions.find((entry) => entry.codigoPostal === event.target.value);
              if (found) onCpChange(found);
            }}
          >
            {cpOptions.map((entry) => (
              <option key={entry.codigoPostal} value={entry.codigoPostal}>
                {entry.codigoPostal}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function CatalogPostalAreaPicker({
  disabled,
  onAddress,
  onReset,
}: {
  disabled: boolean;
  onAddress: (address: GeoAddressValue, codigosPostales?: GeoBarrioPostalCode[]) => void;
  onReset: () => void;
}) {
  const id = useId();
  const [estados, setEstados] = useState<GeoEstado[]>();
  const [cEstado, setCEstado] = useState('');
  const [municipios, setMunicipios] = useState<GeoMunicipio[]>();
  const [municipioId, setMunicipioId] = useState('');
  const [barrios, setBarrios] = useState<GeoBarrioOption[]>();
  const [cpFilter, setCpFilter] = useState('');
  const [catalogError, setCatalogError] = useState<'estados' | 'municipios' | 'barrios'>();

  useEffect(() => {
    let active = true;
    void geoApi
      .getEstados()
      .then((result) => {
        if (active) {
          setEstados(result.ok ? result.data : []);
          setCatalogError(result.ok ? undefined : 'estados');
        }
      })
      .catch(() => {
        if (active) {
          setEstados([]);
          setCatalogError('estados');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!cEstado) {
      setMunicipios(undefined);
      return;
    }
    let active = true;
    setMunicipios(undefined);
    setCatalogError(undefined);
    void geoApi
      .getMunicipios(cEstado)
      .then((result) => {
        if (active) {
          setMunicipios(result.ok ? result.data : []);
          setCatalogError(result.ok ? undefined : 'municipios');
        }
      })
      .catch(() => {
        if (active) {
          setMunicipios([]);
          setCatalogError('municipios');
        }
      });
    return () => {
      active = false;
    };
  }, [cEstado]);

  useEffect(() => {
    if (!cEstado || !municipioId) {
      setBarrios(undefined);
      return;
    }
    let active = true;
    setBarrios(undefined);
    setCatalogError(undefined);
    void geoApi
      .getMunicipioBarrios(cEstado, municipioId)
      .then((result) => {
        if (active) {
          setBarrios(result.ok ? result.data : []);
          setCatalogError(result.ok ? undefined : 'barrios');
        }
      })
      .catch(() => {
        if (active) {
          setBarrios([]);
          setCatalogError('barrios');
        }
      });
    return () => {
      active = false;
    };
  }, [cEstado, municipioId]);

  const estado = estados?.find((entry) => entry.clave === cEstado);
  const municipio = municipios?.find((entry) => entry.id === municipioId);
  const visibleBarrios = (barrios ?? []).filter(
    (barrio) =>
      !cpFilter || barrio.codigosPostales.some((entry) => entry.codigoPostal.startsWith(cpFilter)),
  );

  function changeEstado(next: string) {
    setCEstado(next);
    setMunicipios(undefined);
    setMunicipioId('');
    setCpFilter('');
    setBarrios(undefined);
    onReset();
  }

  function changeMunicipio(next: string) {
    setMunicipioId(next);
    setCpFilter('');
    setBarrios(undefined);
    onReset();
  }

  function chooseBarrio(barrio: GeoBarrioOption) {
    if (!estado || !municipio) return;
    const entry =
      barrio.codigosPostales.find((cp) => cp.codigoPostal.startsWith(cpFilter)) ??
      barrio.codigosPostales[0];
    if (!entry) return;
    onAddress(
      {
        asentamientoId: entry.asentamientoId,
        codigoPostal: entry.codigoPostal,
        estado: estado.nombre,
        municipio: municipio.nombre,
        colonia: barrio.nombre,
      },
      barrio.codigosPostales,
    );
  }

  return (
    <div role="group" aria-label="Catálogo de ubicaciones" className="min-w-0 space-y-3">
      <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-3">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${id}-estado`}>Estado</Label>
          <select
            id={`${id}-estado`}
            className={selectClass}
            value={cEstado}
            disabled={disabled || !estados}
            onChange={(event) => changeEstado(event.target.value)}
          >
            <option value="">Seleccioná un estado</option>
            {estados?.map((entry) => (
              <option key={entry.clave} value={entry.clave}>
                {entry.nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${id}-municipio`}>Municipio</Label>
          <select
            id={`${id}-municipio`}
            className={selectClass}
            value={municipioId}
            disabled={disabled || !cEstado || !municipios}
            onChange={(event) => changeMunicipio(event.target.value)}
          >
            <option value="">Seleccioná un municipio</option>
            {municipios?.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.nombre}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`${id}-cp`}>Código postal (opcional)</Label>
          <Input
            id={`${id}-cp`}
            className="h-9"
            inputMode="numeric"
            autoComplete="off"
            maxLength={5}
            placeholder="Filtrar colonias por CP"
            value={cpFilter}
            disabled={disabled || !municipioId}
            onChange={(event) => setCpFilter(event.target.value.replace(/\D/g, '').slice(0, 5))}
          />
        </div>
      </div>

      {catalogError && (
        <p role="alert" className="text-sm text-destructive">
          No pudimos consultar el catálogo de ubicaciones. Intenta de nuevo.
        </p>
      )}

      <div className="min-w-0 space-y-1">
        <Label id={`${id}-barrios-label`}>Colonia o barrio</Label>
        <Command label="Colonia o barrio" className="rounded-md border">
          <CommandInput
            aria-labelledby={`${id}-barrios-label`}
            autoComplete="off"
            disabled={disabled || !municipioId}
            placeholder="Buscar colonia o barrio…"
          />
          {barrios && (
            <p role="status" className="px-3 py-1.5 text-xs text-muted-foreground">
              {cpFilter
                ? `${visibleBarrios.length} de ${barrios.length} colonias para el CP ${cpFilter}`
                : `${barrios.length} colonias de ${municipio?.nombre ?? 'este municipio'}`}
            </p>
          )}
          <CommandList label="Colonias" className="max-h-72 overscroll-contain">
            {!cEstado || !municipioId ? (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                Elegí un estado y un municipio para ver todas las colonias.
              </p>
            ) : (
              <>
                {barrios && !visibleBarrios.length && (
                  <CommandEmpty>No encontramos colonias para esa búsqueda.</CommandEmpty>
                )}
                <CommandGroup>
                  {visibleBarrios.map((barrio) => (
                    <CommandItem
                      key={barrio.matchKey}
                      value={`${barrio.nombre} ${barrio.matchKey}`}
                      keywords={barrio.codigosPostales.map((entry) => entry.codigoPostal)}
                      className="min-h-11 cursor-pointer aria-selected:bg-primary/12"
                      onSelect={() => chooseBarrio(barrio)}
                    >
                      <Check className="size-4 shrink-0 opacity-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 break-words text-sm">{barrio.nombre}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {barrio.codigosPostales.length === 1
                          ? barrio.codigosPostales[0]?.codigoPostal
                          : `${barrio.codigosPostales.length} CPs`}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </div>
    </div>
  );
}

function UnifiedPostalAreaPicker({
  disabled,
  onAddress,
}: {
  disabled: boolean;
  onAddress: (address: GeoAddressValue) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [portalContainer, setPortalContainer] = useState<HTMLElement>();
  const PAGE_SIZE = 20;
  const [suggestions, setSuggestions] = useState<GeoAddressSuggestion[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState(false);

  const search = query.trim();
  const waiting = search !== debouncedQuery;
  const isOpen = open && !disabled;

  useEffect(() => {
    if (!isOpen || !waiting) return;
    const timer = setTimeout(() => setDebouncedQuery(search), 300);
    return () => clearTimeout(timer);
  }, [isOpen, search, waiting]);

  useEffect(() => {
    // Reset accumulated results whenever the query or open state changes.
    setSuggestions([]);
    setOffset(0);
    setHasMore(false);
  }, [debouncedQuery, isOpen]);

  useEffect(() => {
    if (!isOpen || waiting || search.length < 2) {
      setSuggestions([]);
      setSearchError(false);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setSearchError(false);
    void geoApi
      .getSuggestions(search, PAGE_SIZE, 0)
      .then((result) => {
        if (active) {
          if (!result.ok) {
            setSuggestions([]);
            setSearchError(true);
          } else {
            const data = result.data;
            setSuggestions(data);
            setOffset(data.length);
            setHasMore(data.length === PAGE_SIZE);
          }
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setSuggestions([]);
          setSearchError(true);
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [isOpen, search, waiting, debouncedQuery]);

  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore || search.length < 2) return;
    setLoadingMore(true);
    void geoApi
      .getSuggestions(search, PAGE_SIZE, offset)
      .then((result) => {
        const data = result.ok ? result.data : [];
        setSuggestions((prev) => [...prev, ...data]);
        setOffset((prev) => prev + data.length);
        setHasMore(result.ok && data.length === PAGE_SIZE);
        setLoadingMore(false);
      })
      .catch(() => setLoadingMore(false));
  }, [loadingMore, hasMore, search, offset]);

  function changeOpen(next: boolean) {
    if (next) {
      const host = trigger.current?.closest(
        '[data-slot="dialog-content"], [data-slot="drawer-content"]',
      );
      setPortalContainer(host instanceof HTMLElement ? host : undefined);
    } else {
      setQuery('');
      setDebouncedQuery('');
      setSuggestions([]);
      setSearchError(false);
    }
    setOpen(next);
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <Label>Buscar ubicación</Label>
      <Popover open={isOpen} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="outline"
            className="h-11 w-full justify-between font-normal shadow-xs"
            disabled={disabled}
          >
            <span className="min-w-0 flex-1 truncate text-left">
              {query || 'Escribe CP, colonia, municipio o estado…'}
            </span>
            <Search className="size-4 shrink-0 opacity-50" aria-hidden="true" />
            <ChevronsUpDown className="size-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          {...(portalContainer ? { container: portalContainer } : {})}
          align="start"
          sideOffset={6}
          aria-label="Sugerencias de ubicación"
          onWheel={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
          className="pointer-events-auto z-60 w-(--radix-popover-trigger-width) max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg p-0 motion-reduce:animate-none"
        >
          <Command
            label="Buscar por código postal, colonia, municipio o estado"
            shouldFilter={false}
          >
            <CommandInput
              value={query}
              onValueChange={setQuery}
              autoComplete="off"
              placeholder="Escribe CP, colonia, municipio o estado…"
            />
            {(loading || waiting) && search.length >= 2 && (
              <p role="status" className="px-3 py-2 text-sm">
                Buscando ubicaciones…
              </p>
            )}
            {search.length < 2 && (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                Escribe al menos 2 caracteres para buscar.
              </p>
            )}
            {searchError && (
              <p role="alert" className="px-3 py-2 text-sm text-destructive">
                No pudimos consultar el catálogo postal. Intenta de nuevo.
              </p>
            )}
            <CommandList
              label="Ubicaciones"
              className="max-h-72 overscroll-contain"
              onScroll={(event) => {
                const target = event.currentTarget;
                if (target.scrollTop + target.clientHeight >= target.scrollHeight - 40) {
                  loadMore();
                }
              }}
            >
              {!loading &&
                !waiting &&
                search.length >= 2 &&
                !suggestions.length &&
                !searchError && (
                  <CommandEmpty>No encontramos ubicaciones para esa búsqueda.</CommandEmpty>
                )}
              {loadingMore && (
                <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                  Cargando más ubicaciones…
                </p>
              )}
              <CommandGroup>
                {suggestions.map((suggestion) => (
                  <CommandItem
                    key={suggestion.id}
                    value={suggestion.id}
                    keywords={[suggestionLabel(suggestion)]}
                    className="min-h-11 cursor-pointer aria-selected:bg-primary/12"
                    onSelect={() => onAddress(toAddress(suggestion))}
                  >
                    <Check className="size-4 shrink-0 opacity-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 break-words text-sm">
                      {suggestionLabel(suggestion)}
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

function ReadOnlySummary({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Input className="h-9 bg-background text-sm" readOnly value={value} aria-label={label} />
    </div>
  );
}

function ClassicPostalAreaPicker({
  onSelect,
  disabled,
}: {
  onSelect: (area: PostalArea) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<GeoAddressValue | null>(null);
  const codigoPostal = draft?.codigoPostal ?? '';
  const asentamientoId = draft?.asentamientoId;
  return (
    <div className="min-w-0 space-y-3">
      <PostalAddressLookup value={draft} onChange={setDraft} disabled={disabled} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !/^[0-9]{5}$/.test(codigoPostal)}
          onClick={() => onSelect({ kind: 'codigoPostal', id: codigoPostal, label: codigoPostal })}
        >
          Por código postal
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !asentamientoId}
          onClick={() => {
            if (asentamientoId && draft) {
              onSelect({ kind: 'asentamientoId', id: asentamientoId, label: draft.colonia });
            }
          }}
        >
          Por colonia
        </Button>
      </div>
    </div>
  );
}
