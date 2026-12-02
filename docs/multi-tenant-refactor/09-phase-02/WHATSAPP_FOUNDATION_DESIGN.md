# Diseño · WhatsApp Foundation

**Separación temporal de datos, sin duplicar el motor de WhatsApp.** El perfil SaaS administra configuración empresarial en el esquema `saas`. No lee tablas legacy, no arranca workers y no procesa conversaciones. El perfil legacy conserva su esquema, rutas, credenciales y comportamiento.

## Decisiones previas a cambiar modelos

| Tema | Decisión |
| --- | --- |
| Propiedad | `tenant → integración Meta → WABA → línea WhatsApp`, con referencias compuestas. Una app y una WABA pueden agrupar varias líneas; una app puede agrupar varias WABA de la misma empresa. Identidad externa inmutable, incluso al desactivar. |
| Asignación | Una preasignación de confianza vincula los IDs de app, WABA y teléfono a una empresa y a su padre verificado. El formulario no permite reclamar IDs arbitrarios por el mero hecho de conocerlos. El ambiente de prueba sólo usa fixtures; no se agrega provisión remota ni validación Meta en vivo. |
| Administración | Permisos de lectura, escritura y rotación diferenciados, bajo un módulo administrativo derivado de WhatsApp contratado. La disponibilidad operativa de `whatsapp` sigue en falso. No hay acceso operativo ni se reutilizan departamentos legacy como permisos SaaS. |
| Capacidad | `whatsapp_lines` limita líneas activas; registrar o reactivar consume una plaza bajo el lock de cuota de Fase 01. Desactivar libera una plaza, nunca el ID externo. La línea predeterminada debe estar activa y es única por empresa y canal. |
| Credenciales | Cifrado autenticado por campo, con identidad del tenant, integración y tipo como datos asociados. Clave SaaS separada del almacenamiento. Ninguna lectura administrativa del secreto; sólo se anuncian configuraciones. No usar fallback legacy a texto claro. |
| Webhooks | Resolver no montado, con directorio por identidad opaca de callback y fixtures. Verifica una firma en los bytes originales y después produce un contexto por cambio. Rechaza mezcla de autoridades, WABA inconsistentes, líneas desconocidas y entidades desactivadas; un evento de plantillas puede tener contexto WABA sin línea. |
| Auditado | Mutaciones administrativas dentro del contexto tenant, sin payloads ni secretos en el registro. |

[Referencia de Meta: varios números por WABA](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/phone_numbers/) y [suscripción de app al WABA](https://www.postman.com/meta/whatsapp-business-platform/request/26gui66/subscribe-to-a-waba).

## Relación con los dos esquemas

Fase 01 ya separó el núcleo SaaS del esquema legacy. La nueva configuración se enlaza con `saas.tenants`, reutiliza identidad/membresía, roles, suscripciones y auditoría de ese núcleo, y no se une a contactos CRM ni branding mediante IDs de Meta. Las tablas legacy de líneas, plantillas, campañas, conversación, metadatos, agentes y sus mecanismos de eventos conservan todas sus relaciones y no son accesibles desde esta configuración. El dato duplicado entre esquemas es el concepto de referencia de línea, no un segundo pipeline ni una sincronización.

## Convergencia, fuera de Fase 02

La reserva única SaaS no implica unicidad entre dos esquemas aislados. El corte operativo requiere conciliar los IDs externos con titularidad verificada, resolver colisiones legacy, preservar referencias mediante un mapeo explícito y transferir una autoridad de callback a la vez. No copiar credenciales ni habilitar enrutamiento dual. Sólo después se adaptarán los contratos legacy de línea, conversaciones y agente; en esta fase no se agrega una segunda mensajería.
