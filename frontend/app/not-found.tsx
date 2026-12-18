'use client';

import Link from 'next/link';
import { BrandLockup } from '@/components/shared/brand/brand-logo';
import { useAuth } from '@/hooks/shared/useAuth';

export default function NotFound() {
  const { isAuthenticated, status } = useAuth();
  const signedIn = isAuthenticated || status === 'refreshing';
  return (
    <main className="nexo-public flex min-h-svh flex-col bg-sidebar text-sidebar-foreground">
      <header className="border-b border-sidebar-border">
        <div className="mx-auto max-w-7xl px-6 py-5">
          <Link href="/" className="inline-flex rounded focus-visible:outline-2">
            <BrandLockup variant="onDark" />
          </Link>
        </div>
      </header>
      <section className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-16">
        <p className="text-sm font-bold uppercase tracking-widest text-primary-light">Error 404</p>
        <h1 className="mt-4 max-w-3xl text-balance text-4xl font-black tracking-tight sm:text-6xl">
          Página no encontrada
        </h1>
        <p className="mt-5 max-w-lg text-pretty leading-relaxed text-sidebar-foreground/80">
          Este enlace no lleva a una página de Nexo Comercial. Revisa la dirección o vuelve al{' '}
          {signedIn ? 'panel para continuar con tu trabajo' : 'inicio para encontrar lo que buscas'}
          .
        </p>
        <nav
          aria-label="Opciones para continuar"
          className="mt-8 flex flex-wrap items-center gap-6"
        >
          <Link
            href={signedIn ? '/admin' : '/'}
            className="rounded-full bg-primary-light px-6 py-3 text-sm font-bold text-sidebar focus-visible:outline-2"
          >
            {signedIn ? 'Volver al panel principal' : 'Volver al inicio'}
          </Link>
          {signedIn && (
            <Link href="/admin/configuracion" className="underline underline-offset-4">
              Configuración
            </Link>
          )}
        </nav>
      </section>
    </main>
  );
}
