# Meta Cloud API · entorno de prueba aislado

**Diseño pendiente de aprovisionamiento.** No se crearon recursos ni se habilitaron callbacks. Completar esta hoja fuera del repositorio mediante la consola y el gestor de secretos autorizados, solo cuando se apruebe cada operación.

## Combinar solo activos de prueba

| Componente | Requisito para una sesión |
| --- | --- |
| Meta | Cuenta administrativa autorizada y registro de desarrollador; aplicación con caso de uso WhatsApp en un portafolio separado del productivo, WABA de prueba y número de prueba o línea dedicada no productiva. Registrar App ID, WABA ID y Phone Number ID como configuración restringida. No inferir la línea por el número visible. |
| Contactos | Hasta dos voluntarios identificados fuera del repositorio, con consentimiento y control del dispositivo. Completar el alta de destinatarios que exija el panel de prueba y mantener la lista de Nexo independiente; una lista no sustituye a la otra. |
| Nexo y PostgreSQL | Tenant desechable, sin datos o contactos importados. PostgreSQL dedicado, red privada, RLS forzada, cuentas diferentes para migración, runtime, recepción/worker y operación según su rol mínimo; backups y retención exclusivos del piloto. |
| Pub/Sub y medios | Proyecto/identidad, tópico y suscripción propios; los avisos no contienen cuerpos ni secretos y PostgreSQL es la fuente durable. Bucket privado exclusivo, identidad por tarea, cifrado y expiración de objetos/URLs; sin permisos o escaneo reutilizados del productivo. |
| Borde HTTPS | Host y ruta exclusivos, certificado válido de CA reconocida (no autofirmado), sin callback registrado inicialmente. Solo se admite este tráfico después de autorización; límites de tamaño, tiempo y concurrencia, preservación del cuerpo original y sin registro de parámetros sensibles. |
| Operación | Tablero, alarmas, responsables y kill-switch probados en seco; egress bloqueado por defecto, con salida hacia Graph API solo desde el adaptador del piloto al habilitar una etapa aprobada. |

## Secretos que configurará el responsable

Estos nombres son **conceptuales**, no variables de entorno existentes. Guardar en un gestor de secretos del entorno, con auditoría y acceso por identidad temporal de servicio; no usar chat, documentos, CLI con valores en argumentos, archivos versionados, resultados de depuración ni logs. No copiar credenciales productivas.

| Referencia | Uso y acceso |
| --- | --- |
| `PILOT_META_APP_SECRET` | Autenticación del POST de webhook; disponible solo para recepción. Nunca usarlo como token de desafío o acceso Graph. |
| `PILOT_WEBHOOK_VERIFY_TOKEN` | Secreto independiente de alta entropía, introducido por el custodio en Meta y en el receptor cuando se autorice el registro. |
| `PILOT_META_MESSAGING_TOKEN` | Token de identidad de sistema dedicado a los activos de prueba, con vencimiento y revocación operables; limitar a permisos realmente requeridos para mensajería/medios y aislar sus lectores. Un token temporal del panel no es una credencial operativa duradera. |
| `PILOT_META_SETUP_IDENTITY` | Identidad separada para alta/verificación de activos, no disponible al proceso de envío. La guía de alta de Meta enumera `business_management`, `whatsapp_business_management` y `whatsapp_business_messaging`; confirmar permisos de cada operación y separar gestión de ejecución. No asumir revisión ni acceso concedidos para la app concreta. |
| Referencias de PostgreSQL, Pub/Sub, almacenamiento, cifrado y TLS | Identidades separadas y alcance exclusivo al piloto, sin secretos compartidos con producción. Si el terminador TLS exige clave privada, confinarla a dicho servicio. |

Rotar mediante una nueva versión en el gestor, verificar en el entorno aislado y retirar la anterior conforme al procedimiento. Ante filtración, desarmar, revocar y auditar antes de cualquier reanudación.

## Requisitos Meta comprobados en fuentes oficiales

