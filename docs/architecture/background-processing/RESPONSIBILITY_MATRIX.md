# Matriz de ejecución · `develop` en W0

Dos tablas comparten la misma responsabilidad: la primera identifica **quién la despierta**, la segunda **qué sobrevive al proceso**. D/Q/P son desarrollo, QA y producción Docker; se muestran por separado porque configuración externa puede cambiar los defaults. GCP describe contratos en archivos, no disponibilidad real. «Sin job» significa ruta implementada sin activación periódica versionada.

| Responsabilidad → propietario / procesador | Desarrollo | QA | Docker prod | GCP request-driven declarado |
|---|---|---|---|---|
| Inbound → webhook / `InboxProcessorService` | Worker 2 s | Worker 2 s | Worker 2 s | Tras persistir → Tasks AI `/tasks/process-inbox`; con batching el ingreso programa la ventana |
| Ventanas → inbox / `processBatch` | Si ventana >0, barrido en vez de inbox individual | Igual | Igual | `/tasks/process-batch` programado para vencimiento; referencia GCP: 5 s, máximo 30 s |
| Turno IA y tools → `AiRuntimeFactory` / orquestador | En el turno inbox | Igual | Igual | Dentro de la solicitud inbox/batch; no son colas independientes |
| Salida WhatsApp → `OutboxProcessorService` | Worker 1 s | Worker 1 s | Worker 1 s | Productor tras insertar → Tasks delivery `/tasks/process-outbox` |
| Campaña WhatsApp → `CampaignWorkerService.processBatch` | 1 s después del tick | Igual | Igual | Alta + próximo lote → Tasks delivery `/tasks/process-campaign`; barrido de respaldo |
| Acciones masivas → `BulkActionQueue` / `BulkActionWorker.tick` | Inmediato al arrancar; luego 1 s tras terminar | Igual | Igual | Solo `/tasks/cron/process-bulk-actions`, sin job ni despacho por alta |
| Export → `ExportController` / `ExportProcessorService` | Arranque y 2 s | Igual | Igual | Alta → Tasks documents `/tasks/export`; despacho perdido sin redescubrimiento |
| Archivado → `MessageMediaService.reconcile` | 5 s | 5 s | 5 s | Solo `/tasks/cron/sync-media`, sin job ni tarea por adjunto |
| Realtime durable → notifier / `RealtimeOutboxRelay` | Post-commit; worker con relay embebido `false` + dedicado 250 ms único escáner (W2-B1); modo autónomo conserva embebido | Igual¹ | Igual¹ | Post-commit; `/tasks/notifications` por reconciliación; timer dedicado sin garantía en mínimo 0 |
| Distribución → `RealtimeApiSubscriber` / gateway | Push del emulador | Push externo¹ | Push externo¹ | Pub/Sub push a API; stream IA efímero por ruta distinta |
| Recibos → `DeliveryStatusService.apply/reconcile` | Webhook + 5 s | Igual | Igual | Webhook primario; `/tasks/cron/sync-delivery-status` sin job para pendientes |
| Expiración y watchdog export → `ExportJobService.reconcile` | 1 h | 1 h | 1 h | `/tasks/cron/cleanup-exports` sin job |
| Modo de atención → `reconcileCareMode` | 1 h, falta contexto | Igual | Igual | `/tasks/cron/reconcile-care-mode` sin job y mismo problema de contexto |
| Recuperación transversal → `reconcilePendingBackgroundTasks` | Arranque, sin dispatcher no hace I/O de cola; cada poller recupera según estado | Igual | Igual | API al arrancar; Scheduler `/tasks/reconcile` cada 5 min. Worker no lo corre al arrancar con polling interno desactivado |
| Cuotas y purga → `PostgresRateLimiter` | Incremento al usarlo; sin timer de purga | Igual | Igual | Sin ruta ni job de purga |

¹ Requiere conexión, identidad y configuración Pub/Sub apropiadas. QA/prod no declaran el emulador dev. Ritmos según defaults de `env.config.ts`, `media-policy.ts` y constantes de cada procesador; no son latencias garantizadas.

