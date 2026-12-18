import { legalRoutes } from '@/lib/shared/legal-config';
import Link from 'next/link';

export const terminosToc = [
  { id: 'aceptacion', label: 'Alcance del servicio' },
  { id: 'registro', label: 'Cuentas y permisos' },
  { id: 'datos-personales', label: 'Contactos y mensajería' },
  { id: 'propiedad-intelectual', label: 'Titularidad del contenido' },
  { id: 'suspension', label: 'Uso indebido y suspensión' },
  { id: 'legislacion', label: 'Legislación aplicable' },
];
export function TerminosContent() {
  return (
    <>
      <h2 id="aceptacion">Alcance del servicio</h2>
      <p>
        Nexo Comercial reúne conversaciones, contactos y tareas de seguimiento en un espacio de
        trabajo para cada empresa. Al registrar una cuenta o utilizar el servicio, aceptas estas
        condiciones. Si actúas en nombre de una empresa, debes contar con autorización para hacerlo.
      </p>
      <h2 id="registro">Cuentas y permisos</h2>
      <p>
        Para registrar una empresa debes tener al menos 18 años y proporcionar datos de contacto
        correctos. Protege tus credenciales y no las compartas. Si administras un espacio de
        trabajo, revisa quién puede consultar conversaciones, modificar contactos o conectar
        canales.
      </p>
      <h2 id="datos-personales">Contactos y mensajería</h2>
      <p>
        Antes de incorporar contactos o enviar mensajes, comprueba que tienes autorización para ese
        uso. Respeta las solicitudes de baja y las condiciones de los canales que conectes, incluido
        WhatsApp Business. No utilices el servicio para suplantar identidades, enviar mensajes no
        solicitados ni acceder a datos de otra empresa.
      </p>
      <p>
        El <Link href={legalRoutes.notice}>aviso de privacidad</Link> describe el tratamiento de
        datos y la <Link href={legalRoutes.privacy}>política de privacidad</Link> explica su gestión
        dentro del servicio.
      </p>
      <h2 id="propiedad-intelectual">Titularidad del contenido</h2>
      <p>
        El software, la marca y el diseño de Nexo Comercial pertenecen a sus titulares. Incorporar
        un catálogo, una marca o un archivo a la plataforma no transfiere su titularidad. Comparte
        únicamente material que tengas derecho a utilizar.
      </p>
      <h2 id="suspension">Uso indebido y suspensión</h2>
      <p>
        El incumplimiento de estas condiciones puede dar lugar a la restricción del acceso o la
        suspensión de la cuenta. La disponibilidad de los canales externos también depende de sus
        proveedores.
      </p>
      <h2 id="legislacion">Legislación aplicable</h2>
      <p>
        Estas condiciones se rigen por las leyes de los Estados Unidos Mexicanos. Las controversias
        se someterán a los tribunales competentes de la Ciudad de México, sin perjuicio de los
        derechos que la ley reconozca al usuario.
      </p>
    </>
  );
}
