import { legalConfig, legalRoutes } from '@/lib/shared/legal-config';
import Link from 'next/link';

export const avisoPrivacidadToc = [
  { id: 'responsable', label: 'Quién trata tus datos' },
  { id: 'datos-recabados', label: 'Qué información se registra' },
  { id: 'finalidades', label: 'Para qué se utiliza' },
  { id: 'transferencia', label: 'Con quién se comparte' },
  { id: 'derechos-arco', label: 'Cómo ejercer tus derechos' },
];

export function AvisoPrivacidadContent() {
  return (
    <>
      <h2 id="responsable">Quién trata tus datos</h2>
      <p>
        {legalConfig.responsibleName} gestiona las cuentas y los datos asociados al uso de la
        plataforma.
        {legalConfig.address && ` Su domicilio es ${legalConfig.address}.`} Si conversas con una
        empresa que utiliza la plataforma, esa empresa decide qué información solicita y para qué la
        usa. Consulta también su propio aviso.
      </p>
      <h2 id="datos-recabados">Qué información se registra</h2>
      <ul>
        <li>
          <strong>Cuenta de empresa:</strong> nombre de quien la registra, correo de contacto,
          nombre de la empresa e identificador de su espacio de trabajo.
        </li>
        <li>
          <strong>Atención a clientes:</strong> teléfono o identificador del canal, mensajes,
          archivos compartidos y notas de seguimiento que incorpora el equipo.
        </li>
        <li>
          <strong>Operación:</strong> información de sesión, permisos y registros de actividad
          necesarios para administrar el servicio.
        </li>
      </ul>
      <h2 id="finalidades">Para qué se utiliza</h2>
      <p>
        Usamos los datos de cuenta para habilitar el acceso, gestionar permisos y atender
        incidencias. El equipo que te atiende utiliza el historial de conversación para responder a
        tu solicitud y dar seguimiento a su relación comercial contigo.
      </p>
      <p>
        La suscripción a novedades por correo es opcional y no es necesaria para usar tu cuenta.
      </p>
      <h2 id="transferencia">Con quién se comparte</h2>
      <p>
        Según el canal y las funciones que se utilicen, intervienen proveedores de alojamiento,
        correo y mensajería, como WhatsApp. También puede ser necesario comunicar información a una
        autoridad cuando exista una obligación legal.
      </p>
      <h2 id="derechos-arco">Cómo ejercer tus derechos</h2>
      <p>
        Puedes solicitar el acceso, la rectificación, la cancelación o la oposición al tratamiento
        de tus datos. Si tu solicitud se refiere a una conversación, contacta a la empresa que te
        atendió por el mismo canal e indica qué dato o conversación quieres revisar.
      </p>
      {legalConfig.arcoEmail && (
        <p>
          Para solicitudes sobre tu cuenta de Nexo Comercial, escribe a{' '}
          <a href={`mailto:${legalConfig.arcoEmail}`}>{legalConfig.arcoEmail}</a>.
        </p>
      )}
      <p>
        Los cambios a este aviso se publican aquí con su fecha de actualización. Consulta la{' '}
        <Link href={legalRoutes.privacy}>política de privacidad</Link> para conocer las prácticas de
        acceso y conservación.
      </p>
    </>
  );
}
