# Idempotencia, incertidumbre y recuperación · W2-A

**Decisión:** un fallo de transporte no prueba fallo del efecto. Un registro local deduplicado no prueba que el proveedor no haya aceptado la operación. La política común es: **no reintentar a ciegas efectos inciertos; reconciliar antes de repetir; preservar siempre la fila y la traza; no borrar trabajo incierto.**

Esta política es diseño para W2-B. No se modificó el código en W2-A. La matriz de efectos, proveedores y timeouts está en [EXTERNAL_EFFECTS_MATRIX.md](EXTERNAL_EFFECTS_MATRIX.md); el ownership de escrituras está en [FENCING_DESIGN.md](FENCING_DESIGN.md).

## 1. Clasificación de resultados y fallos

| Clase | Definición operativa | ¿Reintentar? | Acción local obligatoria | Ejemplos |
|---|---|---|---|---|
| **Fallo previo al efecto** | Se sabe que el request no salió o el proveedor rechazó antes de procesar (validación, auth, payload inválido, conexión rechazada antes de enviar) | Sí, si es transitorio; no si es permanente | Registrar motivo y estado reintentable/permanente; no marcar éxito | `WHATSAPP_WINDOW_CLOSED` antes de POST; validación Zod; configuración inválida |
| **Fallo recuperable confirmado** | El proveedor respondió error inequívoco y no aceptó la operación (4xx de negocio no reintentable o 5xx antes de aceptar, throttling con `Retry-After`) | Sí con backoff/jitter y tope, cuando el error es transitorio | Mantener estado reintentable con próxima fecha; incrementar intento | 429/códigos throttle de Meta; 5xx de Mailtrap; error de conexión previo a envío |
| **Fallo permanente** | Regla de negocio o dato inválido que nunca tendrá éxito repitiendo | No | Marcar terminal fallido con código observable; no consumir reintentos infinitos | payload inválido, permisos revocados, 401/403 de config, ventana cerrada de forma determinista |
| **Éxito confirmado** | El proveedor devolvió identificador/confirmación verificable y se persistió el vínculo local | No repetir | Persistir identificador, `sentAt`/estado y traza en la misma transacción si es posible | `wamid` de Meta, `message_ids` de Mailtrap, objeto GCS recuperado |
| **Resultado incierto** | El request pudo haber llegado al proveedor y no hay confirmación local (timeout, abort, respuesta perdida, error de red después de enviar, proceso muerto en vuelo) | **No automáticamente.** Solo tras reconciliación que demuestre no-efecto o mediante aprobación/revisión | Persistir estado `uncertain`/`needs_review`, conservar payload/clave/intento y bloquear replay automático; exponer para reconciliación | timeout de `WhatsAppProvider.send`, red caída en campaña, tool externa POST con timeout |
| **Pérdida de lease** | Otro worker puede haber tomado la fila porque el lease venció durante la ejecución | No desde el dueño viejo; el nuevo dueño decide según estado persistido | El dueño viejo no debe escribir ni confirmar; su cierre condicional debe fallar y registrar `lease_lost` | outbox/inbox/campaña/media con lease vencido |
| **Interrupción del proceso** | SIGTERM/SIGKILL/crash/OOM durante trabajo activo | Depende de si el efecto pudo iniciarse: si estaba antes del efecto, reintentable; si pudo iniciarse, incierto | Drenado temprano cuando hay señal; al reiniciar, recuperar por estado durable; nunca asumir “no pasó nada” | muerte entre POST Meta y escritura de `wamid`; upload GCS antes de `markReady` |

## 2. Reglas comunes

1. **Identidad antes del efecto.** La fila durable con identidad de operación (`idempotencyKey`, `eventId`, `Attachment.id`, `recipient.id`, `job.id`) debe existir antes de llamar al proveedor, salvo efectos de solo lectura. Cuando hoy se sube media antes de crear la fila (E5), W2-B debe persistir primero el intento/estado o aceptar explícitamente el riesgo de huérfano.
2. **Clave local no es clave del proveedor.** `OutboxEvent` unique por tenant/clave evita duplicar filas; no evita que dos POST Meta con el mismo mensaje creen dos entregas. Solo usar una clave de idempotencia del proveedor si está documentada y verificada para ese endpoint; hoy el repo no la documenta para ningún proveedor.
3. **Reconciliar antes de repetir.** Antes de reintentar un efecto no idempotente en estado incierto, buscar evidencia verificable: `wamid`/webhook/estado de mensaje, objeto determinista (GCS), `eventId` publicado, respuesta registrada. Si no hay forma de verificar, dejar en revisión; no reenviar automáticamente.
4. **Nunca descartar lo incierto.** No purgar, sobrescribir a `failed` genérico ni borrar payloads de filas inciertas. Deben conservar: tenant, tipo de efecto, clave de idempotencia, intento, timestamp, último error, proveedor/endpoint y contexto de conversación/job. La revisión humana/operativa requiere autorización de negocio para reintentar o cerrar.
5. **Trazabilidad durable.** Toda transición debe quedar en la tabla de dominio y, cuando exista, en `AiRun`/`AiToolCall`, `Message`/`MessageStatus`, `WebhookEventLog` o `OutboxEvent`. El log estructurado ayuda a diagnosticar, pero no sustituye estado durable. Un `noop` o `processed` HTTP no significa “reconciliado”.
6. **Fencing de cierre.** Solo el dueño vigente del claim puede persistir éxito/fallo/incierto; el cierre condicional por token/generación debe verificarse ([FENCING_DESIGN.md](FENCING_DESIGN.md)). Si el cierre falla por token obsoleto, se registra la pérdida y no se reintenta en el mismo turno.
7. **Dos tenants/líneas jamás comparten dedupe.** Las claves se interpretan dentro de `tenantId` y, donde aplique, de línea (`lineId`/`phoneNumberId`). Un mismo texto o `wamid` en otro tenant no debe poder marcar/confirmar efectos ajenos.
8. **No duplicar presupuesto ni reservas.** Un reintento no debe consumir dos veces cuota de un mismo envío ni crear una segunda reserva si la primera sigue vigente; el vínculo envío→reserva pertenece a la operación ([WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md)).

