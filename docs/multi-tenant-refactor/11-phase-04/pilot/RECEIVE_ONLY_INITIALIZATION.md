# Inicialización de solo recepción · modalidad independiente de send

**Inicializador implementado y probado en PostgreSQL desechable.** No autoriza recepción real. Véanse [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md) y [RECEIVE_ONLY_READINESS_REPORT.md](RECEIVE_ONLY_READINESS_REPORT.md).

## 1. Causa raíz

El inicializador validado [`initialize_simulated_whatsapp_pilot`](../../../../backend/prisma/saas/migrations/00000000000019_whatsapp_pilot_concurrency/migration.sql) exige `l.enabled AND g.send` para designar el ámbito. Por tanto el piloto en seco no puede inicializarse con `send` deshabilitado, y la composición de simulación siempre crea las etapas `dispatch`, `receipts` y `media`. La recepción real no puede activarse independientemente del despacho con esos artefactos.

## 2. Modos operativos explícitos

La migración aditiva 20 introduce una representación explícita en `saas.whatsapp_pilot_controls`:

| Modo | Significado | Despacho |
| --- | --- | --- |
| `controlled_dispatch` | Comportamiento existente del piloto de Fase 04.3/04.3.1. | Autorizado solo con permiso armado, cuota y destinatarios. |
| `receive_only` | Solo ingreso de texto + batching durable. | Estructuralmente denegado; nunca armable. |

La columna `mode` lleva `CHECK (mode IN ('controlled_dispatch','receive_only'))` y la restricción `whatsapp_pilot_receive_only_never_armed` garantiza `armed_until IS NULL AND suspended_reason <> 'armed'` en modo `receive_only`. No se introducen estados redundantes: la modalidad es una sola columna con una sola transición de designación inmutable.

## 3. Inicializador cerrado

[`initialize_receive_only_whatsapp_pilot`](../../../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) designa el ámbito de solo recepción con estas condiciones **todas** necesarias:

- Aislamiento de transacción `READ COMMITTED` (igual que el inicializador validado).
- Bloqueo consultivo de provisionamiento `saas:wa:pilot:initialize`.
- Sin control previo (`id = 1`).
- Tenant existente (actualización de tupla para invalidar instantáneas obsoletas).
- De 1 a 2 remitentes de ingreso (`inbound_senders`), normalizados, sin duplicados y con formato telefónico válido.
- La línea existe, está habilitada y **la integración está habilitada**.
- Gates: `g.receive AND g.batches AND NOT g.send AND NOT g.media`.
- Sin trabajo saliente pendiente (`whatsapp_sends` en `queued/retryable/leased/sending/unknown`), sin Inbox no resuelto ni historial visible previo en la línea designada. El inicializador rechaza el ámbito en lugar de mostrar historial de origen no verificable; no elimina datos.

El control resultante inicia con `mode='receive_only'`, `inbound_suspended_reason='manual'`, `suspended_reason='manual'` y `armed_until IS NULL` (desarmado). El evento de auditoría es `receive_initialized`.

Garantías:

- **Nunca abre `send` temporalmente.** La designación exige `NOT g.send` en la propia transacción.
- **No inicia workers de despacho como efecto secundario.** La composición de solo recepción monta únicamente el worker de `batches`.
- **No exige credenciales de mensajería saliente.** No se lee `access_token`; solo `app_secret` y `verify_token`.
- **No habilita automáticamente una modalidad real por detectar credenciales.** El montaje depende de `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED='true'` y de la designación explícita.

## 4. Ciclo de vida del ingreso (independiente del despacho)

[`change_receive_only_whatsapp_pilot`](../../../../backend/prisma/saas/migrations/00000000000020_whatsapp_receive_only/migration.sql) administra la suspensión de ingreso sin tocar el despacho:

