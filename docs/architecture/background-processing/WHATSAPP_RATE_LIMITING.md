# Límite de envíos WhatsApp sobre PostgreSQL · W2-A

**Decisión:** el límite actual no es una garantía de proveedor. Hay dos mecanismos desconectados: `WhatsAppProvider` aplica `outbound_phone` 10/s por destinatario solo en métodos tipados, pero `OutboxProcessor` usa `send()` y lo evita; campañas hacen `fetch` directo con `campaign-send` 5/s por `phoneNumberId`. W2-B debe unificar todos los envíos en una compuerta PostgreSQL-durable con reserva atómica por operación, equity entre tenants y sin locks de BD durante llamadas externas. **No se inventan límites oficiales de Meta**; los números actuales son configuración de producto no verificada contra documentación oficial.

## 1. Inventario de rutas de envío y llamadas WhatsApp

| Ruta / método | Quién la invoca | Proceso(s) | Límite actual | ¿Pasa por `checkRateLimit`? | Evidencia |
|---|---|---|---|---|---|
| `OutboxProcessor.sendAndCheckpoint` → `WhatsAppProvider.send()` | Respuestas IA, `sendMessage` tool, dashboard (`MessageService`), bulk `send_message` | Worker poller, worker HTTP Cloud Tasks (varias réplicas), una vez por outbox | Ninguno por destinatario ni por línea | **No** (`send()` llama `post()` directo) | `outbox-processor.service.ts:381`; `whatsapp.provider.ts:76-80` |
| `CampaignWorkerService.send` → `fetch(config.messagesUrl)` | Campañas | Worker poller o tarea HTTP; varias réplicas | `campaign-send` global por `phoneNumberId`, config `CAMPAIGN_MESSAGES_PER_SECOND` default 5 (validado 1–80) | No aplica; limitador propio | `campaign-worker.service.ts:15-20,111-158` |
| `WhatsAppProvider.sendText/sendImage/.../sendTemplate` (métodos tipados, líneas 138–414) | Rutas/servicios que usen métodos tipados; el flujo principal de outbox/campaña no los usa | API/worker según llamador | `outbound_phone` 10/s por teléfono (`OUTBOUND_RATE_PER_SECOND`) ventana fija de 1 s | Sí, antes de `post()` | `whatsapp.provider.ts:63-68,138-414` |
| `markAsRead` | Orquestador inbound al procesar fragmentos | Worker | Ninguno | No (solo `post`) | `whatsapp.provider.ts:449-458`; `message-orchestrator.service.ts:549-561` |
| `sendTypingIndicator` | Orquestador (best-effort) | Worker | Ninguno | No (solo `post`) | `whatsapp.provider.ts:470-485` |
| `uploadMedia` (media saliente) | `MessageService.sendMedia/sendAudio/uploadTemplateMedia` | API | Ninguno | No; timeout 30 s | `whatsapp.provider.ts:499-537`; `message.service.ts` |
| `downloadMedia/downloadMediaStream` | Archivado de media, multimodal | Worker | Ninguno | No; timeout 30 s | `whatsapp.provider.ts:539-584` |
| Gestión/upload de muestras de plantilla | Ruta HTTP de plantillas | API | Ninguno | No; fetch directo a Graph | `template-management.service.ts:103-147,247-330` |
| Envío de campaña detallado: incremento de cuota | `send()` antes de claim | Worker/cualquier réplica | Incrementa `campaign-send` **antes** de reclamar `queued→sending`; si el claim falla o el envío se reprograma por throttle, el incremento ya se consumió | Limitador propio | `campaign-worker.service.ts:111-139` |
| Envío desde outbox con múltiples workers | `claimDbBatch`/`processEventById` con concurrencia de lote 20 | Worker poller y requests Cloud Tasks | Ninguno; dos instancias pueden enviar simultáneamente al mismo destinatario/línea | No | `outbox-processor.service.ts:393-427`; `QUEUE_CONFIG` |

### Hechos sobre el mecanismo actual

- `PostgresRateLimiter.increment(scope,bucketKey,windowSeconds)` hace upsert atómico en `rate_limit_counters(scope,bucketKey,windowStart)` con ventana fija calculada con `Date.now()` del proceso (`postgres-rate-limiter.service.ts:18-28,50-54`).
- La ventana fija por segundo permite ráfagas en el borde de ventana (hasta el doble del cupo alrededor del cambio de segundo), algo que una límite estricto del proveedor podría penalizar. No se asume que el límite oficial de Meta sea idéntico al configurado.
- `checkRateLimit` es por `(scope='outbound_phone', phone)` sin tenant ni línea; dos tenants que escriben al mismo destinatario comparten contador y se afectan entre sí; un tenant no tiene cupo propio.
- El limitador de campaña es por `phoneNumberId` sin tenant ni campaña; un tenant con muchas campañas puede monopolizar la cuota de una línea compartida y dejar sin cupo a otros.
- Incrementar antes del claim y antes del HTTP consume cupo aun si el envío no sale (claim perdido, reprogramación por throttle, fallo antes de enviar, error permanente). En sentido inverso, outbox no consume cupo en el limitador, por lo que el total real hacia Meta puede superar cualquier límite configurado.
- No hay reserva ligada a la operación: un reintento o una segunda ruta puede consumir dos veces, y una caída tras incrementar deja cupo consumido sin envío o envío sin cupo registrado.
- Los contadores sobreviven reinicios (PostgreSQL), pero `prune()` existe sin llamada periódica en código (`postgres-rate-limiter.service.ts:38-48`); los buckets se acumulan.
- `PostgresRateLimiter` usa una transacción implícita de upsert por llamada; no mantiene locks durante el fetch. Eso es correcto y debe preservarse en el rediseño.

