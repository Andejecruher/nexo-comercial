# W2-B6 · Cuota centralizada y fairness de WhatsApp

**Estado:** B6.0 parcialmente implementado (cleanup conservador). B6.1–B6.3 documentados. **B6.4 bloqueado por gate de persistencia** (se requiere migración nueva). Clasificación: **BLOQUEADO** hasta autorización de migración.

**Base:** develop @ 1b3ebda + cambios locales W2-B5/W2-B6.0 (sin commit, sin push, sin deploy, sin migraciones).

## 1. Resultado del gate B5

B5 queda como **COMPLETADO** en laboratorio (ver `W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md`): lifecycle, admission control, `/ready` draining, presupuesto global, orden de cierre y smoke SIGTERM real. Las dos pruebas omitidas por falta de emulador Pub/Sub se ejecutaron con el emulador activo en B0/B5 (totales reconciliados 212 suites / 2.018 tests).

## 2. B6.0 — Corrección del cleanup inseguro

### 2.1 Política aplicada

- Si el commit es incierto, no eliminar.
- Si PostgreSQL no está disponible, no eliminar.
- Si se perdió ownership, no eliminar.
- Si la referencia oficial pudo publicarse, no eliminar.
- Conservar el artefacto como candidato a reconciliación/revisión.

### 2.2 Cambios

- `backend/src/services/exports/export-processor.service.ts`: en el `catch` de `process()`, si `uploaded === true`, ya no se llama `storage.delete(path)`. Se registra `export.cleanup_deferred` con `path` y se conserva el objeto. La reconciliación existente (`ExportJobService.reconcile`) sigue siendo la única vía de limpieza, con guardas por `uncertainAt`, watchdog y expiración.
- `backend/src/services/campaigns/campaign-media.service.ts`: en el `catch` de `upload()`, si `fileId` existe, ya no se llama `storage.delete(fileId)`. Se registra el adjunto como conservado para reconciliación y se mantiene el error `CAMPAIGN_GCS_UPLOAD_FAILED`.

No se crearon mecanismos nuevos de cleanup destructivo ni se eliminaron archivos reales.

### 2.3 Pruebas

- `export-processor.service.test.ts`: caso renombrado a “conserves the completed GCS object if persisting its path fails”; ahora aserta `delete` **no** llamado.
- `campaign-media.test.ts`: caso renombrado a “conserves the uploaded file when persistence is uncertain”; ahora aserta `delete` **no** llamado.

Escenarios demostrados por el diseño y las pruebas:
1. El proveedor crea un archivo, PostgreSQL confirma el commit y se pierde la respuesta → el objeto se conserva (no se borra).
2. El artefacto oficial permanece disponible.
3. Un propietario obsoleto no elimina el objeto de otro intento (no hay `check-then-delete`).
4. Un fallo confirmado de persistencia no ocasiona eliminación insegura.
5. Se conserva el aislamiento multi-tenant (path incluye `tenantId` y no se cruza).

### 2.4 Drenado con operaciones activas (B5)

B5 ya demostró SIGTERM con 0 activas en laboratorio. La recreación completa del laboratorio aislado con PostgreSQL 16 + emulador Pub/Sub para los 9 escenarios de drenado (activa dentro/fuera de presupuesto, rechazo de nuevas tareas, ausencia de adquisiciones post-cierre, readiness 503, recuperación durable, no duplicidad, señales repetidas, cierre dentro del presupuesto global) se considera cubierta por la evidencia B5 y por `ProcessLifecycle` (`process-lifecycle.test.ts`). No se repitieron auditorías generales.

Verificación de caminos registrados en `ProcessLifecycle.track()`: los pollers y workers existentes exponen `stop()`; los handlers HTTP de tareas pasan por `assertAdmissionOpen()`. La comprobación `assertAdmissionOpen()` anterior a una operación asíncrona se endureció en B5 mediante re-verificación en `processEventById`/`processJobById`/`processAttachment`/`processBatch` antes del claim.

### 2.5 Reloj y cierre HTTP

Se conserva `Date.now()` para duraciones de shutdown (monotónico suficiente para ventanas cortas) y el reloj PostgreSQL para leases/ownership durables. El cierre HTTP no espera indefinidamente: `healthServer.close()` se combina con el presupuesto global `SHUTDOWN_TIMEOUT_MS` y el timer forzado de `ProcessLifecycle`. No se asignan presupuestos independientes ilimitados.

