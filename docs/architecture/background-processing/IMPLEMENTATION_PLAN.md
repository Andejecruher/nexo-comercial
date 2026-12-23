# Plan por fases · W2-A diseñado, W2-B0/W2-B1 ejecutados

**Estado:** W0–W6.0 completados en alcance local/versionado. W6.1 reconvertido a cierre documental. W6.2–W6.4 diferidos. No despliegue GCP.

## 1. Estado de fases

| Fase | Estado | Alcance |
|---|---|---|
| W0/W1/W1.1 | Completadas localmente, sin commit | Inventario, hardening, rutas por ID, reconciliación, pruebas/benchmark documentados. Quedan defectos reconciliados en [W2_DESIGN_GATE.md](W2_DESIGN_GATE.md). |
| W2-A | Completada documentalmente | Matriz de efectos, política de incertidumbre, fencing, presupuesto, límite WhatsApp, plan/pruebas/rollback. |
| W2-B0 | Completada en laboratorio aislado | Evidencia de pruebas reconciliada (211 suites / 1.983 tests en B0; final post-B1 212 suites / 2.018 tests) y benchmark base con etiquetas de flags; ver [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |
| W2-B1 | Completada en laboratorio; sin despliegue real | Propiedad realtime única en Docker dev/QA/prod, validación de flags del relay dedicado, puertos health coherentes y gracia Docker 20 s; ver [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md). |
| W2-B2–B8 | **No autorizados** | Cambios pequeños y verificables de la §2. |
| W3 · Separar wiring y adaptadores | Completado local/versionado | Activación canónica, lifecycle, señales tempranas, adaptadores por ID, despacho post-commit de media, reconciliación/paginación durables, validación integral y cierre. Ver `W3_FINAL_VALIDATION.md`, `W3_RELEASE_READINESS.md`. |
| W4 · Coste/señal/métricas | Completado local/versionado | Baseline, optimización SQL, intervalos, validación experimental, bulk optimization (W4.0–W4.4). |
| W5 · SaaS/equidad ampliada | Completado local/versionado | Auditoría SaaS, aislamiento, autorización diferida, fairness, retención (W5.0–W5.4). |
| W6 · Integración/despliegue | Completado en alcance local; GCP diferido | Smoke Docker, benchmark definitivo, cierre documental (W6.0–W6.1). W6.2–W6.4 diferidos. |

## 2. W2-B dividida en cambios verificables

Cada cambio se entrega con su test y no incluye despliegue real, IAM productivo, seeds, backfills ni borrado de datos.

### W2-B0 · Cierre de evidencia W1 (sin código funcional)

**Estado: completado en laboratorio.** Evidencia consolidada, comandos y límites en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md#2-b0--evidencia-de-laboratorio). Totales reconciliados B0: 197 suites / 1.896 tests unit + 14 suites / 87 PostgreSQL = 211 suites / 1.983 tests; final post-B1: 198 suites / 1.931 unit + 14/87 = 212 suites / 2.018 tests, 0 omitidas con emulador. Benchmark B0/B1 con 3 escenarios × 3 repeticiones × 60 s confirmó un solo escáner realtime y midió la duplicación previa.

- **Objetivo:** ejecutar suites en laboratorio aislado y benchmark de 60 s con flags explícitos; reconciliar totales y la cifra 602.
- **Archivos:** solo `docs/architecture/background-processing/TESTING.md`, `PROGRESS.md`/evidencia de laboratorio; no tocar código.
- **Dependencias:** laboratorio desechable con PostgreSQL 16 + emulador Pub/Sub; sin credenciales privadas.
- **Riesgos:** confundir suites unit con PostgreSQL; usar `DATABASE_URL` heredado; benchmark sin etiqueta de flags.
- **Pruebas:** `pnpm --dir backend test` y `test:postgres` con `PUBSUB_EMULATOR_HOST`; reporte JSON de Jest; benchmark worker-only y worker+relay con `REALTIME_EMBEDDED_RELAY_ENABLED=false/true` documentado.
- **Entorno:** Docker aislado, nombres propios, PostgreSQL en tmpfs, proyecto emulador sintético, sin sockets/credenciales del host.
- **Migraciones:** ninguna.
- **Rollback:** no aplica; conservar reportes.
- **Aceptación:** totales únicos sin duplicar suites unit/PG; nombres de omitidas; explicación medida de SQL realtime coincidente con flags.

### W2-B1 · Propiedad de ejecución, configuración y presupuesto de entorno

**Estado: completado en laboratorio; sin desplegar.** Aplicado: `REALTIME_EMBEDDED_RELAY_ENABLED=false` en worker dev/QA/prod; relay dedicado como único escáner; rechazo de flags incompatibles en `realtime-relay.ts`; `PORT=8000` en API/worker/relay de Compose; `stop_grace_period: 20s` en API/worker/relay; logs de propiedad y tests de configuración. Evidencia y límites en [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md#3-b1--propiedad-realtime-health-y-gracia). GCP no se modificó ni se ejecutó en real; B5 (drenado real) sigue pendiente.

- **Objetivo:** un solo dueño realtime por configuración; bandera correcta en worker de prod; entrypoint dedicado que no ignore flags que cambian su función; health port coherente; gracia Docker/Cloud Run alineada o presupuesto interno menor.
- **Archivos:** `docker-compose.dev.yml`, `.qa.yml`, `.prod.yml`, `backend/src/realtime-relay.ts`, `backend/src/worker.ts`, `backend/src/config/env.config.ts` (solo guards/validación), `docs/deploy/deploy-gcp.yml` (referencia), tests de configuración/arranque.
- **Dependencias:** B0 para línea base; decisión operativa de gracia y mínimo de instancias.
- **Riesgos:** romper modo autónomo; mínimo 0 del relay en GCP deja backlog sin escáner continuo; cambiar `PORT`/health rompe probes; alargar gracia retrasa despliegues.
- **Pruebas:** unit de flags/arranque; config de Compose renderizada; prueba de que worker no inicia relay embebido con la bandera; health responde en puerto efectivo; sin test de red real no se afirma IAM.
- **Entorno:** Docker config local; GCP solo estático hasta autorización.
- **Migraciones:** ninguna.
- **Rollback:** revertir archivos de configuración/entrypoint; si se había desplegado, detener/reprogramar el proceso con doble escáner antes de reactivar el anterior.
- **Aceptación:** matriz dev/QA/prod/GCP sin doble propietario; arranque falla o advierte ante combinación incompatible; presupuesto de apagado < gracia declarada; documentado el valor real pendiente en GCP.

### W2-B2 · Fencing con columnas existentes

- **Objetivo:** tokens Únicos/generaciones en outbox, inbox individual, campaña (`attempts`), media (`attempts`) y reloj DB en leases; toda escritura tardía afecta 0 filas.
- **Archivos:** `outbox-processor.service.ts`, `inbox-processor.service.ts`, `campaign-worker.service.ts`, `message-media.service.ts`, `realtime-outbox-relay.service.ts` (reloj DB), repositorios/helpers necesarios, tests PostgreSQL.
- **Dependencias:** B0; B4 puede necesitar el contrato de resultado, pero B2 no depende de B4.
- **Riesgos:** romper claims existentes por filtros demasiado estrictos; tokens compartidos entre filas; escrituras de reconciliación que no pasan token; performance de updates condicionales.
- **Pruebas:** PostgreSQL real: dos workers mismo ítem, vencimiento durante ejecución, escritura tardía, renovación concurrente, pérdida de claim; unit de paths sin DB no bastan para atomicidad.
- **Entorno:** PostgreSQL real aislado; proveedor simulado; sin credenciales.
- **Migraciones:** ninguna.
- **Rollback:** revertir código por servicio; conservar estados durables; si hay riesgo de doble escritura, pausar admisión de ese tipo y drenar antes de binario viejo.
- **Aceptación:** todas las escrituras de cierre/renovación filtran por token/generación + tenant + estado; tests deterministas verdes con dos conexiones.

### W2-B3 · Fencing bulk/export con migración aditiva

- **Objetivo:** cubrir `ConversationBulkItem` y `ExportJob` sin token existente.
- **Archivos:** `backend/prisma/schema.prisma`, migración nueva (no crear en W2-A), `bulk-action-worker.service.ts`, `export-processor.service.ts`, `export-job.service.ts`, tests PG.
- **Dependencias:** B2.
- **Riesgos:** DDL en tabla activa; jobs/items viejos con token `NULL`; watchdog compitiendo con worker; rollback binario viejo ignora token.
- **Pruebas:** migración en base vacía y con filas existentes; claim concurrente; vencimiento; `markReady/markFailed` tardío; cleanup/watchdog; rollback de binario compatible.
- **Entorno:** PostgreSQL real aislado con migración aplicada; medir tiempo de migración antes de producción.
- **Migraciones:** dos columnas nullable `claimToken` (`ConversationBulkItem`, `ExportJob`), sin backfill; sin índices nuevos salvo `EXPLAIN` previo.
- **Rollback:** expand/contract: desplegar primero columna, luego código; en retroceso detener claims y conservar columnas (no drop en caliente). Ver [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md).
- **Aceptación:** escritor obsoleto no pisa export/bulk; migración probada ida/vuelta lógica; datos existentes procesables.

### W2-B4 · Política de incertidumbre y contrato de resultados de tarea (BLOQUEADO por gate de persistencia B4-R1)

- **Objetivo:** separar fallo previo, recuperable, permanente, éxito, incierto y lease perdido; no usar `noop`/`processed` para ocultar fallo manejado; preservar inciertos y exponer reconciliación.
- **Archivos:** `worker-app.ts`, `inbox-processor.service.ts`, `outbox-processor.service.ts`, `campaign-worker.service.ts`, `bulk-action-worker.service.ts`, `message-media.service.ts`, `export-processor.service.ts`, `background-task-reconciler.service.ts`, tests unit/PG.
- **Dependencias:** B2 (y B3 si reconcilia exports/bulk).
- **Riesgos:** compatibilidad con respuestas HTTP/consumidores; reintentos excesivos de Cloud Tasks; estados nuevos no compatibles con UI/ops; purga accidental de inciertos.
- **Pruebas:** unidad de mapeo de resultados/HTTP; PostgreSQL de transiciones; simulación de timeout/respuesta perdida; reconciliación que no duplica; pruebas existentes de rutas actualizadas.
- **Entorno:** laboratorio; proveedor falso con demora/éxito sin persistencia local.
- **Migraciones:** idealmente ninguna: usar estados/columnas existentes y `errorCode`/meta; si un estado nuevo requiere enum, migración aditiva separada con aprobación explícita.
- **Rollback:** conservar filas y estados; no convertir inciertos a pendientes; detener admisión de la clase afectada al volver atrás.
- **Aceptación:** matriz de decisión documentada e implementada; ningún efecto incierto se reintenta automáticamente; `noop` significa “otro dueño/sin trabajo”, no “fallé”; traza durable conservada; pruebas de respuesta perdida y éxito externo sin persistencia pasan.
- **B4-P (gate de persistencia):** diseño en `W2_B4_PERSISTENCE_GATE.md` y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md`. Estrategia híbrida (reutilización + migración aditiva mínima condicional). B4 sigue bloqueado hasta autorización B4-P3.

### W2-B5 (completado): lifecycle, admission control, drenado, presupuesto global, orden de cierre. · Apagado ordenado y drenado con presupuesto

- **Objetivo:** handlers tempranos, `/ready` draining, rechazo reintentable de admisión, seguimiento de promesas activas, espera acotada, cierre ordenado, sin liberar claims con efectos sin resolver.
- **Archivos:** `worker.ts`, `worker-app.ts`, `realtime-relay.ts`, procesadores con `stop/drain`, tests unit/integración de apagado.
- **Dependencias:** B1 (presupuesto/gracia), B2 (fencing) y B4 (estado incierto).
- **Riesgos:** rechazar tareas ya aceptadas; perder trabajo por timeout; `server.close`/keep-alive; transporte Pub/Sub cerrado antes de terminar publish; SIGTERM durante arranque.
- **Pruebas:** SIGTERM con 0/1/N operaciones activas y proveedor lento simulado; proceso no sale antes del presupuesto salvo fuerza; tareas nuevas reciben 503; estado durable permite recuperación; sin duplicación tras reinicio.
- **Entorno:** proceso Node + PostgreSQL real + contenedor con gracia configurada en laboratorio; Cloud Run real no disponible, validar en entorno autorizado.
- **Migraciones:** ninguna.
- **Rollback:** revertir código de drenado con cuidado: si se revierte, mantener gracia > timeout y monitorear pérdidas; no borrar estados.
- **Aceptación:** presupuesto efectivo < gracia; operaciones activas se esperan o quedan en estado recuperable; cierre de recursos ordenado; prueba SIGTERM con actividad evidencia estados finales correctos.

### W2-B6 · Compuerta común de cuota WhatsApp

- **Objetivo:** una sola frontera de envío con reserva durable PostgreSQL, límites configurables, equidad por tenant/línea y sin locks durante HTTP.
- **Archivos:** `whatsapp.provider.ts`, `outbox-processor.service.ts`, `campaign-worker.service.ts`, `postgres-rate-limiter.service.ts` o nuevo servicio de cuota, migración nueva, worker/cron de purga opcional, tests PG.
- **Dependencias:** B4 (no devolver cupo de incierto), B5 (drenado/reservas), B1 flags.
- **Riesgos:** subestimar cupo y frenar tráfico; sobrepasar límite por borde de ventana; deadlock entre buckets; monopolio de tenant; romper campañas por reemplazar fetch directo; valores oficiales de Meta no verificados.
- **Pruebas:** PostgreSQL real concurrente: N workers sobre misma línea/destinatario no superan cupo; reinicio con reserva; sin doble reserva por operación; fair-share entre tenants; `pg_locks`/transacciones no sostenidas durante proveedor lento; fallo pre-efecto devuelve cupo y timeout no; cross-tenant.
- **Entorno:** PostgreSQL real aislado; proveedor Meta simulado; sin números oficiales inventados.
- **Migraciones:** tablas nuevas aditivas de buckets y reservas (nombre definitivo en diseño), o reutilización justificada de `rate_limit_counters` si cumple sin ventana de borde. Evaluar y aprobar antes de crear.
- **Rollback:** feature flag para volver al limitador previo sin borrar tablas; pausar campañas/bulk si se vuelve al limitador antiguo; conservar reservas para auditoría. No borrar reservas inciertas.
- **Aceptación:** todas las rutas de mensaje pasan por una sola compuerta; ningún envío supera el límite configurado bajo concurrencia; equidad probada; ninguna transacción/lock durante fetch; límites oficiales pendientes de verificación documental.

### W2-B7 · Jobs cron versionados y reconciliación

- **Objetivo:** declarar los cinco jobs de [W2_DESIGN_GATE.md](W2_DESIGN_GATE.md) §2.3 con identidad, frecuencia, deadline, reintentos y backoff, sin desplegar.
- **Archivos:** `deploy-infrastructure.sh`/referencia de infraestructura, `docs/deploy/deploy-gcp.yml`, documentación operativa; pruebas/validación estática.
- **Dependencias:** B4 (semántica de reconciliación), decisión operativa de frecuencias; autorización de infraestructura para aplicar.
- **Riesgos:** jobs duplicados/solapados; permisos OIDC; frecuencia insuficiente o excesiva; jobs existentes reales no declarados.
- **Pruebas:** dry-run/lint de script; validación de comandos `gcloud scheduler jobs`; en entorno autorizado, invocación autenticada/no autenticada y verificación de que el handler responde; no en W2-A.
- **Entorno:** solo estático en repo hasta autorización; nunca credenciales en CI local.
- **Migraciones:** ninguna.
- **Rollback:** pausar/eliminar solo los jobs creados identificados; no borrar colas ni filas; volver a invocación operativa autorizada.
- **Aceptación:** inventario de rutas cron coincide 1:1 con jobs versionados; auth perimeter probada en entorno autorizado; sin doble disparo con `/tasks/reconcile` que repita trabajo de forma segura.

### W2-B8 · Verificación integral y ensayo de rollback (COMPLETADO)

- **Objetivo:** ejecutar toda la matriz de [TESTING.md](TESTING.md), benchmark comparativo y rollback de banderas/migraciones en laboratorio.
- **Archivos:** tests, evidencia/docs; sin cambios productivos.
- **Dependencias:** B1–B7.
- **Riesgos:** dar por aprobado con mocks; omitir pruebas de concurrencia real o SIGTERM real.
- **Pruebas:** matriz completa y benchmark; ensayo de rollback B3/B6/B7 en laboratorio.
- **Migraciones:** aplicar/rollback lógico solo en base desechable.
- **Rollback:** procedimiento de [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md).
- **Aceptación:** evidencia reproducible de cada escenario, sin fallos críticos abiertos; checklist de autorización para desplegar en W6.

## 3. Orden recomendado

`B0 → (B1, B2) → B3 → B4 → B5 → B6 → B7 → B8`. B1/B2 pueden ir en paralelo; B4 debe aterrizar antes de tocar cuota o apagado; B6 y B7 no se mezclan en el mismo PR. Cada cambio mantiene compatibilidad y se puede revisar/rollback por separado.

## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

Seguridad de ejecución IA implementada: clasificación de herramientas, presupuestos de retry coordinados, persistencia previa de `AiToolCall`, guardia de reejecución de inciertos. Ver `W2_B4_R4_AI_EXECUTION_VALIDATION.md`.