## 2. Diseño propuesto: compuerta común con reserva durable

### 2.1 Frontera única

Toda llamada saliente a Meta que consuma cuota de mensajería debe pasar por una **compuerta común** antes de llamar al proveedor:

- `OutboxProcessor` deja de llamar `WhatsAppProvider.send()` evadiendo la compuerta; la compuerta se aplica a `post()` de mensajes o a un método común `sendWithQuota(...)` que usen outbox, métodos tipados y campañas.
- `CampaignWorkerService` deja de hacer `fetch` directo para envíos y construye el mismo payload usando la compuerta; conserva su lógica de reclamo y de `sending/uncertain`.
- `sendMessage` de IA/bulk/dashboard ya converge en `OutboxEvent`; su efecto final pasa por la compuerta, sin un segundo incremento en la capa de servicio.
- Lectura/escritura de recibos (`markAsRead`, `sendTypingIndicator`), `uploadMedia`, `downloadMedia` y gestión de plantillas se clasifican aparte: no consumen automáticamente el mismo cupo de mensajería hasta verificar si Meta las cuenta en la cuota aplicable. Deben tener su propia política/timeout y registrarse como llamadas Graph, pero el diseño no asume que compartan el límite de mensajes.

### 2.2 Presupuesto configurable, sin cifras inventadas

- El valor de tasa por línea/phoneNumberId, por destinatario y cuota/fair-share por tenant debe venir de configuración aprobada (y/o tabla de política), no de constantes mágicas ni de afirmaciones no verificadas sobre Meta.
- Los defaults actuales del repo (`OUTBOUND_RATE_PER_SECOND=10` por destinatario; campaña 5/s por number) se conservan solo como referencia hasta que operación/business apruebe valores. El diseño debe permitir límites distintos por línea (`phoneNumberId`/WABA) y por tipo de mensaje si Meta los diferencia; primero medir y confirmar la regla real.
- La compuerta devuelve `allowed` con `reservationId` o `denied` con `retryAfterMs`/`nextEligibleAt`. Denegación por cuota **no es fallo del mensaje**: no invoca al proveedor, no incrementa intentos de error del proveedor y reprograma `nextAttemptAt` (outbox/campaña) sin marcar incierto.

### 2.3 Algoritmo y estado durable

Se propone un **token bucket/GCRA en PostgreSQL** por clave de cupo, calculado con `clock_timestamp()` de la base y actualizado atómicamente en una transacción corta:

- Tabla de buckets (migración aditiva propuesta): `whatsapp_rate_buckets(scope, bucketKey, tokens, updated_at, PRIMARY KEY(scope,bucketKey))`, o tabla equivalente; no usar solo la ventana fija actual porque permite ráfagas de borde.
- Tabla de reservas (migración aditiva propuesta): `whatsapp_send_reservations(id, tenant_id, line_id/phone_number_id, operation_type, operation_id, attempt_key, bucket_key dest, status, reserved_at, expires_at, UNIQUE(tenant_id, operation_type, operation_id, attempt_key))`. Estado `reserved`, `consumed`, `released_pre_effect`, `uncertain`. La clave única evita que el mismo intento de envío consuma dos presupuestos.
- Transacción de reserva: verificar cupo de **línea** y de **tenant en la línea** (y destinatario si aplica) con un orden determinista para evitar deadlocks; descontar token/actualizar `next_eligible_at`; insertar reserva; commit. La transacción dura micro/milisegundos; **nunca** se mantiene abierta durante el HTTP a Meta.
- Si no hay cupo, no se modifica el estado del mensaje más que `nextAttemptAt`/reprogramación; no se llama al proveedor.
- Tras el commit, el worker llama a Meta. Al confirmar éxito, marca la reserva `consumed` y confirma el mensaje/outbox; si el fallo es previo al efecto (validación/ventana antes de POST), puede marcarse `released_pre_effect` y devolver el token de forma condicional; si el resultado es incierto (timeout/red caída/proceso muerto), la reserva **queda consumida/incierta y no se devuelve**, porque Meta pudo haber contado el intento. La reconciliación decide el estado del mensaje, no devuelve cupo a ciegas.
- Los buckets y reservas sobreviven reinicios; al arrancar, los `reserved` viejos sin confirmación no se devuelven automáticamente (se tratan como consumo conservador/incierto) para no superar el límite. Se puede conciliar si existe evidencia de que no hubo POST; no implementar devolución automática optimista.
- Purga: job periódico propuesto (o worker maintenance en W4) elimina buckets/reservas antiguas según retención aprobada; no borrar reservas inciertas antes de su revisión.

