import type { Viewport } from 'next';
import { LandingPage } from '@/components/shared/landing/landing-page';
import './nexo-landing.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#080C0E',
  colorScheme: 'dark',
};

const softwareApplicationJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Nexo Comercial',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description:
    'Plataforma comercial multiempresa para conectar WhatsApp, CRM, inventario, automatización y campañas en espacios de trabajo independientes.',
};

export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareApplicationJsonLd) }}
      />
      <LandingPage />
    </>
  );
}