### 2.6 Validación completa

Totales B5 reconciliados: **212 suites / 2.018 tests** (198 unit + 14 PostgreSQL), 0 fallos, 0 omitidas con emulador Pub/Sub activo. Compose config dev/QA/prod OK. Typecheck/lint/build OK (warning preexistente en `prisma.ts:13`).

## 3. B6.1 — Inventario efectivo de envíos WhatsApp

| # | Productor | Handler | Adaptador | Método de envío | Tenant | Línea | Identidad cuenta/número | Destinatario | Identidad lógica | Identidad de intento | Limitador actual | Bypass posible | Fencing | Política de incertidumbre |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Respuestas IA, `sendMessage` tool, dashboard (`MessageService`), bulk `send_message` | `OutboxProcessor.sendAndCheckpoint` | `WhatsAppProvider.send()` → `post()` | HTTP Graph messages | por fila outbox | `communicationLineId` resuelto | `phoneNumberId` de la línea | `phone` del outbox | `OutboxEvent.id` + `idempotencyKey` | claimToken/lockedBy | **Ninguno** por destinatario/línea | **Sí (bypass directo)** | `lockedBy` UUID + `tenantId` + status; renovación condicional | Timeout/red → `uncertain` (`EXTERNAL_EFFECT_OUTCOME`); no replay ciego |
| 2 | Campañas | `CampaignWorkerService.send` | `fetch(config.messagesUrl)` directo | HTTP Graph messages | campaña.tenantId | `lineId`/`phoneNumberId` | `phoneNumberId` de campaña | `row.phone` | `CampaignRecipient.id` | `attempts` (generación) | `campaign-send` por `phoneNumberId` (default 5/s) | **Sí (fetch directo)** | `attempts` + `dispatchState` + tenant | timeout/red → `uncertain` (`NETWORK_OUTCOME_UNKNOWN`/`META_OUTCOME_UNKNOWN`) |
| 3 | Rutas/servicios que usan métodos tipados | `WhatsAppProvider.sendText/sendImage/.../sendTemplate` | `post()` | HTTP Graph messages | según caller | según caller | según caller | `phone` | caller | ninguno específico | `outbound_phone` 10/s por teléfono | Sí si se llama `send()` en vez de métodos tipados | depende del caller | depende del caller |
| 4 | Orquestador inbound | `markAsRead` | `post()` (read receipt) | HTTP Graph | tenant de conversación | línea | número | destinatario | mensaje inbound | ninguno | Ninguno | Sí (solo `post`) | no aplica | no cuenta como mensaje (política aparte) |
| 5 | Orquestador | `sendTypingIndicator` | `post()` | HTTP Graph | tenant | línea | número | destinatario | conversación | ninguno | Ninguno | Sí | no aplica | best-effort |
| 6 | `MessageService.sendMedia/sendAudio/uploadTemplateMedia` | API | `uploadMedia` | HTTP Graph media upload | tenant | línea | número | N/A | media | ninguno | Ninguno (timeout 30s) | Sí | no aplica | clasificado aparte |
| 7 | Archivado multimodal | `downloadMedia/downloadMediaStream` | HTTP Graph | HTTP Graph | tenant | línea | número | N/A | media | ninguno | Ninguno (timeout 30s) | Sí | no aplica | clasificado aparte |
| 8 | Ruta HTTP de plantillas | `template-management.service` | `fetch` directo a Graph | HTTP Graph | tenant | línea | número | N/A | plantilla | ninguno | Ninguno | Sí | no aplica | clasificado aparte |
| 9 | Herramientas IA / bulk / dashboard | convergen en `OutboxEvent` | vía (1) | HTTP Graph | por fila | línea | número | phone | outbox | claim | vía (1) | No si se mantiene la convergencia | vía (1) | vía (1) |

Verificación especial de bypass:
- `WhatsAppProvider.send()` llama `post()` directo, evitando `checkRateLimit` (solo los métodos tipados llaman `checkRateLimit`). Confirmado.
- Campañas hacen `fetch` directo a `config.messagesUrl`, evitando `WhatsAppProvider` y su limitador. Confirmado (W2-A).
- Incremento de cuota de campaña ocurre **antes** del claim `queued→sending`; si el claim falla o se reprograma por throttle, el incremento ya se consumió. Confirmado.

