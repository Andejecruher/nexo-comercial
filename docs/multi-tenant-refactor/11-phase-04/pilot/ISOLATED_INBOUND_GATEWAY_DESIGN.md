# Gateway aislado de ingreso · diseño de Fase 04.4-B

**Estado: implementado para validación en seco; receptor externo deshabilitado por defecto.** No autoriza Meta real ni declara un recibo nativo. Los resultados y límites se mantienen en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md), [INBOUND_GATEWAY_SECURITY_REVIEW.md](INBOUND_GATEWAY_SECURITY_REVIEW.md) y [RECEIVE_ONLY_READINESS_REPORT.md](RECEIVE_ONLY_READINESS_REPORT.md).

## 1. Objetivo

Permitir, en una etapa posterior autorizada por separado, la recepción controlada de mensajes reales de WhatsApp **sin** habilitar capacidades de envío, descarga de multimedia, IA ni campañas. El receptor es independiente del webhook legacy y permanece **deshabilitado por defecto**. Esta intervención no conecta con Meta, no registra un callback, no configura secretos reales y no activa el piloto real.

## 2. Causa raíz de la dependencia de send

El inicializador del piloto en seco [`initialize_simulated_whatsapp_pilot`](../../../../backend/prisma/saas/migrations/00000000000019_whatsapp_pilot_concurrency/migration.sql) exige, para designar el ámbito, que la línea esté habilitada **y** que el gate `g.send` esté activo (`AND l.enabled AND g.send`), además de rechazar la designación si existe trabajo saliente pendiente. Por tanto no es posible inicializar una modalidad que reciba sin despachar: el propio inicializador obliga a abrir `send`.

En paralelo, el perfil de simulación [`createSimulatedWhatsAppProfile`](../../../../backend/src/saas/whatsapp-events/simulation.ts) siempre monta cuatro etapas de worker (`batches`, `dispatch`, `receipts`, `media`). No existe una composición que monte únicamente el ingreso y el batching durable sin las etapas de salida.

**Consecuencia de diseño:** la recepción no puede activarse de forma independiente del despacho con los artefactos del checkpoint; se requiere un modo operativo explícito y una composición mínima nueva, sin modificar las migraciones validadas 00–19.

## 3. Diseño efectivo

La intervención es **aditiva**: una nueva migración 20 y una composición nueva, sin tocar migraciones previas ni el webhook legacy.

| Bloque | Mecanismo | Efecto |
| --- | --- | --- |
| Modo operativo explícito | Columna `mode` en `whatsapp_pilot_controls` con `CHECK (mode IN ('controlled_dispatch','receive_only'))`. | Evita estados redundantes; el modo de solo recepción no puede armarse para despachar. |
| Ámbito de ingreso | Columnas `inbound_senders` (0–2, normalizados) y `inbound_suspended_reason` (`disabled`/`manual`/`senders_changed`/`active`). | Política restrictiva de remitentes distinta de la lista de destinatarios salientes. |
| Inicializador cerrado | [`initialize_receive_only_whatsapp_pilot`](../../../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) exige `g.receive AND g.batches AND NOT g.send AND NOT g.media`, de 1 a 2 remitentes y sin trabajo saliente pendiente. | Nunca abre `send`; inicia desarmado y suspendido. |
| Admisión SQL | [`accept_receive_only_whatsapp_delivery`](../../../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) valida modo, suspensión de ingreso, ámbito y remitente y reutiliza `accept_simulated_whatsapp_delivery`. | El Inbox durable sigue siendo el único motor; el alcance se revalida en base. |
| Barrera de despacho SQL | Trigger `whatsapp_receive_only_dispatch_deny` sobre `whatsapp_sends` para estados `queued/retryable/leased/sending/unknown`. | Última capa: rechaza cualquier cola, servicio interno o worker que intente escribir un envío. |
| Directorio de mínimo privilegio | [`read_receive_only_whatsapp_directory`](../../../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) devuelve **una** tupla por `callbackId` con `EXECUTE` solo para el rol dedicado `nexo_receive`. | No lee integraciones, credenciales, conversaciones, contactos ni mensajes por tablas. |
| Apertura de credenciales acotada | [`createWhatsappCredentialOpener`](../../../../backend/src/saas/whatsapp-credentials.ts) se usa únicamente para `app_secret` y `verify_token`. | El `access_token` de mensajería queda fuera del proceso de recepción. |
| Composición mínima | [`createReceiveOnlyWhatsAppProfile`](../../../../backend/src/saas/whatsapp-events/receive-only.ts) monta solo ingreso de texto y worker de `batches`; sin `dispatch`, `receipts` ni `media`. | No hay etapa que pueda generar un trabajo saliente. |
| Transporte compartido | [`mountPreparedWhatsAppIngress`](../../../../backend/src/saas/whatsapp-events/ingress.ts) conserva raw-body, plazo, persistencia antes de ACK y wake opcional post-commit. | No se reintroduce AV-03: ACK solo tras commit durable; el sondeo recupera. |

