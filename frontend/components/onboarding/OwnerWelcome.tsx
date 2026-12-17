'use client';

import { BrandLogo } from '@/components/shared/brand/brand-logo';
import { TenantBrandingProvider } from '@/components/shared/tenant-branding-provider';
import { useAuth } from '@/hooks/shared/useAuth';
import { fetchOwnerTenant, type OwnerTenantContext } from '@/lib/onboarding/tenant-api';
import { hasPanelAccess } from '@/lib/shared/panel-access';
import { CheckCircle2, Clock, Loader2, LogOut, Mail, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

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
      'Tu espacio ya existe. El equipo de Nexo lo habilitará para operar; no necesitás hacer nada más.',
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

  const { data } = state;
  const tenant = tenantStatusCopy[data.tenant.status];
  const initial = data.tenant.name.trim().charAt(0).toUpperCase() || 'N';

  return (
    <TenantBrandingProvider
      primaryColor={data.branding.primaryColor}
      secondaryColor={data.branding.secondaryColor}
    >
      <main className="min-h-screen bg-background">
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-4">
            <div className="flex items-center gap-2">
              <BrandLogo size="md" label="" />
              <span className="text-sm font-black tracking-tight text-foreground">
                Nexo Comercial
              </span>
            </div>
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-xs font-bold text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => void logout()}
            >
              <LogOut className="size-3.5" aria-hidden />
              Cerrar sesión
            </button>
          </div>
        </header>

        <div className="mx-auto max-w-4xl px-4 py-10">
          <section className="overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
            <div
              className="px-6 py-8 text-center sm:px-10"
              style={{
                background: 'var(--tenant-secondary)',
                color: 'var(--tenant-secondary-foreground)',
              }}
            >
              {data.branding.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={data.branding.logoUrl}
                  alt={`Logotipo de ${data.tenant.name}`}
                  width={96}
                  height={56}
                  className="mx-auto max-h-16 w-auto rounded-md bg-white/95 object-contain p-1"
                />
              ) : (
                <span
                  className="mx-auto flex size-16 items-center justify-center rounded-2xl text-2xl font-black"
                  style={{
                    background: 'var(--tenant-primary)',
                    color: 'var(--tenant-primary-foreground)',
                  }}
                  aria-hidden
                >
                  {initial}
                </span>
              )}
              <p className="mt-4 text-xs font-bold uppercase tracking-[0.2em] opacity-80">
                Bienvenido a tu espacio
              </p>
              <h1 className="mt-1 text-3xl font-black tracking-tight">{data.tenant.name}</h1>
              <p className="mt-1 text-sm opacity-80">nexo.app/{data.tenant.slug}</p>
            </div>

            <div className="grid gap-6 p-6 sm:grid-cols-2 sm:p-10">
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
                {data.tenant.status === 'active' ? (
                  <>
                    <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                      Tu espacio está habilitado. Ingresá al panel operativo para gestionar tu
                      operación comercial.
                    </p>
                    <Link
                      href="/admin"
                      className="mt-4 inline-flex items-center justify-center rounded-full bg-primary px-5 py-3 text-sm font-bold text-primary-foreground"
                    >
                      Ir a mi espacio de trabajo
                    </Link>
                  </>
                ) : (
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                    Estamos preparando tu espacio de trabajo. Cuando la habilitación esté completa
                    vas a poder ingresar al panel operativo con tu cuenta de propietario. Mientras
                    tanto, podés cerrar sesión y volver cuando quieras: tu cuenta ya está activa.
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>
      </main>
    </TenantBrandingProvider>
  );
}