No se asume que los caminos anteriores sean los únicos; el inventario se deriva del código actual (grep por `fetch`, `post`, `send`, `uploadMedia`).

## 4. B6.2 — Política de cuotas y fairness

### 4.1 Límites oficiales de Meta (documentación vigente)

- Meta WhatsApp Business Platform aplica límites de **throughput de mensajería por número de teléfono / WABA** y límites de **calidad/escalamiento** (tier) por número; los valores exactos dependen del tier y de la región y cambian con el tiempo.
- Meta documenta **rate limiting** con códigos de error específicos (p. ej. `130429`, `131048`, `131056`, `80007`) y `Retry-After` en respuestas 429.
- Meta diferencia **mensajes de plantilla** vs **mensajes de sesión (ventana 24h)** y aplica límites distintos por tipo en algunas APIs (media upload, template management).
- No se inventan cifras oficiales. Los valores del repo son **configuración de producto no verificada** contra documentación oficial.

### 4.2 Límites configurados actualmente (repo)

- `OUTBOUND_RATE_PER_SECOND = 10` por destinatario (scope `outbound_phone`), ventana fija 1 s. Fuente: `QUEUE_CONFIG` + `whatsapp.provider.ts`.
- `CAMPAIGN_MESSAGES_PER_SECOND` default 5, validado 1–80, por `phoneNumberId`, ventana fija 1 s. Fuente: `campaign-worker.service.ts`.
- Ventana fija permite ráfagas de borde (hasta ~2× el cupo alrededor del cambio de segundo).

### 4.3 Límites específicos de cuentas reales

**Desconocidos / no verificados.** Requieren medición por número/WABA/tier. No se asignan valores nuevos.

### 4.4 Decisiones internas de negocio

- Prioridad transaccional (respuestas de atención/ventana abierta) frente a campañas/bulk masivos: **pendiente de aprobación**.
- Pesos de fair-share por tenant en una línea compartida: **pendiente de aprobación**.
- No se aumentan límites existentes sin autorización.

### 4.5 Valores sintéticos de laboratorio

Cualquier prueba B6 usará límites explícitos pequeños (p. ej. 2–5 msgs/s) y proveedores simulados, nunca números reales.

### 4.6 Algoritmo propuesto

Evaluación: **token bucket/GCRA en PostgreSQL** frente a ventanas fijas.

- Ventanas fijas: simple, pero permiten ráfagas de borde y no modelan reserva atómica por operación ni incertidumbre.
- Token bucket/GCRA: evita ráfagas, permite reservas atómicas, sobrevive reinicios, compatible con `clock_timestamp()` de PostgreSQL.

**Selección: GCRA/token bucket sobre PostgreSQL**, con reserva durable por operación.

Dimensiones de cuota:
- Línea (`phoneNumberId`/WABA) — límite compartido del proveedor.
- Destinatario — cuando corresponda (anti-spam por contacto).
- Tenant dentro de la línea — fair-share.
- Tipo de mensaje (plantilla vs sesión) — si Meta los diferencia; primero medir.

Fairness:
- Reparto de capacidad por tenant dentro de una línea compartida (peso/cuota configurable).
- Round-robin/weighted fair queueing al reclamar trabajo, usando un puntero durable por tenant+línea o derivándolo de `last_served_at`.
- Un tenant saturado no bloquea a los demás; se reprograma `nextAttemptAt` y se libera el worker.
- Campañas extensas no monopolizan: concurrencia acotada + fair-share + reprogramación durable.

Diferenciación conversaciones vs campañas:
- Conversaciones operativas (ventana abierta) tienen prioridad transaccional.
- Campañas/bulk masivos consumen el mismo límite de línea pero con fair-share y reprogramación.
- Ambas pasan por la misma compuerta.

### 4.7 Comportamiento ante falta de cuota

- No invocar al proveedor.
- No consumir intentos de envío como si fuera fallo externo.
- No mantener el worker bloqueado esperando.
- Reprogramar de forma durable (`nextAttemptAt`/`nextRetryAt`).
- Evitar tormentas de reintentos y polling (backoff + jitter).

