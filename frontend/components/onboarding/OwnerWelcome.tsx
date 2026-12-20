'use client';

import { BrandLogo } from '@/components/shared/brand/brand-logo';
import {
  TenantBrandingProvider,
  contrastRatio,
  foregroundFor,
} from '@/components/shared/tenant-branding-provider';
import { useAuth } from '@/hooks/shared/useAuth';
import { useTenant } from '@/hooks/shared/useTenant';
import {
  fetchOwnerTenant,
  saveOwnerBranding,
  type OwnerTenantContext,
} from '@/lib/onboarding/tenant-api';
import {
  normalizeHexColor,
  OWNER_LOGO_MIME_TYPES,
  ownerBrandingInputSchema,
  ownerLogoError,
} from '@/lib/shared/tenant/owner-branding-api';
import { tryRefreshToken, apiClient } from '@/lib/shared/api-client';
import { authStorage, type StoredUser, type UserRole } from '@/lib/shared/auth-storage';
import { hasPanelAccess } from '@/lib/shared/panel-access';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  LayoutGrid,
  Loader2,
  LogOut,
  Mail,
  Package,
  ShieldCheck,
  ShoppingBag,
  TriangleAlert,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';

type ViewState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: OwnerTenantContext }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string };

const tenantStatusCopy: Record<
  OwnerTenantContext['tenant']['status'],
  { label: string; detail: string; tone: 'pending' | 'active' | 'blocked' }
> = {
  pending: {
    label: 'Pendiente de habilitación',
    detail:
      'Tu espacio ya existe. Terminá de configurar tu marca y luego podrás entrar a la plataforma.',
    tone: 'pending',
  },
  active: {
    label: 'Espacio habilitado',
    detail: 'Tu espacio está activo y listo para comenzar a operar.',
    tone: 'active',
  },
  inactive: {
    label: 'Espacio inactivo',
    detail: 'Tu espacio está temporalmente inactivo. Contactá al equipo de Nexo para reactivarlo.',
    tone: 'blocked',
  },
  suspended: {
    label: 'Espacio suspendido',
    detail: 'Tu espacio está suspendido. Contactá al equipo de Nexo para revisar la situación.',
    tone: 'blocked',
  },
};

const toneClass = {
  pending: 'border-amber-300/60 bg-amber-50 text-amber-900',
  active: 'border-emerald-300/60 bg-emerald-50 text-emerald-900',
  blocked: 'border-rose-300/60 bg-rose-50 text-rose-900',
} as const;

/**
 * Motion budget (Emil Kowalski): onboarding is a rare, first-time flow, so the
 * delight budget lives here — but only to prevent jarring color/logo changes
 * and to give press feedback. Cheapest tool wins: named CSS transitions
 * (background-color/color/border-color), strong ease-out curve, 200ms max,
 * retargetable mid-flight when the picker is dragged, disabled under
 * prefers-reduced-motion. No `transition: all`, no `ease-in`, no springs:
 * nothing here is gesture-driven.
 */
const colorTransition =
  'transition-[background-color,color,border-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none';
const pressFeedback =
  'transition-transform duration-100 ease-out active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100';