## 4. Rutas SaaS

El receptor monta un solo par de métodos en [`receive-only-ingress.ts`](../../../../backend/src/saas/whatsapp-events/receive-only-ingress.ts):

- **`GET /api/saas/webhooks/whatsapp/:callbackId`** — verificación del desafío de Meta.
- **`POST /api/saas/webhooks/whatsapp/:callbackId`** — recepción autenticada de eventos.

`callbackId` es el **UUID de la integración** (no un identificador del cuerpo, del tenant o del teléfono). El par comparte ruta SaaS específica pero nunca la ruta legacy (`/webhook`), el controlador legacy ni el endpoint de simulación (`/api/saas/simulation/webhooks/whatsapp/:callbackId`), que permanece restringido a loopback.

## 5. Contrato de proveedor (Meta)

Fuente oficial (solo cita, sin contacto con Meta):

> https://developers.facebook.com/docs/graph-api/webhooks/getting-started/

Hechos de contrato registrados para referencia offline:

- El GET de verificación exige `hub.mode=subscribe`, coincidencia exacta de `hub.verify_token` y devolución de `hub.challenge`.
- `hub.verify_token` viaja en la **query string** del GET.
- El POST firma con `X-Hub-Signature-256: sha256=<HMAC-SHA256(raw payload, app secret)>` sobre los **bytes originales** del cuerpo.
- La entrega de WhatsApp Business se limita a la WABA de prueba y al campo `messages` pertinente (véase también la guía de callbacks de WhatsApp en la misma documentación oficial).
- No se realizó ninguna llamada a Meta, no se registró callback y no se validó ningún activo real.

## 6. Matriz de capacidades y suspensión

En modo `receive_only` el despacho está estructuralmente denegado (no es un toggle): no hay ruta, worker, adaptador ni etapa de salida, y el trigger de base lo refuerza. La suspensión de ingreso es independiente y no afecta al despacho ni a las lecturas.

| Capacidad | Despacho suspendido (siempre en receive_only) | Nuevos ingresos suspendidos (`inbound_suspended_reason <> 'active'`) |
| --- | --- | --- |
| Despacho | Denegado: sin ruta, sin worker, trigger de base. | Denegado igualmente; independiente del ingreso. |
| Nuevos ingresos (mensajes) | Permitidos solo para remitentes autorizados si el ingreso está `active`. | Rechazados en POST con 503, sin ACK. |
| Recepción de recibos anteriores | Fuera del perfil: la línea debe designarse sin historial previo y no existe etapa de recibos. Los `statuses` firmados, solos o mezclados con mensajes, dan 403 sin ACK, sin persistencia y sin señal al worker. El puerto SQL también los rechaza. | 503 por suspensión antes de admitir eventos. El flujo de recibos del despacho controlado no cambia. |
| Procesamiento de eventos ya persistidos | El worker de `batches` sigue drenando el Inbox durable ya confirmado. | Continúa: la suspensión de ingreso no detiene el sondeo de lo ya persistido. |
| Consulta autorizada | Disponible con autorización por tenant/línea (REST + realtime). | Disponible; no se ve afectada por la suspensión de ingreso. |
| Verificación del desafío (GET) | Disponible si el receptor está habilitado y el verify token configurado; nunca habilita despacho. | **Disponible durante la suspensión de ingreso**; no cambia estado ni persiste. |

Reglas transversales:

- Mantener **cero despachos** aunque falle la confirmación del kill-switch; el corte no depende de que el piloto esté armado.
- No alterar cuotas existentes ni reiniciarlas al cambiar de modalidad.
- Preservar la suspensión automática ante `unknown` para la futura etapa de despacho (no aplicable en receive_only, pero no se elimina).
- El GET de desafío no crea tenants, líneas, membresías ni integraciones, y no es autorización para procesar POST.

## 7. Requisitos de egreso de infraestructura (pendientes de despliegue)