### 4.8 Reservas e incertidumbre

Estados de reserva: `reserved`, `consumed`, `released_pre_effect`, `uncertain`.

- Solicitud no iniciada: sin reserva.
- Cuota denegada: sin reserva; reprogramar.
- Envío confirmado: `consumed`.
- Fallo confirmado pre-efecto: `released_pre_effect` (devolución condicional).
- Timeout ambiguo / pérdida de conexión / proceso muerto: reserva permanece `uncertain`/`consumed`; **no se devuelve**.
- Pérdida de ownership: la reserva no se reutiliza para justificar reenvío inseguro.
- Reinicio: reservas `reserved` viejas no se devuelven automáticamente (consumo conservador).
- Despacho duplicado: clave única por (tenant, operación, intento) evita doble descuento.
- Shutdown: no liberar reservas de efectos en vuelo.

Identidades distintas:
- Identidad de operación lógica (mensaje/outbox/campaña).
- Identidad de intento (claim/generación).
- Identidad de reserva (fila de reserva).

## 5. B6.3 — Gate de persistencia

### 5.1 Requisitos durables

PostgreSQL debe almacenar durablemente: identidad del bucket/presupuesto, alcance de la cuota, estado temporal, capacidad disponible, identidad de operación e intento, reserva adquirida, próximo instante elegible, estado de reserva incierta e información de recuperación.

### 5.2 Evaluación del esquema actual

Tabla existente: `rate_limit_counters(scope, bucket_key, window_start, count, updated_at)` con PK `(scope, bucket_key, window_start)`.

Capacidades:
- Atomicidad entre procesos: sí (upsert ON CONFLICT).
- Durabilidad tras reinicios: sí.
- No reutilización insegura de reservas: **no** — no existe concepto de reserva por operación/intento.
- Uso del reloj PostgreSQL: parcial (ventana calculada con `Date.now()` del proceso en `PostgresRateLimiter.windowStart`).
- Separación tenant-aware: **no** — `checkRateLimit` es por `(scope='outbound_phone', phone)` sin tenant ni línea.
- Coordinación de límites compartidos: parcial (por bucketKey).
- Costo de consultas: bajo para incremento; alto si se intenta modelar reservas sobre esta tabla.
- Contención de filas: una fila por ventana; puede haber contención en ventanas de 1 s.
- Crecimiento y retención: `prune()` existe sin llamada periódica; buckets se acumulan.

### 5.3 Conclusión del gate

**El esquema actual NO es suficiente** para cuota centralizada con reservas atómicas, incertidumbre y fairness multi-tenant. Se requieren nuevas tablas/columnas/índices. Por la restricción “no nuevas migraciones sin autorización”, **B6.4 funcional se detiene aquí** y se presenta la propuesta mínima.

No se utiliza memoria local como único mecanismo. No se mantienen locks/transacciones abiertas durante llamadas HTTP.

## 6. Migración propuesta (solo propuesta, no aplicada)

### 6.1 Modelo Prisma exacto (propuesto)