const COLOR_PRESETS = [
  { name: 'Azul confianza', primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  { name: 'Verde campo', primaryColor: '#15803D', secondaryColor: '#052E16' },
  { name: 'Terracota', primaryColor: '#C2410C', secondaryColor: '#431407' },
  { name: 'Ciruela', primaryColor: '#86198F', secondaryColor: '#3B0764' },
] as const;

const LOGO_ACCEPT = [...OWNER_LOGO_MIME_TYPES, '.png', '.jpg', '.jpeg', '.svg', '.webp'].join(',');

export function OwnerWelcome() {
  const { status, user, logout } = useAuth();
  const router = useRouter();
  const [state, setState] = useState<ViewState>({ kind: 'loading' });
  const panelAccess = hasPanelAccess(user?.roles);

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.replace('/login?redirectTo=%2Fonboarding%2Fwelcome');
      return;
    }
    if (status !== 'authenticated') return;
    if (panelAccess) {
      router.replace('/admin');
      return;
    }

    let active = true;
    setState({ kind: 'loading' });
    void fetchOwnerTenant().then((response) => {
      if (!active) return;
      if (response.ok) {
        setState({ kind: 'ready', data: response.data });
        return;
      }
      if (response.status === 401 || response.status === 403) {
        setState({ kind: 'forbidden' });
        return;
      }
      setState({ kind: 'error', message: response.message });
    });

    return () => {
      active = false;
    };
  }, [status, user?.id, panelAccess, router]);

  if (status === 'loading' || status === 'refreshing' || state.kind === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex items-center gap-3 text-sm font-semibold text-muted-foreground">
          <Loader2 className="size-5 animate-spin text-primary" aria-hidden />
          Preparando tu espacio…
        </div>
      </main>
    );
  }

  if (state.kind === 'forbidden' || state.kind === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-3xl border border-border bg-card p-8 text-center shadow-sm">
          <ShieldCheck className="mx-auto size-9 text-primary" aria-hidden />
          <h1 className="mt-4 text-xl font-black tracking-tight text-foreground">
            No pudimos abrir tu espacio
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {state.kind === 'forbidden'
              ? 'Tu sesión no está asociada a un espacio de trabajo disponible.'
              : state.message}
          </p>
          <button
            type="button"
            className="mt-6 w-full rounded-full bg-primary px-5 py-3 text-sm font-bold text-primary-foreground"
            onClick={() => void logout()}
          >
            Cerrar sesión
          </button>
        </div>
      </main>
    );
  }

  return <OwnerWorkspace key={state.data.tenant.id} data={state.data} logout={logout} />;
}

function usePreviewColor(raw: string, initial: string): string {
  const [lastValid, setLastValid] = useState(initial);
  useEffect(() => {
    const normalized = normalizeHexColor(raw);
    if (normalized) setLastValid(normalized);
  }, [raw]);
  return normalizeHexColor(raw) ?? lastValid;
}