## 3. Políticas por familia

### 3.1 WhatsApp (outbox, campañas, bulk)

- **Outbox (E1):** hoy timeout de red (`AbortError/TimeoutError/TypeError`) termina en `dead_lettered` con `deliveryState='uncertain'`; esto evita replay automático, pero el rechazo por lease vencida puede permitir dos claims simultáneos si el request sigue vivo. W2-B debe: (a) fencing por token; (b) separar `pending`, `sending`, `sent`, `failed` reintentable e `uncertain`/revisión; (c) reconciliar por `wamid`/webhook antes de cualquier reemisión; (d) no borrar el payload incierto.
- **Campañas (E2):** `sending` >120 s pasa a `uncertain`/`needs_review`; timeout de red y 5xx se marcan inciertos. Mantener esa regla, añadir fencing por `attempts` y no reprogramar `uncertain`. Throttle 429 sigue siendo fallo recuperable con backoff hasta 5 intentos.
- **Bulk (E3/E1):** solo `send_message` tiene clave `bulk-<itemId>` y delega en outbox. Las demás acciones no idempotentes de dominio no se reintentan tras `uncertain`; si se reintentan manualmente, debe verificarse primero el estado de tickets/conversaciones. `processed` tras error no equivale a éxito: el ítem queda `failed` o `uncertain` visible.
- **Media entrante (E4):** descarga Meta es lectura; GCS usa path determinista y `recover` antes de descargar. Ante error de upload, recuperar objeto antes de repetir; acotar a 5 intentos y no convertir un fallo transitorio manejado en `noop` silencioso.
- **Media saliente desde dashboard (E5):** separar el upload de Meta de la persistencia; si falla la DB tras upload, conservar rastro (o volver a persistir intento antes). No reintentar con el mismo mensaje creando nueva clave sin comprobar la anterior.
- **Aprobación de negocio pendiente:** definir si un envío `uncertain` puede resolverse automáticamente por webhook/estado Meta, si requiere revisión humana, y cuánto se conservan payloads/estados inciertos.

### 3.2 IA y herramientas

- **Turno LLM (E8):** la respuesta final está deduplicada por `ai:<conversationId>:<messageId>` o `...:batch:<generation>`. Una repetición del turno puede volver a llamar al LLM y a herramientas; el `AiRun`/`AiToolCall` es traza, no idempotencia de efectos. W2-B debe impedir reanudar un turno con lease vencido y registrar el resultado de cada tool.
- **Herramientas internas (E11):** las mutaciones de dominio (`createCitizen`, `closeTicket`, `assignDepartment`, etc.) deben validar estado y ser idempotentes por operación; `sendMessage` ya usa clave/hash pero el hash por contenido puede colisionar con dos envíos intencionales iguales o separar dos textos equivalentes. Propuesta: identidad de turno + operación persistida antes de la tool.
- **Herramientas externas (E10):** `POST` externo puede mutar; timeout del runner no cancela el fetch y no hay clave del proveedor. Tratar todo timeout/error de red tras envío como incierto; no reintentar POST automáticamente; exigir allowlist y política por herramienta. `GET` de lectura puede reintentarse dentro del presupuesto.
- **Multimodal (E9):** es inferencia de lectura; su fallo devuelve fallback y no bloquea. Repetir el turno puede duplicar coste, no efecto de negocio. No asumir idempotencia del proveedor.
- **Aprobación de negocio pendiente:** definir qué tools externas tienen efectos laterales, su contrato de idempotencia si existe, y si un timeout de tool externa bloquea el turno o solo lo marca revisable.

### 3.3 Otros efectos