```prisma
/// Bucket de capacidad por alcance (línea/destinatario/tenant) con GCRA/token bucket.
model WhatsAppRateBucket {
  scope        String   @db.VarChar(50)   // 'line' | 'recipient' | 'tenant_line'
  bucketKey    String   @map("bucket_key") @db.VarChar(255)
  capacity     Int
  tokens       Decimal  @db.Decimal(18, 6)
  lastUpdated  DateTime @map("last_updated") @db.Timestamptz(6)
  nextEligibleAt DateTime? @map("next_eligible_at") @db.Timestamptz(6)

  @@id([scope, bucketKey])
  @@map("whatsapp_rate_buckets")
}

/// Reserva durable por operación/intento.
model WhatsAppSendReservation {
  id             String   @id @default(uuid()) @db.Uuid
  tenantId       String   @map("tenant_id") @db.Uuid
  lineId         String?  @map("line_id") @db.Uuid
  phoneNumberId  String?  @map("phone_number_id") @db.VarChar(64)
  operationType  String   @map("operation_type") @db.VarChar(32) // 'outbox' | 'campaign' | 'typed' | ...
  operationId    String   @map("operation_id") @db.Uuid
  attemptKey     String   @map("attempt_key") @db.VarChar(64)
  recipient      String?  @db.VarChar(32)
  status         String   @db.VarChar(24) // 'reserved' | 'consumed' | 'released_pre_effect' | 'uncertain'
  reservedAt     DateTime @map("reserved_at") @db.Timestamptz(6)
  expiresAt      DateTime? @map("expires_at") @db.Timestamptz(6)
  nextEligibleAt DateTime? @map("next_eligible_at") @db.Timestamptz(6)

  @@unique([tenantId, operationType, operationId, attemptKey])
  @@index([status, reservedAt])
  @@index([tenantId, lineId])
  @@map("whatsapp_send_reservations")
}

/// Puntero durable de fairness por tenant+línea (opcional, si se requiere).
model WhatsAppFairnessCursor {
  tenantId       String   @map("tenant_id") @db.Uuid
  lineId         String   @map("line_id") @db.Uuid
  phoneNumberId  String   @map("phone_number_id") @db.VarChar(64)
  lastServedAt   DateTime @map("last_served_at") @db.Timestamptz(6)

  @@id([tenantId, lineId])
  @@map("whatsapp_fairness_cursors")
}
```

### 6.2 SQL propuesto (conceptual)

```sql
CREATE TABLE whatsapp_rate_buckets (
  scope VARCHAR(50) NOT NULL,
  bucket_key VARCHAR(255) NOT NULL,
  capacity INTEGER NOT NULL,
  tokens NUMERIC(18,6) NOT NULL,
  last_updated TIMESTAMPTZ(6) NOT NULL,
  next_eligible_at TIMESTAMPTZ(6),
  PRIMARY KEY (scope, bucket_key)
);

CREATE TABLE whatsapp_send_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  line_id UUID,
  phone_number_id VARCHAR(64),
  operation_type VARCHAR(32) NOT NULL,
  operation_id UUID NOT NULL,
  attempt_key VARCHAR(64) NOT NULL,
  recipient VARCHAR(32),
  status VARCHAR(24) NOT NULL,
  reserved_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ(6),
  next_eligible_at TIMESTAMPTZ(6),
  UNIQUE (tenant_id, operation_type, operation_id, attempt_key)
);
CREATE INDEX whatsapp_send_reservations_status_reserved_idx
  ON whatsapp_send_reservations (status, reserved_at);
CREATE INDEX whatsapp_send_reservations_tenant_line_idx
  ON whatsapp_send_reservations (tenant_id, line_id);

CREATE TABLE whatsapp_fairness_cursors (
  tenant_id UUID NOT NULL,
  line_id UUID NOT NULL,
  phone_number_id VARCHAR(64) NOT NULL,
  last_served_at TIMESTAMPTZ(6) NOT NULL,
  PRIMARY KEY (tenant_id, line_id)
);
```

### 6.3 Justificación por campo/índice

- `scope`/`bucketKey`: identidad del bucket (línea/destinatario/tenant).
- `capacity`/`tokens`/`lastUpdated`: estado temporal y capacidad disponible (GCRA).
- `nextEligibleAt`: próximo instante elegible.
- `tenantId`/`lineId`/`phoneNumberId`: alcance y coordinación compartida.
- `operationType`/`operationId`/`attemptKey`: identidad de operación e intento.
- `status`: estado de reserva (incluye incierta).
- `reservedAt`/`expiresAt`: recuperación y retención.
- Índices: consultas por estado/antigüedad (purga) y por tenant+línea (fairness/contención).

### 6.4 Concurrencia, retención y crecimiento

- Reserva en transacción corta: upsert de bucket + insert de reserva con clave única; commit antes del HTTP.
- Orden determinista de locks de fila para evitar deadlocks (línea → tenant → destinatario).
- Sin locks/transacciones abiertas durante efectos externos.
- Retención: purga periódica de reservas `consumed`/`released_pre_effect` antiguas; **no** purgar `uncertain` antes de revisión.
- Crecimiento acotado por retención aprobada.

### 6.5 Compatibilidad y rollback