function OwnerWorkspace({ data, logout }: { data: OwnerTenantContext; logout: () => unknown }) {
  const router = useRouter();
  const { refreshTenants } = useTenant();
  const [branding, setBranding] = useState(data.branding);
  const [primaryColor, setPrimaryColor] = useState(branding.primaryColor);
  const [secondaryColor, setSecondaryColor] = useState(branding.secondaryColor);
  const [logo, setLogo] = useState<File>();
  const [removeLogo, setRemoveLogo] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tenant = tenantStatusCopy[data.tenant.status];
  const initial = data.tenant.name.trim().charAt(0).toUpperCase() || 'N';
  const previewPrimary = usePreviewColor(primaryColor, branding.primaryColor);
  const previewSecondary = usePreviewColor(secondaryColor, branding.secondaryColor);
  const displayedLogo = previewUrl ?? (removeLogo ? undefined : branding.logoUrl);
  const brandingComplete = Boolean(branding.onboardingCompletedAt);

  useEffect(() => {
    if (!logo) {
      setPreviewUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(logo);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [logo]);

  function handleLogoFile(file: File | undefined) {
    if (!file) return;
    const message = ownerLogoError(file);
    setError(message);
    if (message) {
      setLogo(undefined);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setLogo(file);
    setRemoveLogo(false);
  }

  function clearLogo() {
    if (logo) {
      setLogo(undefined);
      setError(undefined);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setRemoveLogo(true);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!saving) handleLogoFile(event.dataTransfer.files?.[0]);
  }

  /**
   * Saving the branding grants the Owner the SUPER_ADMIN role server-side, but
   * the current JWT, the stored user and the cached tenant list still carry the
   * pre-grant state. Rotate the tokens (the refresh re-reads `user_roles`),
   * re-sync the full profile from `/auth/me` (roles, permissions, scope) and
   * reload the tenant memberships (branding + role) before announcing the
   * change: `vc:user-updated` flips `panelAccess` in the parent, which redirects
   * to `/admin`, so every consumer must already be fresh when it fires.
   * Best-effort: the explicit platform CTA repeats this before entering.
   */
  async function refreshSessionRoles(): Promise<void> {
    try {
      if (!(await tryRefreshToken())) return;
      const me = await apiClient.get<{
        user?: {
          roles?: string[];
          fullName?: string | null;
          permissions?: string[];
          permissionsByModule?: Record<string, string[]>;
          scope?: StoredUser['scope'];
          isActive?: boolean;
        };
      }>('/auth/me');
      if (!me.ok || !me.data.user) return;
      const stored = authStorage.getUser();
      if (!stored) return;
      const profile = me.data.user;
      authStorage.setUser({
        ...stored,
        fullName: profile.fullName ?? stored.fullName,
        roles: (profile.roles as UserRole[] | undefined) ?? stored.roles,
        permissions: profile.permissions ?? stored.permissions ?? [],
        ...(profile.permissionsByModule !== undefined
          ? { permissionsByModule: profile.permissionsByModule }
          : {}),
        isActive: profile.isActive ?? stored.isActive,
        ...(profile.scope !== undefined ? { scope: profile.scope } : {}),
      });
      // Branding and membership role changed with the grant: reload them while
      // the redirect is still blocked on this await.
      await refreshTenants();
      window.dispatchEvent(new CustomEvent('vc:user-updated'));
    } catch {
      // The branding is already saved; entering is retried from the CTA.
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const parsed = ownerBrandingInputSchema.safeParse({ primaryColor, secondaryColor });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Revisa los colores de la marca.');
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      const response = removeLogo
        ? await saveOwnerBranding(parsed.data, logo, true)
        : await saveOwnerBranding(parsed.data, logo);
      if (!response.ok) {
        setError(response.message);
        return;
      }
      setBranding(response.data);
      setPrimaryColor(response.data.primaryColor);
      setSecondaryColor(response.data.secondaryColor);
      setLogo(undefined);
      setRemoveLogo(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await refreshSessionRoles();
    } catch {
      setError('No se pudo guardar la marca. Inténtalo de nuevo.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <TenantBrandingProvider primaryColor={previewPrimary} secondaryColor={previewSecondary}>
      <main className="min-h-screen bg-background">
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4">
            <div className="flex items-center gap-2">
              <BrandLogo size="md" label="" />
              <span className="text-sm font-black tracking-tight text-foreground">
                Nexo Comercial
              </span>
            </div>
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-xs font-bold text-muted-foreground hover:text-foreground"
              onClick={() => void logout()}
            >
              <LogOut className="size-3.5" aria-hidden />
              Cerrar sesión
            </button>
          </div>
        </header>

        <div className="mx-auto max-w-6xl px-4 py-10">
          <section className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
            <div className="px-6 pt-8 sm:px-10">
              <h1 className="text-3xl font-black tracking-tight text-foreground">
                {data.tenant.name}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">nexo.app/{data.tenant.slug}</p>
            </div>

            <div className="grid gap-6 px-6 py-6 sm:grid-cols-2 sm:px-10">
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Propietario
                </p>
                <p className="text-sm font-bold text-foreground">{data.owner.fullName}</p>
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Mail className="size-3.5" aria-hidden />
                  {data.owner.email}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Cuenta
                </p>
                <p className="flex items-center gap-2 text-sm font-bold text-emerald-700">
                  <CheckCircle2 className="size-4" aria-hidden />
                  {data.accountStatus === 'active'
                    ? 'Activación completada'
                    : 'Activación pendiente'}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Tu contraseña quedó configurada y podés iniciar sesión con este correo.
                </p>
              </div>
            </div>

            <form
              className="border-t border-border p-6 sm:px-10"
              onSubmit={(event) => void save(event)}
            >
              <div className="grid gap-10 lg:grid-cols-2">
                <fieldset disabled={saving} className="min-w-0">
                  <h2 className="text-xl font-black tracking-tight text-foreground">
                    Configura tu marca
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Elegí los colores y el logo. La vista previa se actualiza al instante.
                  </p>

                  <div className="mt-5">
                    <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Combinaciones sugeridas
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {COLOR_PRESETS.map((preset) => {
                        const active =
                          previewPrimary === preset.primaryColor &&
                          previewSecondary === preset.secondaryColor;
                        return (
                          <button
                            key={preset.name}
                            type="button"
                            aria-label={`Usar combinación ${preset.name}`}
                            aria-pressed={active}
                            onClick={() => {
                              setPrimaryColor(preset.primaryColor);
                              setSecondaryColor(preset.secondaryColor);
                            }}
                            className={`${pressFeedback} inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold text-foreground hover:border-foreground/30 ${
                              active
                                ? 'border-foreground/40 bg-foreground/5'
                                : 'border-border bg-background'
                            }`}
                          >
                            <span className="flex -space-x-1" aria-hidden>
                              <span
                                className={`size-4 rounded-full ring-1 ring-black/10 ${colorTransition}`}
                                style={{ backgroundColor: preset.primaryColor }}
                              />
                              <span
                                className={`size-4 rounded-full ring-1 ring-black/10 ${colorTransition}`}
                                style={{ backgroundColor: preset.secondaryColor }}
                              />
                            </span>
                            {preset.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-5 grid gap-4 sm:grid-cols-2">
                    <ColorField
                      label="Color principal"
                      value={primaryColor}
                      pickerValue={previewPrimary}
                      onChange={setPrimaryColor}
                    />
                    <ColorField
                      label="Color secundario"
                      value={secondaryColor}
                      pickerValue={previewSecondary}
                      onChange={setSecondaryColor}
                    />
                  </div>

                  <div className="mt-5">
                    <p className="text-sm font-semibold text-foreground" id="owner-logo-label">
                      Logotipo <span className="font-normal text-muted-foreground">(opcional)</span>
                    </p>
                    <div
                      role="group"
                      aria-labelledby="owner-logo-label"
                      aria-describedby="owner-logo-formats"
                      onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                      }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={onDrop}
                      className={`mt-2 rounded-2xl border-2 border-dashed p-4 ${colorTransition} ${
                        dragging
                          ? 'border-[var(--tenant-primary)] bg-[var(--tenant-primary)]/5'
                          : 'border-border bg-background hover:border-foreground/25'
                      }`}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept={LOGO_ACCEPT}
                        aria-label="Archivo de logotipo"
                        className="sr-only"
                        onChange={(event) => handleLogoFile(event.target.files?.[0])}
                      />
                      {displayedLogo ? (
                        <div className="flex flex-wrap items-center gap-4">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={displayedLogo}
                            alt=""
                            className="max-h-14 w-auto max-w-40 rounded-lg bg-white object-contain p-1 ring-1 ring-border"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-foreground">
                              {logo ? logo.name : 'Logo actual'}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {logo
                                ? `${formatFileSize(logo.size)} · listo para guardar`
                                : 'Se muestra en tu espacio tal como se verá arriba.'}
                            </p>
                            {saving && logo && (
                              <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                                Subiendo el logo y guardando la marca…
                              </p>
                            )}
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              className={`${pressFeedback} rounded-full border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:border-foreground/30`}
                            >
                              Reemplazar
                            </button>
                            <button
                              type="button"
                              onClick={clearLogo}
                              aria-label={logo ? 'Quitar archivo elegido' : 'Quitar logo guardado'}
                              className={`${pressFeedback} inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-bold text-destructive hover:border-destructive/40`}
                            >
                              <X className="size-3.5" aria-hidden />
                              Quitar
                            </button>
                          </div>
                        </div>
                      ) : removeLogo ? (
                        <div className="flex flex-wrap items-center gap-4">
                          <span
                            className={`flex size-14 items-center justify-center rounded-xl text-xl font-black ${colorTransition}`}
                            style={{
                              backgroundColor: previewPrimary,
                              color: foregroundFor(previewPrimary),
                            }}
                            aria-hidden
                          >
                            {initial}
                          </span>
                          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                            El logo se quitará cuando guardes la marca.
                          </p>
                          <button
                            type="button"
                            onClick={() => setRemoveLogo(false)}
                            className={`${pressFeedback} rounded-full border border-border bg-card px-3 py-1.5 text-xs font-bold text-foreground hover:border-foreground/30`}
                          >
                            Deshacer
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="flex w-full flex-col items-center gap-1.5 rounded-xl px-4 py-3 text-center"
                          aria-describedby="owner-logo-formats"
                        >
                          <Upload className="size-6 text-muted-foreground" aria-hidden />
                          <span className="text-sm font-semibold text-foreground">
                            {dragging
                              ? 'Soltá el logo acá'
                              : 'Arrastrá tu logo o hacé clic para elegirlo'}
                          </span>
                        </button>
                      )}
                    </div>
                    <span
                      id="owner-logo-formats"
                      className="mt-1.5 block text-xs text-muted-foreground"
                    >
                      PNG, JPEG, SVG o WebP, hasta 2 MB.
                    </span>
                  </div>
                </fieldset>

                <div className="min-w-0 self-start lg:sticky lg:top-6">
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Vista previa de tu plataforma
                  </p>
                  <LivePreview
                    tenantName={data.tenant.name}
                    slug={data.tenant.slug}
                    initial={initial}
                    logoUrl={displayedLogo}
                    primaryColor={previewPrimary}
                    secondaryColor={previewSecondary}
                  />
                  <ContrastNote
                    label="el color principal"
                    color={previewPrimary}
                    foreground={foregroundFor(previewPrimary)}
                  />
                  <ContrastNote
                    label="el color secundario"
                    color={previewSecondary}
                    foreground={foregroundFor(previewSecondary)}
                  />
                </div>
              </div>

              {error && (
                <p role="alert" className="mt-4 text-sm font-medium text-destructive">
                  {error}
                </p>
              )}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={saving}
                  className={`${pressFeedback} inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground disabled:opacity-60 ${colorTransition}`}
                >
                  {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  {saving ? 'Guardando…' : 'Guardar marca'}
                </button>
                {brandingComplete && !error && (
                  <p role="status" className="text-sm font-semibold text-emerald-700">
                    Marca guardada
                  </p>
                )}
              </div>
            </form>

            <div className="px-6 pb-8 sm:px-10">
              <div className={`rounded-2xl border p-5 ${toneClass[tenant.tone]}`}>
                <p className="flex items-center gap-2 text-sm font-bold">
                  {tenant.tone === 'active' ? (
                    <CheckCircle2 className="size-4" aria-hidden />
                  ) : (
                    <Clock className="size-4" aria-hidden />
                  )}
                  {tenant.label}
                </p>
                <p className="mt-1 text-sm leading-relaxed opacity-90">{tenant.detail}</p>
              </div>

              <div className="mt-6 rounded-2xl border border-border bg-muted/40 p-5">
                <p className="text-sm font-bold text-foreground">Qué sigue</p>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  {brandingComplete
                    ? 'Tu marca está configurada y tu rol de Super Admin quedó asignado. Ya podés entrar a la plataforma.'
                    : 'Guarda la marca de tu espacio para completar este paso y habilitar tu acceso.'}
                </p>
                {brandingComplete && data.accountStatus === 'active' && (
                  <button
                    type="button"
                    onClick={() => {
                      void refreshSessionRoles().then(() => router.push('/admin'));
                    }}
                    className={`${pressFeedback} mt-3 inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground`}
                  >
                    Entrar a la plataforma
                    <ArrowRight className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>
      </main>
    </TenantBrandingProvider>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ColorFieldProps {
  label: string;
  value: string;
  pickerValue: string;
  onChange: (value: string) => void;
}

function ColorField({ label, value, pickerValue, onChange }: ColorFieldProps) {
  const slug = label.toLowerCase().replace(/[^a-z]+/g, '-');
  const inputId = `owner-${slug}-hex`;
  const errorId = `owner-${slug}-hex-error`;
  const invalid = value.trim() !== '' && normalizeHexColor(value) === undefined;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={inputId} className="text-sm font-semibold text-foreground">
        {label}
      </label>
      <div className="flex items-center gap-2.5">
        <span className="relative shrink-0 rounded-full focus-within:ring-2 focus-within:ring-foreground/40 focus-within:ring-offset-2 focus-within:ring-offset-card">
          <span
            aria-hidden
            className={`block size-11 rounded-full shadow-inner ring-1 ring-black/10 ${colorTransition}`}
            style={{ backgroundColor: pickerValue }}
          />
          <input
            type="color"
            aria-label={`Elegir ${label.toLowerCase()} con el selector`}
            value={pickerValue}
            onChange={(event) => onChange(event.target.value.toUpperCase())}
            className="absolute inset-0 size-11 cursor-pointer opacity-0"
          />
        </span>
        <input
          id={inputId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => {
            const normalized = normalizeHexColor(event.target.value);
            if (normalized) onChange(normalized);
          }}
          placeholder="#2563EB"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          className={`min-w-0 flex-1 rounded-lg border bg-background px-3 py-2.5 font-mono text-sm uppercase text-foreground outline-none focus:border-foreground/40 ${
            invalid ? 'border-destructive/60' : 'border-border'
          }`}
        />
      </div>
      {invalid && (
        <p id={errorId} className="text-xs font-medium text-destructive">
          Escribe un HEX válido, por ejemplo #2563EB.
        </p>
      )}
    </div>
  );
}

function ContrastNote({
  label,
  color,
  foreground,
}: {
  label: string;
  color: string;
  foreground: string;
}) {
  const ratio = contrastRatio(color, foreground);
  const passesAA = ratio >= 4.5;
  return (
    <p
      className={`mt-2 flex items-start gap-1.5 text-xs leading-relaxed ${
        passesAA ? 'text-muted-foreground' : 'font-medium text-amber-700'
      }`}
    >
      {passesAA ? (
        <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
      ) : (
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      )}
      <span>
        Contraste de {label}: {ratio.toFixed(1)}:1.{' '}
        {passesAA
          ? 'Cumple WCAG AA para texto.'
          : 'No alcanza WCAG AA (4.5:1): el texto puede perder legibilidad.'}
      </span>
    </p>
  );
}

interface LivePreviewProps {
  tenantName: string;
  slug: string;
  initial: string;
  logoUrl?: string;
  primaryColor: string;
  secondaryColor: string;
}

const PREVIEW_NAV = [
  { label: 'Panel', Icon: LayoutGrid },
  { label: 'Ventas', Icon: ShoppingBag },
  { label: 'Clientes', Icon: Users },
  { label: 'Productos', Icon: Package },
] as const;

/** Faithful miniature of the real shell: secondary rail, primary active item and CTA. */
function LivePreview({
  tenantName,
  slug,
  initial,
  logoUrl,
  primaryColor,
  secondaryColor,
}: LivePreviewProps) {
  const primaryForeground = foregroundFor(primaryColor);
  const secondaryForeground = foregroundFor(secondaryColor);
  return (
    <div aria-hidden className="mt-2 overflow-hidden rounded-2xl border border-border shadow-sm">
      <div className="flex">
        <div
          className={`flex w-36 shrink-0 flex-col gap-4 p-3 sm:w-40 ${colorTransition}`}
          style={{ backgroundColor: secondaryColor, color: secondaryForeground }}
        >
          <div className="flex items-center gap-2">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={logoUrl}
                alt=""
                className="size-8 shrink-0 rounded-lg bg-white object-contain p-0.5"
              />
            ) : (
              <span
                className={`flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-black ${colorTransition}`}
                style={{ backgroundColor: primaryColor, color: primaryForeground }}
              >
                {initial}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-xs font-black tracking-tight">{tenantName}</span>
              <span className="block truncate text-[9px] font-semibold uppercase tracking-widest opacity-60">
                {slug}
              </span>
            </span>
          </div>
          <nav className="space-y-1">
            {PREVIEW_NAV.map(({ label, Icon }, index) =>
              index === 0 ? (
                <span
                  key={label}
                  className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold shadow-sm ${colorTransition}`}
                  style={{ backgroundColor: primaryColor, color: primaryForeground }}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </span>
              ) : (
                <span
                  key={label}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium opacity-70"
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </span>
              ),
            )}
          </nav>
        </div>

        <div className="min-w-0 flex-1 bg-background p-4">
          <p className="truncate text-sm font-black tracking-tight text-foreground">
            Hola, {tenantName}
          </p>
          <p className="text-xs text-muted-foreground">Esto es lo que verán al entrar.</p>
          <span
            className={`mt-3 inline-flex rounded-full px-4 py-2 text-xs font-bold shadow-sm ${colorTransition}`}
            style={{ backgroundColor: primaryColor, color: primaryForeground }}
          >
            Nueva venta
          </span>

          <div className="mt-4 rounded-xl border border-border bg-card p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-foreground">Ventas de hoy</p>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${colorTransition}`}
                style={{
                  backgroundColor: `color-mix(in srgb, ${primaryColor} 16%, white)`,
                  color: primaryColor,
                }}
              >
                En vivo
              </span>
            </div>
            <p className="mt-1 text-lg font-black tracking-tight text-foreground">$ 12.450</p>
            <div className="mt-2 flex items-center gap-2 border-t border-border pt-2">
              <span
                className={`flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-black ${colorTransition}`}
                style={{ backgroundColor: primaryColor, color: primaryForeground }}
              >
                {initial}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-foreground">
                  Pedido #1042
                </span>
                <span className="block text-[11px] text-muted-foreground">
                  Mostrador · hace 5 min
                </span>
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${colorTransition}`}
                style={{
                  backgroundColor: secondaryColor,
                  color: secondaryForeground,
                }}
              >
                Pagado
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