| Responsabilidad | Estado durable e identidad | Claim, concurrencia y lease | Reintentos, reinicio y dependencias | Scope efectivo |
|---|---|---|---|---|
| Inbox | `InboxEvent`, `wamid` único, ID de evento | SQL `SKIP LOCKED` o claim condicional por ID; 10 por lote secuencial, 5 min | Estados terminales no reprocesan; ventana de retrasos 1/5/30/120/600 s, DLQ; depende de línea, IA, outbox | Sistema descubre → tenant de fila; ingreso resuelve línea |
| Ventana | `BatchWindow`, `BatchWindowClaim`, miembros en inbox; tenant/teléfono/generación | Lock advisory, token UUID, lease 5 min; token en finalización | Reutiliza miembros de claim, recupera vencidos; tarea HTTP sin tenant puede resultar ambigua | Poll usa tenant persistido; handler resuelve candidatos y rechaza ambigüedad |
| Turno/tools | `AiRun`/`AiToolCall` para trazabilidad, mensajes/outbox para efectos; clave de respuesta por turno | `ConversationLeaseLock` con token, 120 s por defecto; no hay lease uniforme de tool | Reintento del padre; registro de run no prueba idempotencia de la herramienta; proveedores IA/servicios de dominio | Hereda tenant del inbox; revisar cada herramienta |
| Outbox | `OutboxEvent`, `(tenantId,idempotencyKey)`, checkpoint `wamid` | Claim SQL/por ID, 20 concurrentes por lote, 5 min | Backoff y jitter; checkpoint evita reenvío conocido, fallo entre aceptación Meta y escritura sigue incierto | Tenant de evento, resolver de línea y ventana de atención |
| Campaña | `Campaign`/`CampaignRecipient`; campaña/actor/clave bajo tenant, único campaña/teléfono, proyección `campaign:<recipient>` | Selecciona hasta 10 campañas, 25 destinatarios/campaña en grupos de 5; claim `queued→sending` | `sending` >120 s va a revisión; throttle hasta 5 intentos, respeta demora; Meta timeout 20 s, credencial sin fallback | Tenant de campaña + línea activa y `phoneNumberId` esperado |
| Bulk | `ConversationBulkJob` actor/requestKey + hash; ítem único job/conversación; envío `bulk-<itemId>` | Lock advisory transaccional global + cooldown; 10 ítems (cron 100), secuenciales, renovación de lote | `running` >5 min → `uncertain`; validación de permisos al ejecutar, no replay automático; tickets/mensajes/transferencias | Sistema reclama; tenant de ítem + actor del job |
| Export | `ExportJob.id`, filtros/scope persistidos, key de objeto por job/tenant | `queued→processing` condicional, sin token; 1 por tick | Fallo marca `failed`, watchdog 15 min; sin replay de `queued` en reconciliador. Writer + GCS; Drive para borrado legacy | Sistema identifica job; `runWithTenant(job.tenantId)` + snapshot de alcance |
| Media | `Attachment.id`, `processingState`, intentos, objeto determinista | Claim condicional con intentos, cierre por `lockedAt`; 5 filas (cron 30), secuencial, 5 min | Hasta 5 intentos; backoff/jitter; recupera objeto subido antes de redescargar. Meta/almacén privado | Sistema escanea; tenant de adjunto + línea de mensaje, sin default en descarga |
| Realtime | `RealtimeOutboxEvent`, `eventId` | Claim SQL/por ID; token por claim, 30 s; lote 20, 4 publicaciones paralelas | Backoff/DLQ; publish antes del ACK durable puede repetirse; barrido de Tasks considera publishing viejo a 5 min | Tenant de fila al publicar; validar coherencia con envelope y destinatario |
| Distribución | Outbox en origen; suscripción y push; `eventId` | Sin lease SQL en suscriptor; ACK HTTP | Dedupe local 60 s en `realtime-api-subscriber.service.ts`; reiniciar pierde esa memoria; stream no se reproduce como evento durable | API/gateway y salas de destino; no deducir autorización de un ID de sala recibido |
| Recibos | `WebhookEventLog`, estado de mensaje por wamid/status; actualiza log por payload anterior | Sin lease de fila; batch 50 (cron 200), secuencial | Hasta 10 intentos; `nextAttemptAt` en JSON se comprueba tras seleccionar; pendientes aplazados pueden ocupar todo el lote | Sistema escanea; tenant de log para `apply` |
| Limpieza export | `expiresAt`, `updatedAt`, estado y ubicación | Lista hasta 100, sin claim exclusivo de limpieza | Watchdog marca fallo o limpia; elimina objeto y luego registro, puede interrumpirse entre ambos | Selección global, operación por tenant del job |
| Atención | `Conversation` con asignación/modo/transferencia, sin job ni clave separada | `updateMany` por condición; lee hasta 100 handoffs >5 min; timer no exclusivo | Reevaluar la condición, no repetir envíos; hoy falta scope en callback | Debería recorrer tenants; no añadir bypass global de dominio |
| Recuperación | No tiene tabla propia; enumera campañas, inbox, outbox, realtime y ventanas | Páginas de 50, tope 250 por tipo, dispatch paralelo; sin lease propio | `failed > 0` → HTTP 500; los claims del destino deciden duplicados; no cubre export/bulk/media | `runAsSystem` para descubrimiento, no para ejecutar efectos |
| Cuotas/purga | `RateLimitCounter(scope,bucketKey,windowStart)`; modelos globales | Incremento/upsert; `prune(scope,olderThanHours=24)` sin lotes ni lease | Una ventana nueva no borra la anterior; no hay recuperación periódica implementada | Bucket según llamador: emisor, destinatario o IP; no equivale a cuota comercial por tenant |