### 2.4 Equidad entre tenants y líneas

- Los límites de proveedor suelen ser por número/WABA (línea), no por tenant. Varios tenants pueden compartir una línea: la compuerta debe aplicar el cupo de línea **y** un fair-share por tenant dentro de esa línea (peso/cuota configurable). Sin esto, un tenant con campaña masiva monopoliza la línea y bloquea respuestas de atención de otro tenant.
- Selección justa sin servicio adicional: al reclamar trabajo, priorizar/alternar tenants elegibles por línea usando un puntero durable (`last_served_at` por tenant+línea o cola de fairness) y no recorrer siempre el mismo orden; en SQL, elegir el siguiente tenant con cupo y trabajo pendiente en round-robin/weighted fair queuing. Las tablas `outbox_events`/`campaign_recipients` ya tienen `tenantId` y timestamps; si se requiere estado de turno, añadir una fila de fairness por tenant+línea (migración aditiva) o derivarlo de forma atómica. No implementar en W2-A.
- Dar prioridad transaccional (respuestas de atención/ventana abierta) frente a campañas/bulk masivos si negocio lo requiere, sin saltarse el límite de línea; registrar la política para auditoría.
- Evitar que un tenant sin cupo haga busy-loop: reprogramar `nextAttemptAt` y devolver control; no bloquear un worker esperando en memoria.

### 2.5 Sin locks de BD durante efectos externos

- La reserva se confirma/actualiza en transacción corta **antes** o **después** del HTTP, nunca con la conexión abierta durante el fetch.
- No usar `pg_advisory_lock` de sesión alrededor del envío; si se usa advisory transaccional para serializar el upsert de un bucket, debe liberarse en el commit previo al HTTP y tener timeout acotado.
- Los crashes entre reserva y envío dejan reserva `reserved`; política conservadora evita sobrepasar cupo. La reserva no impide que el outbox sea reclamable según su lease; la relación operación→reserva evita doble presupuesto.

## 3. Comportamiento por fallo y compatibilidad

| Situación | Acción de cuota | Acción del mensaje |
|---|---|---|
| Sin cupo disponible | No reserva; `nextEligibleAt` | Reprogramar `nextRetryAt`/`nextAttemptAt`; no incrementar intentos de error |
| Fallo pre-efecto confirmado (validación, ventana cerrada antes de POST, error local) | Liberar reserva condicionalmente | `failed`/dead-letter o reintento según error |
| 429 / throttle | La reserva corresponde al intento HTTP real; no devolver a ciegas | Backoff/`retryAfter`, hasta tope; nueva reserva para el siguiente intento |
| Timeout/red tras enviar | Reserva permanece consumida/incierta | Estado incierto según [IDEMPOTENCY_AND_RECOVERY.md](IDEMPOTENCY_AND_RECOVERY.md); no replay ciego |
| Proceso muerto tras reservar | No devolver automáticamente; conservar | Lease expira; worker nuevo reconcilia y decide sin duplicar cuota |
| Reintento del mismo intento | `UNIQUE` de reserva por operación+intento evita doble descuento | Reutiliza la reserva existente o la trata según estado |

**Transición:** mantener el limitador actual detrás de la compuerta durante el rollout para comparar, pero una sola fuente decreta el cupo (evitar que ambos descuenten en paralelo). No añadir Redis, broker ni servicio nuevo.

## 4. Pruebas mínimas (PostgreSQL real)

- Dos workers concurrentes sobre la misma línea y destinatario no superan el cupo configurado; el total de llamadas al proveedor simulado ≤ cupo.
- Reinicio del worker entre reserva y envío: la reserva sobrevive; no se emite envío extra ni se devuelve cupo de forma optimista.
- Claim fallido/reprogramación no consume doble cupo; el mismo `operationId/attemptKey` no crea dos reservas.
- Múltiples tenants en una línea: cada uno progresa según fair-share; un tenant saturado no bloquea a los demás.
- Escritura/lectura cruzada de tenant: un tenant no puede consumir ni liberar reservas de otro.
- Llamada lenta al proveedor simulado mientras se mide `pg_locks`/transacciones abiertas: no hay transacción ni lock de fila mantenido durante el fetch.
- Fallo de PostgreSQL durante reserva: no se llama al proveedor; el trabajo queda reintentable/incierto según estado.

Ver la matriz completa en [TESTING.md](TESTING.md).


## W2-B7

Configuración versionada de cron y autenticación de tareas internas documentada en `W2_B7_SCHEDULED_EXECUTION_VALIDATION.md`. No se modificaron presupuestos de ejecución ni límites de cuota.