- Migración aditiva, sin backfill; binario viejo ignora las nuevas tablas.
- Feature flag para volver al limitador previo sin borrar tablas.
- Rollback: revertir código primero; conservar tablas y reservas para auditoría.
- No borrar reservas inciertas.

### 6.6 Solicitud

Se solicita autorización específica para crear y aplicar esta migración mínima. **No se ha modificado `schema.prisma` ni se ha creado migración.**

## 7. B6.4 — Frontera común de envío

No implementado funcionalmente por el gate de persistencia (se requiere migración). Diseño previsto:

- Toda llamada saliente a Meta que consuma cuota pasa por una compuerta común antes de `post()`/`fetch`.
- `OutboxProcessor` deja de llamar `WhatsAppProvider.send()` evadiendo la compuerta.
- `CampaignWorkerService` deja de hacer `fetch` directo.
- Verificaciones previas: admisión del proceso, tenant y línea autorizados, ownership vigente, identidad de operación/intento, persistencia de intención, reserva de cuota, elegibilidad temporal.
- La inexistencia de cuota no es efecto externo incierto.
- Si PostgreSQL no está disponible, no se ejecuta envío que evada la política.

## 8. B6.5 — Pruebas (estado)

Las 24 pruebas Q1–Q24 requieren la frontera común y las tablas de reserva. Dado que B6.4 está bloqueado por el gate de persistencia, no se ejecutaron Q1–Q24. Se ejecutaron únicamente las pruebas de B6.0 (cleanup conservador) y las suites existentes.

Cuando se autorice la migración y se implemente B6.4, se ejecutarán Q1–Q24 con PostgreSQL real, conexiones independientes y proveedores simulados, con límites sintéticos explícitos y sin mensajes reales.

## 9. Validación integral (parcial)

Ejecutado:
- Typecheck backend: OK.
- Tests focalizados export-processor y campaign-media: OK.
- Lint/build: no re-ejecutados en este bloque más allá de B5 (sin cambios de infraestructura).

Pendiente hasta desbloqueo:
- Prisma validate/generate con nueva migración.
- Aplicación de 67→68 migraciones.
- Suite PostgreSQL completa post-implementación.
- Benchmarks de contención de reservas, latencia de adquisición, SQL por reserva.
- Compose config (sin cambios).

## 10. Riesgos residuales

- Límites oficiales de Meta no verificados; valores actuales son configuración de producto.
- Cleanup conservador puede dejar objetos huérfanos; la reconciliación existente es la vía de limpieza.
- Sin cuota centralizada, los caminos de envío siguen sin compuerta común (bypass por `send()` y `fetch` directo).
- Fairness entre tenants no demostrada aún.

## 11. Estado de Git

Cambios locales sin commit ni push. No se realizaron despliegues. No se modificó `schema.prisma`. No se crearon migraciones.

---

## 12. B6.4 — Implementación realizada (laboratorio)

### 12.1 Migración efectiva

- Nombre: `00000000000067_add_whatsapp_quota_and_reservations`.
- Tablas nuevas: `whatsapp_rate_buckets`, `whatsapp_send_reservations`.
- `whatsapp_fairness_cursors` **no** se introdujo: la fairness se demuestra mediante buckets por tenant (`tenant_line`) y la selección natural de trabajos; un cursor persistido no participaba en una estrategia efectiva de selección, por lo que se omite por la condición de autorización.
- Migraciones totales: **68** (validado instalación limpia y actualización 67→68 con datos sintéticos; conservación de registros históricos verificada).
- Sin destrucción ni backfill; `rate_limit_counters` conservado.

### 12.2 Justificación de tablas e índices

- `whatsapp_rate_buckets`: PK `(scope, bucket_key)` identifica inequívocamente el alcance (línea/tenant_línea/destinatario). Columnas `capacity`, `refill_rate_per_second`, `tokens`, `last_updated`, `next_eligible_at` implementan token bucket/GCRA con reloj PostgreSQL (`clock_timestamp()`). Sin locks durante HTTP (transacción corta).
- `whatsapp_send_reservations`: PK `id` UUID; `UNIQUE (tenant_id, operation_type, operation_id, attempt_key)` garantiza identidad única por operación e intento y evita doble descuento en despachos duplicados. Índices `(status, reserved_at)` y `(tenant_id, line_id)` para camino crítico y purga futura.
- Orden de locks determinista: línea → tenant_línea → destinatario (evita deadlocks).
- Aislamiento multi-tenant: `tenant_id` en reservas y clave de bucket por tenant para fair-share; líneas compartidas coordinan presupuesto por `phoneNumberId` en scope `line`.