No se despliega nada externo. Para un futuro entorno aislado autorizado deben quedar documentados y verificados, antes de cualquier tráfico:

1. **Corte de egreso independiente (plan, no desplegado)**: denegar por defecto el tráfico saliente del receptor, incluidas rutas IPv6 y cualquier proxy genérico; permitir solo PostgreSQL y el broker interno si se usa, en destinos y puertos fijados al entorno. El ingress HTTPS termina en un proxy separado que no reenvía tráfico saliente del proceso. Antes de permitir tráfico, probar denegación desde el namespace con destinos sintéticos y comprobar el contador de intentos del adaptador y del control de red; no contactar Meta para probarlo.
2. **Sin token de mensajería en el proceso de recepción**: solo `app_secret` y `verify_token` están disponibles en el receptor; el `access_token` permanece en cuarentena para una fase de despacho separada.
3. **Sin rutas alternas**: ausencia verificable de rutas operativas de envío, consumidores de Outbox, polling de despacho, workers de envío, reintentos automáticos, respuestas automáticas, agentes IA y campañas en la composición de solo recepción.
4. **Red inicialmente cerrada**: el receptor se expone solo tras autorización y con HTTPS válido; hasta entonces permanece deshabilitado por defecto.

## 8. Requisitos de entorno explícitos

- `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED` (`'true'`/`'false'`, **por defecto `'false'`**): monta la composición de solo recepción únicamente en `'true'`.
- `SAAS_RECEIVE_DATABASE_URL`: **requerido solo cuando** `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED='true'`; identidad `nexo_receive`, mismo host y base que el runtime. El rol solo tiene puertos para directorio, admisión y lotes del piloto; sin designación, el procesamiento queda inactivo.
- `SAAS_WHATSAPP_CREDENTIALS_KEY`: clave base64url canónica de 32 bytes; requerida para abrir `app_secret`/`verify_token`. No es el App Secret, el verify token, el access token ni la clave JWT.
- `SAAS_RUNTIME_DATABASE_URL` (rol `nexo_runtime` restringido) y, para ejercer el ciclo de vida del operador (suspender/reanudar/remitentes), `SAAS_PLATFORM_DATABASE_URL` (rol `nexo_platform`).
- Privilegios por rol: `nexo_receive` solo tiene los puertos de directorio, admisión y claim/process/retry de lotes receive-only. No puede ejecutar `accept_simulated_whatsapp_delivery(jsonb)`, reclamar lotes globales ni ejecutar despacho/recibos/media. No tiene acceso directo a las tablas SaaS.
- El callback real no se registra y el receptor no se publica; todo se prueba con fixtures, servidor local y solicitudes simuladas.

## 9. Riesgos residuales

- Se observaron cero filas de despacho y cero llamadas al `fetch` instrumentado durante el recorrido compuesto en red aislada. La garantía de egreso del futuro host y los casos de configuración de automatizaciones quedan sujetos a [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).
- Un payload firmado que no decodifica eventos persistibles se rechaza sin ACK; verificación focalizada unitario/PostgreSQL.
- El redactado de `hub.verify_token` en logs del proxy inverso/access log es responsabilidad de infraestructura, no del código de aplicación (véase [WEBHOOK_CHALLENGE_VALIDATION.md](WEBHOOK_CHALLENGE_VALIDATION.md)).
- Los 24 casos reales siguen sin ejecutar y no heredan autorización de esta intervención.

## 10. Estado y veredicto

- Pruebas y brechas: [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).
- Revisión adversarial de solo lectura y estado de hallazgos: [INBOUND_GATEWAY_SECURITY_REVIEW.md](INBOUND_GATEWAY_SECURITY_REVIEW.md).
- Recomendación para solicitar autorización de recepción real: **NO-GO** ([RECEIVE_ONLY_READINESS_REPORT.md](RECEIVE_ONLY_READINESS_REPORT.md)).
- Esta documentación no recomienda activar Meta real ni reemplaza la autorización explícita posterior.

## Evidencia de Fase 04.4-B.1

La arquitectura no cambió. El [arnés local](TLS_AND_PROXY_VALIDATION.md) prueba la frontera de ruta, métodos, límites de bytes y firma del cuerpo crudo sin abrir endpoints legacy, de simulación o de control. Usa TLS de prueba y un directorio de fixture, no la composición desplegada. Los [controles de red del entorno definitivo](INBOUND_NETWORK_ISOLATION.md) siguen pendientes.
