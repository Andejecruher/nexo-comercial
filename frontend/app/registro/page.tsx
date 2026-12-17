import type { Metadata } from 'next';
import RegisterPage from '@/app/(auth)/register/page';

export const metadata: Metadata = {
  title: 'Crear espacio de trabajo | Nexo Comercial',
  description: 'Crea el espacio de trabajo de tu empresa en Nexo Comercial.',
};

export default async function RegistroPage({
  searchParams,
}: {
  searchParams?: Promise<{ planPriceId?: string }>;
}) {
  return <RegisterPage searchParams={searchParams} />;
}
