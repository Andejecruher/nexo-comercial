import { LandingHeader } from '@/components/shared/landing/navigation';
import { TenantRegistrationWizard } from '@/components/registro/wizard';
import '../nexo-public.css';
export const metadata = {
  title: 'Registro de empresas',
  description: 'Personaliza una vista previa de tu espacio de trabajo en Nexo Comercial.',
  alternates: { canonical: '/registro' },
};
export const viewport = { themeColor: '#0b111a' };
export default function RegistrationPage() {
  return (
    <div className="nexo">
      <LandingHeader />
      <TenantRegistrationWizard />
    </div>
  );
}
