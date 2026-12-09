import { OwnerWelcome } from '@/components/onboarding/OwnerWelcome';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Bienvenido a tu espacio | Nexo Comercial',
  description: 'Estado de tu espacio de trabajo en Nexo Comercial.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function OnboardingWelcomePage() {
  return <OwnerWelcome />;
}