## Cambios aplicados en W1

- Exports `queued` se redescubren en `reconcilePendingBackgroundTasks` cuando existe dispatcher.
- Bulk y media tienen rutas por ID y métodos `processJobById`/`processAttachment`; el productor bulk despacha tras enqueue.
- La reconciliación de ventanas correlaciona `tenant_id` antes de suprimir por claim completado.
- `reconcileCareMode` ejecuta cada tenant dentro de ALS.
- `AiRuntimeFactory` reintenta fallos transitorios con backoff acotado y no reintenta errores de configuración.
- La clasificación de errores permanentes ya no trata todo `TypeError` como permanente.

## Cambios aplicados en W2-B1

- Worker dev/QA/prod declara `REALTIME_EMBEDDED_RELAY_ENABLED=false`; el relay dedicado es el único escáner realtime continuo en esas configuraciones. El worker autónomo conserva el embebido (default `true`).
- `realtime-relay.ts` rechaza arrancar con `WORKERS_ENABLED=false` o `REALTIME_DURABLE_ENABLED=false` (código 1, log `realtime_relay.incompatible_config`) y registra `realtime_relay.started` con puerto/intervalo/flags.
- `worker.started` registra `realtimeEmbeddedRelayEnabled`, `realtimeEmbeddedRelayActive` y `realtimeEmbeddedRelayIntervalMs`.
- Compose fija `PORT=8000` en API/worker/relay y `stop_grace_period: 20s` en API/worker/relay. La gracia no implementa drenado (B5).
- GCP no se modificó: su relay dedicado sigue con `min-instances=0` y `--cpu-throttling`, y el worker con `DISABLE_INTERNAL_POLLING=true`.

Evidencia y límites en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md).

Referencias: [inventario con paths](WORKER_AUDIT.md), [declaraciones por entorno](EXECUTION_MODES.md) y [efectos inciertos](IDEMPOTENCY_AND_RECOVERY.md).

**W5.0:** autorización de trabajos diferidos documentada en `W5_AUTHORIZATION_MATRIX.md`. No se cambió política. Riesgos residuales: campañas/export en curso tras revocación, scope persistido vs permisos vigentes.


## Cambios aplicados en W2-B7

- Configuración versionada de Cloud Scheduler para las responsabilidades que carecían de invocador: `background-tasks-reconcile` (`/tasks/reconcile`), `sync-media` (`/tasks/cron/sync-media`), `sync-delivery-status` (`/tasks/cron/sync-delivery-status`), `process-bulk-actions` (`/tasks/cron/process-bulk-actions`), `cleanup-exports` (`/tasks/cron/cleanup-exports`) y `reconcile-care-mode` (`/tasks/cron/reconcile-care-mode`).
- El script `deploy-infrastructure.sh` ahora crea o actualiza cada job por nombre estable y activa/pausa todos según `ACTIVATE_CLOUD_TASKS`.
- `docs/deploy/deploy-gcp.yml` activa y verifica todos los jobs.
- No se modificó IAM real ni se ejecutó infraestructura GCP.
- La continuidad del relay dedicado en GCP sigue bloqueada por `min-instances=0` + `--cpu-throttling`; se documenta como decisión pendiente (ver W2_B7).
- W4.2: inventario de activación y matriz de intervalos antes/después documentados en `W4_POLLING_OPTIMIZATION.md` y `W4_LATENCY_TARGETS.md`. Sin cambios de configuración aplicados.
- W5.1-B2: validación de seguridad y fairness completada. Suspensión, revocación y autorización diferida validadas. Fairness: comportamiento actual conservado (sin optimización). Ver `W5_SECURITY_ACCEPTANCE_RESULTS.md`, `W5_FAIRNESS_DESIGN.md`.
- W5.2: retención de rate_limit_counters implementada (cutoff 24 h, lotes 1000). Reservas WhatsApp protegidas. Owner: worker (cleanupRateLimits). Ver `W5_RETENTION_POLICY.md`, `W5_RATE_LIMIT_MAINTENANCE.md`.
