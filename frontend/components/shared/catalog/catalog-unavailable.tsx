import Link from 'next/link';

/**
 * Generic, safe response for an unknown, inactive, suspended or
 * commercially-blocked catalog. It never reveals whether the tenant exists.
 */
export function CatalogUnavailable() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-2xl font-semibold">Catálogo no disponible</h1>
      <p className="text-sm text-muted-foreground">
        Este catálogo no está disponible en este momento. Verificá el enlace o intentá más tarde.
      </p>
      <Link href="/" className="text-sm font-medium underline">
        Volver al inicio
      </Link>
    </main>
  );
}
