import type { Metadata } from 'next';
import Link from 'next/link';
import { RegisterForm } from '@/components/register/RegisterForm';
import { AuthPageShell } from '@/components/shared/auth-page-shell';

export const metadata: Metadata = {
  title: 'Crear espacio de trabajo | Nexo Comercial',
  description: 'Crea el espacio de trabajo de tu empresa en Nexo Comercial.',
};

export default function RegisterPage() {
  return (
    <AuthPageShell
      eyebrow="Empieza con Nexo"
      title="Crea tu espacio de trabajo"
      description="Reúne tus conversaciones y oportunidades en un solo lugar, con el nombre de tu empresa."
      sideTitle="Cada conversación puede convertirse en una oportunidad."
      sideDescription="Organiza tus contactos, responde a tiempo y da seguimiento a cada venta desde Nexo Comercial."
      sideItems={[
        {
          title: 'WhatsApp y clientes conectados',
          description: 'Mantén conversaciones y datos comerciales en el mismo espacio.',
        },
        {
          title: 'Tu equipo, alineado',
          description: 'Comparte el contexto y los próximos pasos de cada oportunidad.',
        },
        {
          title: 'Un espacio para tu empresa',
          description: 'Empieza con tu propia dirección y configura el equipo a tu ritmo.',
        },
      ]}
      footnote={
        <p>
          ¿Ya tienes un espacio de trabajo?{' '}
          <Link
            href="/login"
            className="font-semibold text-foreground transition-colors hover:text-primary"
          >
            Inicia sesión
          </Link>
        </p>
      }
    >
      <RegisterForm />
    </AuthPageShell>
  );
}
