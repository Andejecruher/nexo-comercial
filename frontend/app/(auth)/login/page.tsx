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
  return <div className="h-64 animate-pulse rounded-2xl border border-border bg-muted" />;
}

export default function LoginPage() {
  return (
    <AuthPageShell
      eyebrow="Acceso seguro"
      title="Inicia sesión"
      description="Entra a tu espacio de trabajo para gestionar conversaciones, clientes y operación comercial."
      sideTitle="Tu operación comercial, conectada de principio a fin."
      sideDescription="Vuelve a tus conversaciones, clientes y oportunidades con todo el contexto de tu equipo."
      sideItems={[
        {
          title: 'Conversaciones con contexto',
          description: 'WhatsApp y la información de tus clientes, en el mismo lugar.',
        },
        {
          title: 'Seguimiento sin perder el hilo',
          description: 'Ten claros los responsables y próximos pasos de cada oportunidad.',
        },
        {
          title: 'Un espacio para tu equipo',
          description: 'Accede al entorno de tu empresa de forma segura.',
        },
      ]}
      footnote={
        <p>
          ¿Aún no tienes un espacio?{' '}
          <Link
            href="/register"
            className="font-semibold text-foreground transition-colors hover:text-primary"
          >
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