- **Realtime (E12/E13):** `eventId` + `lockedBy` condicional evitan doble ACK dentro del relay; Pub/Sub puede entregar dos veces y el consumidor solo deduplica 60 s en memoria. Propuesta: consumidor con dedupe durable por `eventId` o tolerancia idempotente por evento; nunca dedupe solo en memoria tras reinicio.
- **Export (E14):** path determinista permite verificar objeto; `markReady`/`markFailed` sin token pueden competir con watchdog. Reconciliar objeto/estado y usar token de claim antes de marcar listo o borrar. Un `failed` por watchdog no debe borrar un objeto que aún se está subiendo sin condicionar por token.
- **Cloud Tasks (E15):** crear tarea no es el trabajo; duplicar tarea es aceptable si los claims de destino absorben. Fallo al crear tarea deja fila origen para reconciliación. No usar el envío de task como confirmación de negocio.
- **Correo (E7/E17):** sin worker de reintentos; el cooldown de invitación reduce pero no evita duplicados si la respuesta de Mailtrap se pierde. Para W2-B: conservar `providerMessageId`/intento y no reintentar automáticamente un envío con timeout; resend manual explícito. Aprobación de negocio: reintento automático de correo o solo manual.
- **Plantillas (E6):** operación de administración HTTP sin estado local; una respuesta perdida puede dejar handle/sesión Meta huérfano. Documentar como efecto no reconciliable y reintentar solo desde la UI con aviso; no entra en workers.

## 4. Decisiones de negocio que requieren aprobación antes de W2-B

| Decisión | Opciones | Recomendación del gate |
|---|---|---|
| Qué hacer con un mensaje WhatsApp `uncertain` | (a) reconciliación automática por webhook/estado; (b) solo revisión humana; (c) reintento automático tras N minutos | (a) si existe evidencia verificable; si no, (b). Nunca (c) sin idempotencia del proveedor. |
| Estados visibles para revisión | Reusar `dead_lettered`/`needs_review` o estados explícitos | Estados explícitos o mapeo documentado que no tape la incertidumbre; aprobar nombres y UI operativa. |
| Retención de filas/payloads inciertos | 7/30/90 días | Conservar hasta revisión explícita; no purga automática antes de aprobar retención y política de datos. |
| Reintento de correo transaccional | Manual vs automático acotado | Manual/cooldown mientras no exista clave de proveedor; medir duplicados. |
| Reintento de herramientas externas POST | Prohibido automático vs allowlist idempotente | Prohibido por defecto; permitir solo por herramienta con contrato verificado. |
| Límites numéricos de WhatsApp | Sin inventar cifras oficiales | Configurables y aprobados por operación; ver [WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md). |

## 5. Compatibilidad con W1 y pendientes

- W1 ya introdujo `AiRuntimeFactory` con reintento transitorio acotado y claves de respuesta por turno; conservar. W1.1 dejó `noop` en media para errores manejados, lock global de bulk y escrituras sin token; todo eso se corrige en W2-B.
- `IDEMPOTENCY_AND_RECOVERY.md` original describía el problema; este documento fija la política que W2-B debe implementar. Cada cambio de estado debe acompañarse de las pruebas PostgreSQL deterministas de [TESTING.md](TESTING.md).
- **B4-R:** se contuvo el camino HTTP 200 para `uncertain` (retiro del literal en `BackgroundTaskResult` y del branch en `worker-app.ts`). La incertidumbre permanece como estado durable interno, no como respuesta HTTP genérica.
- **B4-P:** persistencia durable y gate de migración en `W2_B4_PERSISTENCE_GATE.md` y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md`. Estrategia híbrida recomendada (reutilización + migración aditiva mínima condicional).
- Límite de evidencia W2-A: no se obtuvo documentación oficial de idempotencia de ningún proveedor; cualquier afirmación futura de “reintento seguro” debe citar documentación y prueba, no suposición.

## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

Herramientas IA de escritura con resultado incierto no se reejecutan automáticamente: guardia en `ToolRunner` basada en `AiToolCall` previo con código `UNCERTAIN_EXTERNAL_EFFECT` (tenant + conversación + tool + input). Nueva operación legítima con argumentos iguales se permite (nuevo `runId`/conversación). Ver `W2_B4_R4_AI_EXECUTION_VALIDATION.md`.

## B4-R5

Identidad recuperable de artefactos externos (media/export/GCS/Drive) por tenant + operación + intento, con referencia durable (path/fileId/storageKey). Propietarios obsoletos no sobrescriben el resultado oficial (fencing por claim + precondiciones GCS). Exportaciones inciertas no se reintentan ciegamente. Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md`.

## W5.2

Retención de rate_limit_counters implementada (cutoff 24 h, lotes 1000, reloj de DB). Reservas WhatsApp no purgadas. Idempotencia de cuota preservada. Ver `W5_RETENTION_POLICY.md`, `W5_RATE_LIMIT_MAINTENANCE.md`.
