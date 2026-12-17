import type { Metadata } from 'next';
import Link from 'next/link';
import { RegisterForm } from '@/components/registro/RegisterForm';
import { AuthPageShell } from '@/components/shared/auth-page-shell';

export const metadata: Metadata = {
  title: 'Crear espacio de trabajo | Nexo Comercial',
  description: 'Crea el espacio de trabajo de tu empresa en Nexo Comercial.',
};

export default async function RegisterPage({
  searchParams,
}: {
  searchParams?: Promise<{ planPriceId?: string }>;
}) {
  const params = (await searchParams) ?? {};
  return (
    <AuthPageShell
      eyebrow="Get started"
      title="Crea tu espacio de trabajo"
      description="Configura el entorno operativo de tu empresa en menos de 3 minutos."
      sideTitle="Todo lo que tu empresa necesita para vender mejor."
      sideDescription="Un espacio aislado, seguro y listo para conectar tu operación comercial desde el primer día."
      sideItems={[
        {
          title: 'Entorno Multi-Tenant 100% aislado',
          description:
            'Los datos de cada empresa quedan separados por diseño, con acceso controlado por equipo.',
        },
        {
          title: 'Conexión directa con WhatsApp Cloud API',
          description:
            'Conecta conversaciones, seguimiento y automatización con IA en un solo flujo.',
        },
        {
          title: 'Personalización de marca y subdominio propio',
          description: 'Tu espacio de trabajo usa tu identidad y una URL propia para tu operación.',
        },
      ]}
      footnote={
        <p>
          ¿Ya tienes un espacio de trabajo?{' '}
          <Link
            href="/login"
            className="font-semibold text-emerald-400 transition-colors hover:text-emerald-300"
          >
            Inicia sesión
          </Link>
        </p>
      }
    >
      <RegisterForm planPriceId={params.planPriceId} />
    </AuthPageShell>
  );
}