- El [inicio de Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started) describe la app con el caso de uso WhatsApp, conexión a cuenta de mensajería, selección del número y alta de un destinatario de prueba. No pulsar «Send message» en preparación; el primer envío futuro debe pasar por Nexo. Fijar una versión Graph soportada y revisarla al autorizar; no copiar la versión de un ejemplo.
- La [guía de tokens](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens) distingue token temporal de usuario y token de usuario de sistema; verificar el alcance de activos, vencimiento y permisos de la cuenta efectiva sin imprimir el token.
- [Webhooks de Meta](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/) exige HTTPS con certificado válido y describe el GET con `hub.mode`, `hub.verify_token` y `hub.challenge`. Devolver el desafío únicamente si coinciden modo y token. En POST, la política del piloto exige verificar el HMAC SHA-256 del cuerpo original con App Secret y `X-Hub-Signature-256` antes de persistir. El [callback de WhatsApp Business](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-whatsapp/) debe limitarse a la WABA de prueba y al campo pertinente `messages`.
- Según la [guía de envío y ventana de servicio](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages#customer-service-windows), el texto libre debe ajustarse a la ventana de 24 h abierta por un mensaje entrante del destinatario. El piloto no usa plantillas fuera de ventana y trata cualquier duda como denegación.

## Actualización de Fase 04.3

Fase 04.3 no aprovisionó este entorno ni estableció una conexión con Meta; las pruebas usaron fixtures e identidades locales. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

## Actualización de Fase 04.3.1

04.3.1 no cambió el entorno propuesto ni aprovisionó servicios de Meta. Los permisos probados son roles PostgreSQL locales. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Inventario verificable de Fase 04.4-A

Los recursos de la columna local son evidencias sintéticas, no activos del usuario. **No se inspeccionó el panel de Meta, una cuenta externa ni un almacén de secretos real.** La existencia efectiva de un recurso no inventariado queda pendiente de confirmación por su custodio; esta fase no lo aprovisiona.

| Requisito | Qué existe en el candidato | Qué debe confirmar o aportar el responsable fuera del repositorio |
| --- | --- | --- |
| Aplicación Meta y App ID | Modelo y fixture de aplicación/identificador. | Confirmar app de prueba distinta de producción, caso de uso y App ID exacto. |
| WABA y WABA ID | Cuenta y relación con integración probadas en seco. | Confirmar WABA de prueba, propiedad/asignación al portafolio/app y WABA ID. |
| Número/ línea y Phone Number ID | Línea y vínculos sintéticos; identificación por ID, no por número visible. | Confirmar línea no productiva en esa WABA y su Phone Number ID exacto. |
| Integración y tenant exclusivo | Designación inmutable con un tenant, una WABA y una línea en PostgreSQL de prueba. | Identificar tenant vacío y la integración vinculada únicamente a esos activos. |
| App Secret | Sealer y firma con credenciales de fixture; no se ha configurado el valor real. | Depositar el App Secret de la app de prueba en custodia con acceso del receptor autorizado, cuando se autorice. |
| Verify token | Almacenamiento cifrado previsto y formato del desafío documentado; **no** hay GET de verificación en la composición seca. | Preparar referencia de custodia y valor independiente del App Secret. Cargarlo en ambos lados solo cuando se autorice montar el receptor y registrar su callback. |
| Access token | Campo cifrado y rotación administrativa locales; ninguna conexión a Graph. | Mantener el token de mensajería fuera del receptor de la primera etapa; entregar al custodio de una futura fase de despacho por su canal autorizado. |
| Permisos y vigencia del token | Guías oficiales contrastadas; ningún token real validado. | Confirmar identidad, activos asignados, permisos mínimos por operación y vencimiento/revocación. Registrar evidencia sin valor; no promover una referencia existente a token verificado. |
| Operador y destinatarios | Lectura/suspensión autenticadas y lista de hasta dos probadas con fixtures. | Designar operador y suplente, y confirmar consentimientos e identidades de los contactos en un inventario de acceso restringido. |
| PostgreSQL y Pub/Sub aislados | Base desechable con roles propios y emulador sin red externa; ACK durable y sondeo comprobables. | Acreditar base, roles, backup/retención y proyecto/tópico propios; no reutilizar infraestructura productiva. |
| Almacenamiento aislado | Disponibilidad de medios sintéticos, no de un bucket real. | Confirmar bucket privado separado, concesiones, cifrado y caducidad. No cargar ni descargar archivos en la primera etapa de recepción. |
| Endpoint HTTPS | Ruta de POST de simulación en loopback; no hay callback público de piloto, GET de desafío ni adaptador real montado. | Identificar host, ruta y responsable TLS de prueba. No publicar ni registrar el endpoint antes de resolver el bloqueo de arquitectura y obtener autorización. |
| Observabilidad y kill-switch | Controles durables, lectura mínima y telemetría de simulación; alertas no comprobadas bajo tráfico real. | Identificar monitores/guardia y corte de egreso independiente, y reunir evidencia de alerta y confirmación de suspensión. |

## Custodia y registro cuando exista autorización

1. **Guardar primero en el gestor autorizado.** El custodio crea entradas independientes por entorno e identidad de servicio; usa versiones, acceso mínimo, expiración y auditoría. Comparte solo quién tiene acceso, alias permitidos y estado de la preparación: no valores, terminales con secretos, capturas de red o valores en variables copiadas al chat. No cargar credenciales ahora. Los nombres de referencias de la tabla anterior son conceptuales, salvo la opción del arranque SaaS que se indica a continuación.
2. **Separar la clave de cifrado de las credenciales.** El SaaS habitual lee [`SAAS_WHATSAPP_CREDENTIALS_KEY`](../../../../backend/src/saas/server.ts), que exige una representación base64url canónica de 32 bytes. Inyectarla por el gestor únicamente en el servicio administrativo autorizado y no en archivos versionados, frontend ni procesos legacy. El [sealer de SaaS](../../../../backend/src/saas/whatsapp-credentials.ts) usa AES-256-GCM y vincula el cifrado al tenant, la integración y el tipo de credencial. Mantener la clave aparte del almacenamiento PostgreSQL; no confundirla con el secreto de la aplicación, el token de verificación, el token Graph o la clave JWT. Cambiar la clave de cifrado requiere un plan para el material anterior, no solamente reiniciar con otro valor.
3. **Registrar localmente por el port ya existente, no en SQL manual.** Una vez aprobado, un usuario autorizado del tenant de prueba usa **WhatsApp empresarial → Rotar credenciales** en el SaaS aislado. El [formulario](../../../../frontend/features/saas/whatsapp-admin.tsx) y su [ruta autenticada](../../../../backend/src/saas/app.ts) gestionan `appSecret`, `verifyToken` y `accessToken` mediante `PUT /api/saas/whatsapp/integrations/:id/credentials` con permiso `whatsapp.credentials.rotate`. Usar solo navegador/entorno confiable por HTTPS; confirmar tenant e integración antes de pegar cada valor desde el gestor. Completar solo campos autorizados; omitir los demás mantiene su valor previo. No guardar ni capturar el cuerpo. Mantener el access token fuera del proceso de recepción; el almacén administrativo no autoriza que todos los procesos puedan leerlo.
4. **Comprobar presencia sin conceder operatividad.** `GET /api/saas/whatsapp` requiere `whatsapp.read` y muestra `credentialsConfigured`, `providerValidation: not_verified` y `operational: false`; no devuelve secretos. En una etapa de solo recepción se pueden mantener sin configurar los campos de mensajería y por eso la bandera de los tres campos puede quedar falsa correctamente. El registro cifra y audita: **no** valida vigencia, permisos, asignación Meta ni un receptor real. No añadir un token para lograr que cambie el indicador y no utilizar el admin legacy.
5. **Validación de proveedor posterior y separada.** Para cada activo, el responsable confirma propiedad y permisos de la operación autorizada (ver guías oficiales arriba); pide autorización separada antes de consultar el proveedor o publicar un callback. Mantener el token de Graph en cuarentena hasta que se autorice su uso. Seguir el [preflight local](PILOT_PREFLIGHT_CHECKLIST.md); la presencia de una referencia no cambia el estado inicial suspendido/deshabilitado.

## Actualización de Fase 04.4-B

- Variables del receptor: `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED` (por defecto `'false'`) y `SAAS_RECEIVE_DATABASE_URL` para el rol dedicado `nexo_receive` (solo al habilitar explícitamente). No reutilizar el rol o URL de despacho. El receptor abre únicamente `app_secret` y `verify_token`; el `access_token` sigue fuera del proceso de recepción.
- El GET de desafío exige `hub.mode=subscribe`, verify token exacto y challenge numérico (véase [WEBHOOK_CHALLENGE_VALIDATION.md](WEBHOOK_CHALLENGE_VALIDATION.md)). Como `hub.verify_token` viaja en la query string, el reverse proxy/access log futuro debe **suprimir o redactar la query string** de la ruta del webhook y los logs de aplicación nunca deben registrarla.
- No se aprovisionó ningún recurso, no se registró callback y no se validó ningún activo real. La recepción real sigue **pendiente** de autorización separada.

## Evidencia de Fase 04.4-B.1

No se crearon activos, no se registró un callback y no se configuraron credenciales reales. TLS, red y logs se probaron localmente con [fixtures desechables](TLS_AND_PROXY_VALIDATION.md). La identificación del host, DNS, certificado efectivo, custodio y política de secretos queda pendiente para un entorno concreto.
