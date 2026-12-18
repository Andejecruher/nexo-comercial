export const legalConfig = {
  lastUpdated: '17 de diciembre de 2026',
  responsibleName: process.env.LEGAL_RESPONSIBLE_NAME || 'Nexo Comercial',
  address: process.env.LEGAL_ADDRESS,
  arcoEmail: process.env.LEGAL_PRIVACY_EMAIL,
} as const;

export const legalRoutes = {
  notice: '/aviso-de-privacidad',
  privacy: '/politica-y-privacidad',
  terms: '/terminos-y-condiciones',
} as const;

export type LegalTocItem = { id: string; label: string };
