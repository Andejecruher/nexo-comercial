# Garantías de cero despachos · modalidad de solo recepción

**Barreras implementadas; la evidencia y sus límites se registran en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).** El entorno real, incluidas sus reglas de egreso, no se ha desplegado.

## 1. Principio

En la modalidad `receive_only` el despacho no es un permiso que se desactiva: es una capacidad **ausente por composición y reforzada por base**. Un mensaje entrante no debe poder desencadenar, ni directa ni indirectamente, un despacho. Las capas son redundantes a propósito; si una falla, las demás conservan la denegación.

## 2. Capas de bloqueo

| Capa | Mecanismo | Qué niega |
| --- | --- | --- |
| Sin ruta operativa de envío | [`createReceiveOnlyWhatsAppProfile`](../../../../backend/src/saas/whatsapp-events/receive-only.ts) no monta rutas de encolado/despacho; el app SaaS solo registra el encolado de simulación bajo `simulatedWhatsAppActions`. | Solicitudes directas de despacho desde la API. |
| Sin worker de envío | La composición monta únicamente el worker de `batches`; no crea `createSimulatedWhatsAppSendRunner`. | Consumidores de Outbox, polling y workers de envío. |
| Sin etapas de salida | No se crean etapas de `receipts` ni `media`, ni agentes IA, ni campañas. | Respuestas automáticas, proyección de recibos y descargas. |
| Sin adaptador de proveedor | No se inyecta ningún proveedor de mensajería ni token de acceso; el `access_token` no se abre en el receptor. | Llamadas externas al proveedor y reintentos automáticos. |
| Barrera SQL de despacho | Trigger `whatsapp_receive_only_dispatch_deny` sobre `saas.whatsapp_sends` (estados `queued/retryable/leased/sending/unknown`) para tenants `receive_only`. | Cualquier cola directa, servicio interno o worker que escriba un envío. |
| Control desarmado persistente | Restricción `whatsapp_pilot_receive_only_never_armed` mantiene `armed_until IS NULL` y `suspended_reason <> 'armed'`. | Armado del piloto para despacho. |
| Sin reintentos externos | No existe lógica de reintento del proveedor; el `unknown` del despacho no se reencola. | Reenvíos automáticos tras resultados ambiguos. |

El trigger de base es la **última barrera**: aunque se invoque una ruta, servicio o worker que intente insertar/actualizar un envío en un estado activo, la fila se rechaza con `insufficient_privilege`. La verificación de que la barrera se mantiene ante arranque, recepción, reinicio y revocación queda pendiente en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).

## 3. Un mensaje entrante no dispara despacho

La cadena de recepción es: firma sobre bytes originales → resolución de una integración/WABA/línea → validación de remitente → persistencia durable vía `accept_receive_only_whatsapp_delivery` → (opcional) wake de `batches`. El worker de `batches` solo forma ventanas, claims y vínculos canónicos (conversaciones, tickets, mensajes, metadatos, no leídos); **no** genera trabajos de `whatsapp_sends`. No hay FSM, handoff, respuesta automática, agente IA ni campaña montados en esta composición; los mecanismos legacy no se eliminan, simplemente no están presentes en el receptor SaaS de solo recepción.

## 4. Tratamiento de remitentes no autorizados

La lista `inbound_senders` (1–2, normalizada) es una **autorización de ingreso**, distinta de la lista de destinatarios salientes. Un mensaje de un contacto no autorizado se rechaza con 403 `sender_not_authorized` **antes de persistir** y sin ACK; no se expone en la bandeja del piloto ni genera respuesta automática. Los `statuses` (recibos) están fuera de este perfil: sin proyector de recibos, no se aceptan ni solos ni mezclados con mensajes.

## 5. Cero eventos persistibles → rechazo sin ACK

