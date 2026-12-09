import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Nexo Comercial | Plataforma Comercial Multi-Empresa',
    short_name: 'Nexo Comercial',
    description:
      'Conecta WhatsApp, CRM, inventario, automatización y campañas en espacios de trabajo independientes.',
    start_url: '/',
    display: 'standalone',
    background_color: '#080C0E',
    theme_color: '#10B981',
    icons: [
      {
        src: '/icon',
        sizes: '32x32',
        type: 'image/png',
      },
      {
        src: '/apple-icon',
        sizes: '180x180',
        type: 'image/png',
      },
    ],
  };
}
