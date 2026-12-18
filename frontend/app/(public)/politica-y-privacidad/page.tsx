import { LegalDocument } from '@/components/shared/legal/legal-document';
import { legalConfig, legalRoutes } from '@/lib/shared/legal-config';
import { createPageMetadata } from '@/lib/shared/seo';
import Link from 'next/link';

const title = 'Política de privacidad';
const description =
  'Así se gestiona la información de cuentas, contactos y conversaciones dentro de los espacios de trabajo de Nexo Comercial.';
export const metadata = createPageMetadata({
  title,
  description,
  path: legalRoutes.privacy,
  openGraphTitle: `${title} | Nexo Comercial`,
});
const sections = [
  { id: 'acceso', label: 'Acceso al espacio de trabajo' },
  { id: 'canales', label: 'Conversaciones y canales conectados' },
  { id: 'conservacion', label: 'Conservación de la información' },
  { id: 'preferencias', label: 'Tus decisiones de privacidad' },
];
export default function PoliticaPrivacidadPage() {
  return (
    <LegalDocument
      title={title}
      intro={description}
      updatedAt={legalConfig.lastUpdated}
      tocItems={sections}
    >
      <h2 id="acceso">Acceso al espacio de trabajo</h2>
      <p>
        Cada empresa administra a las personas que participan en su operación. Si administras un
        equipo, asigna solo los permisos necesarios para atender clientes y retira los accesos que
        ya no correspondan.
      </p>
      <h2 id="canales">Conversaciones y canales conectados</h2>
      <p>
        Cuando escribes al WhatsApp de una empresa, su equipo puede consultar tu mensaje y el
        historial disponible en su bandeja de atención. Los archivos que envíes también pueden
        formar parte de ese historial. Evita compartir contraseñas o documentos de identidad que no
        sean necesarios para tu consulta.
      </p>
      <h2 id="conservacion">Conservación de la información</h2>
      <p>
        El historial permite retomar una conversación y consultar gestiones anteriores. Cerrar
        sesión no elimina tus mensajes ni la ficha del contacto. Si deseas su eliminación, dirígete
        a la empresa que los registró. La respuesta dependerá del motivo del tratamiento y de las
        obligaciones de conservación aplicables.
      </p>
      <h2 id="preferencias">Tus decisiones de privacidad</h2>
      <p>
        Puedes pedir a la empresa que deje de enviarte comunicaciones comerciales. Para conocer los
        datos de cuenta que trata Nexo Comercial y cómo solicitar su acceso o corrección, consulta
        el <Link href={legalRoutes.notice}>aviso de privacidad</Link>.
      </p>
    </LegalDocument>
  );
}