| Acción | Precondiciones | Efecto |
| --- | --- | --- |
| `suspend` | Operador/sesión vigentes; sin argumentos de remitentes. | `inbound_suspended_reason='manual'`; desarma y mantiene `suspended_reason='manual'`; auditoría `receive_suspended`. Idempotente si ya estaba `manual`. |
| `resume` | Operador/sesión vigentes; hay al menos un remitente. | `inbound_suspended_reason='active'`; sigue desarmado; auditoría `receive_resumed`. |
| `senders` | 1–2 remitentes válidos sin duplicados. | Actualiza `inbound_senders`, `inbound_suspended_reason='senders_changed'`, desarma; auditoría `receive_senders_changed`. |

La suspensión de emergencia no depende de CAS (igual que la corrección P43-R03); las operaciones de cambio sí conservan la verificación de epoch. El despacho permanece desarmado en todas las acciones. No se alteran cuotas existentes ni se reinician contadores al cambiar de modalidad o de estado de ingreso.

## 5. Composición mínima y variables de entorno

[`createReceiveOnlyWhatsAppProfile`](../../../../backend/src/saas/whatsapp-events/receive-only.ts) monta:

- Ingreso `GET`/`POST` de solo recepción.
- Worker de `batches` (drenaje durable del Inbox).
- Realtime autorizado.

No monta etapas de `dispatch`, `receipts` ni `media`, ni rutas de encolado/despacho, ni adaptadores de proveedor.

| Variable | Requisito |
| --- | --- |
| `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED` | `'true'`/`'false'`; **por defecto `'false'`** (receptor deshabilitado). |
| `SAAS_RECEIVE_DATABASE_URL` | Requerido **solo** con `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED='true'`; rol dedicado `nexo_receive`, mismo host/base que runtime. No usar el DSN de `nexo_worker`. |
| `SAAS_WHATSAPP_CREDENTIALS_KEY` | Clave base64url de 32 bytes; requerida para abrir `app_secret`/`verify_token`. |
| `SAAS_RUNTIME_DATABASE_URL` | Rol `nexo_runtime` restringido. |
| `SAAS_PLATFORM_DATABASE_URL` | Rol `nexo_platform`; necesario para ejercer el ciclo de vida del operador. |

En una base ya instalada en el checkpoint, el administrador debe aplicar primero [`prepare-receive-role.sql`](../../../../backend/prisma/saas/prepare-receive-role.sql), que crea el rol dedicado sin credenciales y concede `CONNECT`. No ejecutar `roles.sql` contra una base poblada; sigue limitado a bases nuevas. El paso previo se ejecutó dos veces en el upgrade desechable. La puesta en marcha futura y cualquier secreto real requieren autorización separada.

## 6. Casos de prueba asociados

Los casos 25–39 del [documento de tarea](../../../../odd/tasks/nexo-whatsapp-phase-04-4-b.md) cubren: inicialización con send deshabilitado, recepción con send deshabilitado, consulta de mensajes recibidos, intentos directos de envío, intentos de despacho interno, intentos de worker, trabajo Outbox previo, reinicio, cambio de modalidad concurrente, suspensión manual y no confirmada, respuestas automáticas, IA, campañas y llamadas externas. Su ejecución y resultado se registrarán en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md); **no se declaran aprobados aquí**.

## 7. Riesgos residuales

- La imposibilidad de designar con trabajo saliente pendiente es intencional; un entorno con trabajo previo requiere reconciliación antes de designar recepción.
- La separación entre nuevos ingresos y recibos previos se documenta en [ISOLATED_INBOUND_GATEWAY_DESIGN.md](ISOLATED_INBOUND_GATEWAY_DESIGN.md): receive-only rechaza los `statuses`, aun con el ingreso habilitado. El perfil de despacho controlado no cambia.
- El arranque de procesos locales se verificó sin designación y con la ruta de simulación desmontada. El recorrido de recepción observó cero filas de despacho y no usó destinos `fetch` ajenos al broker emulado. La política de red del entorno futuro no se desplegó.

## Evidencia de Fase 04.4-B.1

Se verificó la [preparación administrativa idempotente de `nexo_receive`](RECEIVE_ONLY_ROLE_SECURITY.md) en instalaciones nuevas y upgrade poblado, incluyendo catálogo efectivo, cinco puertos de aplicación y ausencia de grants directos. Esta comprobación no inicia ni configura un piloto fuera del entorno desechable.
