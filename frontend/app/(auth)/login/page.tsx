import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { LoginForm } from '@/components/login/LoginForm';
import { AuthPageShell } from '@/components/shared/auth-page-shell';

export const metadata: Metadata = {
  title: 'Iniciar sesión | Nexo Comercial',
  description: 'Accede al espacio de trabajo de tu empresa en Nexo Comercial.',
  robots: { index: false, follow: false },
};

function LoginFallback() {
  return <div className="h-64 animate-pulse rounded-2xl border border-white/10 bg-white/[0.03]" />;
}

export default function LoginPage() {
  return (
    <AuthPageShell
      eyebrow="Acceso seguro"
      title="Inicia sesión"
      description="Entra a tu espacio de trabajo para gestionar conversaciones, clientes y operación comercial."
      sideTitle="Tu operación comercial, en un solo lugar."
      sideDescription="Conecta WhatsApp, CRM y automatización en un entorno aislado por empresa, con visibilidad clara para tu equipo."
      sideItems={[
        {
          title: 'Entorno Multi-Tenant 100% aislado',
          description: 'Los datos, usuarios y operación de cada empresa viven en su propio espacio de trabajo.',
        },
        {
          title: 'Conexión directa con WhatsApp Cloud API',
          description: 'Centraliza conversaciones y da seguimiento comercial sin perder contexto.',
        },
        {
          title: 'Personalización de marca y subdominio propio',
          description: 'Cada empresa opera con su identidad visual y su propia URL de acceso.',
        },
      ]}
      footnote={
        <p>
          ¿Aún no tienes un espacio?{' '}
          <Link href="/register" className="font-semibold text-emerald-400 transition-colors hover:text-emerald-300">
            Crea tu espacio de trabajo
          </Link>
        </p>
      }
    >
      <Suspense fallback={<LoginFallback />}>
        <LoginForm />
      </Suspense>
    </AuthPageShell>
  );
}