**Control implementado:** un payload firmado que autentica y resuelve correctamente pero que **no decodifica a ningún mensaje o recibo persistible** se rechaza **sin ACK** (sin `204` de éxito), porque no hay persistencia que confirmar. La prueba unitaria observó 400, sin persistencia ni wake; la validación PostgreSQL y la revisión independiente se consolidan en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).

## 6. Matriz de suspensión y cero despachos

Véase la matriz completa en [ISOLATED_INBOUND_GATEWAY_DESIGN.md](ISOLATED_INBOUND_GATEWAY_DESIGN.md#6-matriz-de-capacidades-y-suspensión). Resumen para la garantía de despacho:

- **Suspensión del despacho** (estructural en receive_only): no hay ruta, worker ni adaptador; el trigger de base refuerza.
- **Suspensión de nuevos ingresos** (`inbound_suspended_reason <> 'active'`): rechaza POST, no afecta al despacho ni a las lecturas.
- **Recepción de recibos anteriores**: denegada sin ACK ni persistencia; la línea aislada no acepta historial previo ni admite despachos. El flujo de recibos del perfil de despacho controlado queda separado.
- **Procesamiento de eventos ya persistidos**: el worker de `batches` sigue drenando lo ya confirmado aunque el ingreso esté suspendido.
- **Consulta autorizada**: lecturas REST/realtime por tenant/línea, independientes de ambas suspensiones.
- **Verificación del desafío**: disponible durante la suspensión de ingreso; no muta ni habilita despacho.

Mantener **cero despachos** aunque falle la confirmación del kill-switch: la denegación no depende de una orden de suspensión exitosa; es la ausencia de capacidad más la barrera SQL. El corte de egreso de infraestructura se documenta como requisito pendiente en [ISOLATED_INBOUND_GATEWAY_DESIGN.md](ISOLATED_INBOUND_GATEWAY_DESIGN.md#7-requisitos-de-egreso-de-infraestructura-pendientes-de-despliegue).

## 7. Medios y metadatos pendientes

No se descargan medios ni se llama a proveedores de IA. Un adjunto entrante inesperado se representa como **metadatos pendientes** en el mensaje, **sin descarga**; el gate `media` permanece deshabilitado y la composición no monta el worker de `media`. La descarga requiere una autorización independiente posterior.

## 8. Casos de prueba asociados

Los casos 28–39 (intentos de envío directo, despacho interno, worker de envío, respuesta automática, IA, campañas, llamada externa) y 45–50 (preservación de H1–H4, JD-01, AV-01–AV-03, P43-R01–P43-R03, regresiones de webhook legacy y simulación) del [documento de tarea](../../../../odd/tasks/nexo-whatsapp-phase-04-4-b.md) deben instrumentar **cero llamadas externas y cero despachos efectivos** durante la recepción, no solo comprobar que `send` aparece deshabilitado. Los resultados y límites, incluyendo el recorrido que observó cero filas y cero usos de `fetch`, están en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).

## 9. Riesgos residuales

- La barrera SQL depende de desplegar la migración y mantener la identidad específica `nexo_receive`, sin permisos de los roles de despacho. La revisión confirmó la separación en código.
- La instrumentación local y el namespace aislado no certifican el egreso del futuro despliegue. Verificar el control de red de forma independiente antes de autorizar tráfico.
- Los escenarios con FSM/IA/campañas configurados no se ejecutaron de punta a punta; no se equipara la ausencia de etapas con esa evidencia.

## Evidencia de Fase 04.4-B.1

Los [escenarios configurados](INBOUND_SIDE_EFFECTS_VALIDATION.md) conservan filas de campaña/destinatario y metadatos legacy al reprocesar mediante polling tras recrear el perfil. Cero intentos observados en constructores, `fetch`, SQL/Outbox y jobs; el espía TCP vio únicamente loopback. La [prueba de namespace](INBOUND_NETWORK_ISOLATION.md) acredita un límite distinto y no equivale a inspeccionar todas las vías de I/O en otro host.