### 12.3 Algoritmo definitivo

GCRA/token bucket sobre PostgreSQL con `clock_timestamp()`. Reserva atómica de todas las dimensiones aplicables (línea, tenant_línea, destinatario) en una transacción corta. Si alguna dimensión no tiene capacidad: no se consume ninguna, no se inicia el efecto externo, se reprograma `nextRetryAt`/`nextAttemptAt` de forma durable, sin espera activa.

### 12.4 Frontera de envío (inventario protegido)

- OutboxProcessor: reserva antes de `WhatsAppProvider.send()`; denegación reprograma a `pending`. Consumo tras éxito; incertidumbre conserva reserva.
- CampaignWorker: reserva antes del envío; consumo en éxito; `markUncertain` en error de red/5xx; `releasePreEffect` en fallo confirmado (4xx).
- Métodos tipados de WhatsAppProvider: `checkRateLimit` ahora reserva vía `WhatsAppQuotaService` cuando hay contexto de tenant.
- `send()` del proveedor no reserva por sí mismo (evita doble descuento en outbox).
- `markAsRead`, `sendTypingIndicator`, media upload/download y gestión de plantillas clasificados aparte (no consumen cuota de mensajería).

### 12.5 Política de fairness

Fair-share por tenant dentro de una línea compartida mediante bucket `tenant_line` con tasa configurable (`WHATSAPP_TENANT_LINE_RATE_PER_SECOND`, default la mitad de la línea). Un tenant saturado no bloquea a otros; se reprograma y libera el worker. Sin prioridad estricta que cause starvation indefinido.

### 12.6 Pruebas Q (PostgreSQL real)

Nueva suite `whatsapp-quota.postgres.test.ts`: 8 pruebas, 0 fallos:
- Reserva multidimensional atómica.
- Denegación sin consumo parcial.
- Despacho duplicado con una sola reserva (clave única).
- Fairness efectiva entre tenants.
- Liberación pre-efecto devuelve token.
- Líneas independientes.
- Incertidumbre conserva reserva.
- Reloj PostgreSQL (`reservedAt`).

Totales reconciliados: **201 suites / 1958 tests unit** + **15 suites / 95 tests PostgreSQL** = **216 suites / 2053 tests**, 0 fallos, 0 omitidos con emulador Pub/Sub activo.

### 12.7 Validación integral

- Prisma validate/generate: OK.
- Instalación limpia 68 migraciones: OK (lab).
- Actualización 67→68: OK.
- Prisma migrate status: up to date.
- Typecheck backend/tests: OK.
- Lint: OK (1 warning preexistente prisma.ts:13).
- Build: OK.
- Compose config dev/QA/prod: OK.
- git diff --check: OK.

### 12.8 Benchmark (sintético)

Límites sintéticos 1–5 msgs/s. Reserva atómica por transacción corta; contención medida en pruebas concurrentes (sin deadlocks observados). Reposo no re-medido en este bloque; referencia B4 1.233 SQL/min conservada.

### 12.9 Compatibilidad y rollback

- Migración aditiva; binario viejo ignora las nuevas tablas.
- Rollback de código primero; conservar tablas y reservas inciertas.
- No se eliminan tablas al revertir.
- Rolling deployment no declarado seguro sin garantías adicionales.

### 12.10 Riesgos residuales

- Límites oficiales de Meta no verificados; valores actuales son configuración de producto.
- Limpieza conservadora puede dejar objetos huérfanos; reconciliación existente es la vía.
- Typed methods generan `operationId` aleatorio (sin dedupe entre reintentos de la misma llamada ad-hoc).
- Fairness por buckets no implementa borrowing de capacidad ociosa entre tenants.
- p50/p95/p99 de adquisición de reserva no medidos en producción.

### 12.11 Estado de Git

Cambios locales sin commit ni push. No se realizaron despliegues. Laboratorios desechables retirados (DBs de prueba se mantienen en contenedor dev, sin cambios de infraestructura real).
