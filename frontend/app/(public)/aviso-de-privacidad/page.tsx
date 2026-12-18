import {
  AvisoPrivacidadContent,
  avisoPrivacidadToc,
} from '@/components/politica-y-privacidad/aviso-privacidad-content';
import { LegalDocument } from '@/components/shared/legal/legal-document';
import { legalConfig, legalRoutes } from '@/lib/shared/legal-config';
import { createPageMetadata } from '@/lib/shared/seo';

const title = 'Aviso de privacidad';
const description =
  'Conoce qué datos se tratan al abrir una cuenta de Nexo Comercial o conversar con una empresa que utiliza la plataforma, y cómo ejercer tus derechos.';
export const metadata = createPageMetadata({
  title,
  description,
  path: legalRoutes.notice,
  openGraphTitle: `${title} | Nexo Comercial`,
});
export default function AvisoPage() {
  return (
    <LegalDocument
      title={title}
      intro={description}
      updatedAt={legalConfig.lastUpdated}
      tocItems={avisoPrivacidadToc}
    >
      <AvisoPrivacidadContent />
    </LegalDocument>
  );
}
