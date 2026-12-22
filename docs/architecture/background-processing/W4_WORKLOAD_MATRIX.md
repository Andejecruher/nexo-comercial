# W4_WORKLOAD_MATRIX.md — Matriz de cargas sintéticas e inventario de intervalos (W4.0-D/H)

**Estado:** W4.0 medición local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.

## 1. Escenarios sintéticos definidos (W4.0-D)

Todos los escenarios usan tenants sintéticos (≥3), proveedores simulados y el laboratorio aislado. Semilla de generación reproducible; restauración por `TRUNCATE tenants CASCADE` (cascada a tablas dependientes) o por reset del volumen. No se acumulan datos entre repeticiones sin control.

| # | Escenario | Semilla / cantidad | Tasa de llegada | Mezcla | Distribución por tenant | Estado inicial | Calentamiento | Medición | Concurrencia | Latencia proveedor simulado | Procedimiento de restauración |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Tráfico conversacional normal | 3 tenants, 0 backlog inicial | llegada natural (polling) | inbox+outbox+realtime | equilibrada | vacío | 8 s | 60 s | 1 worker (+relay opcional) | n/a (sin proveedor) | reset DB |
| 2 | Ráfaga inbox/outbox | 450 eventos (150×3 tenants) | ráfaga inicial | inbox→IA→outbox | equilibrada | backlog | 0 (se mide startup) | 60 s | 1 reconciliador | n/a | TRUNCATE |
| 3 | Campaña con destinatarios elegibles | (pendiente W4.1) fixtures de campaña | programado | campaign worker | por tenant | queued | 8 s | 60 s | worker | simulada 20 s timeout | reset DB |
| 4 | Campaña sin destinatarios elegibles / revisión pendiente | (pendiente W4.1) | programado | scan de campaigns | por tenant | scheduled sin recipients | 8 s | 60 s | worker | n/a | reset DB |
| 5 | Bulk con backlog elevado | (pendiente W4.1) | cron cada 2 min | bulk worker | por tenant | queued items | 8 s | 60 s | worker | n/a | reset DB |
| 6 | Exportaciones | (pendiente W4.1) | on-demand | export processor | por tenant | queued | 8 s | 60 s | worker | n/a (GCS simulado) | reset DB |
| 7 | Procesamiento de media | 3 adjuntos (immediate/stale/pending) | señal inmediata | media reconcile | 1 tenant | mixto | 0 | 54 ms | 1 proceso | n/a | reset DB |
| 8 | Realtime con eventos concurrentes | backlog realtime (vacío en base) | 250 ms | relay | n/a | vacío | 8 s | 60 s | relay dedicado | n/a | reset DB |
| 9 | Backlog multi-tenant equilibrado | 450 eventos (150×3) | ráfaga | reconciliador | equilibrada | backlog | 0 | 60 s | 1 reconciliador | n/a | TRUNCATE |
| 10 | Backlog multi-tenant desbalanceado | (pendiente W4.1) variar 50/200/200 | ráfaga | reconciliador | desbalanceada | backlog | 0 | 60 s | 1 reconciliador | n/a | TRUNCATE |
| 11 | Proveedor simulado con latencia elevada | (pendiente W4.1) | programado | outbox/campaña | por tenant | pending | 8 s | 60 s | worker | 10–30 s simulada | reset DB |
| 12 | Tráfico sintético mixto | combinación de 1–11 | mixto | todos | multi-tenant | mixto | 8 s | 60–300 s | worker+relay | mixto | reset DB |

Los escenarios 3, 4, 5, 6, 10, 11 quedan definidos como especificación para W4.1; sus fixtures se implementarán como scripts de benchmarking (sin modificar código funcional) cuando se autorice W4.1. El escenario 7 se ejecutó (media inmediata + recuperación).

## 2. Medición de latencia y throughput (W4.0-G) — resultados disponibles

| Métrica | Escenario | p50 (ms) | p95 (ms) | p99 (ms) | Máx (ms) | Muestras | Método |
|---|---|---:|---:|---:|---:|---:|---|
| Tiempo persistencia → dispatch (media) | Media inmediata | 33 | — | — | — | 1 (immediate) + 1 (duplicate) | reloj monotónico `Date.now()` dentro del proceso |
| Tiempo de recuperación por reconciliador | Media stale claim | 28 | — | — | — | 1 | reloj monotónico |
| Latencia de ciclo reconciliador (vacío) | Reconciliador vacío | 4 | 30 | — | 30 | 60 ciclos | `performance.now()`/`Date.now()` |
| Latencia de ciclo reconciliador (backlog) | Multi-tenant | 5 | 101 | — | 101 | 60 ciclos | idem |
| Primer dispatch por tenant (backlog) | Multi-tenant | A 339, B 402, C 1.440 | — | — | 1.440 | 3 tenants | desde siembra |
| Throughput por tenant | Multi-tenant | 150 efectos/tenant en 60 s | — | — | — | 450 | conteo durable |
| Duración efectiva SQL | Worker solo (60 s) | — | — | — | — | 783 calls | `pg_stat_statements.total_exec_time` |

Los percentiles p95/p99 solo se reportan donde hay ≥60 muestras (ciclos del reconciliador). No se presentan percentiles de muestras insuficientes como representativos. Las mediciones entre procesos usaron referencias temporales coherentes (`Date.now()`/`performance.now()` dentro del proceso; no se modificaron los relojes de leases durables, que usan `clock_timestamp()` de PostgreSQL).

## 3. Inventario de intervalos actuales (W4.0-H)

| Responsabilidad | Intervalo efectivo actual | Consultas/min en reposo | Sensibilidad funcional a la latencia | Mecanismo de despertar por señal candidato | Necesidad de polling de rescate | Riesgo de aumentar el intervalo |
|---|---|---:|---|---|---|---|
| Realtime relay | 250 ms | ~480 (relay dedicado) / ~120 (embebido) | Alta (interactividad) | Post-commit publish ya existe; relay podría ser por evento | Sí (5 min publishing vencido) | Medio: aumentar a 500–1000 ms reduce SQL ~50 % pero aumenta latencia realtime |
| Inbox | 2 s | ~9/min (worker) / 0 en GCP (request-driven) | Alta (respuesta al usuario) | Dispatch post-commit ya existe (Cloud Tasks) | Sí (reconciliación 5 min) | Bajo en Docker; en GCP ya es request-driven |
| Outbox | 1 s | ~18/min | Alta (envío de respuesta) | Dispatch post-commit ya existe | Sí | Bajo en Docker; en GCP request-driven |
| Campañas | 1 s (worker) / programado GCP | ~18/min | Media (throughput de campaña) | Dispatch por alta + próximo lote | Sí (barrido de respaldo) | Medio: aumentar a 2–5 s reduce SQL sin impacto funcional claro |
| Bulk | 1 s tras terminar (worker) / cron 2 min (GCP) | ~18/min | Baja (proceso batch) | Dispatch por alta (productor) | Sí (cron) | Bajo: aumentar a 5 s en worker |
| Export | 2 s (worker) / on-demand GCP | ~9/min | Baja (descarga asíncrona) | Dispatch por alta ya existe | Sí (sin redescubrimiento hoy) | Bajo |
| Media | 5 s | ~3,6/min | Media (entrega multimedia) | Dispatch post-commit por ID (W3.4) | Sí (cron */5) | Bajo: aumentar a 10 s |
| Delivery status | 5 s + webhook | ~3,6/min | Media (recibos) | Webhook primario | Sí (cron */5) | Bajo |
| Reconciliador | 1 s (lab) / 5 min (GCP) | 564/min (vacío) | Baja (recuperación) | Event-driven no aplica (barrido) | Es el rescate | Alto: es el mecanismo de rescate; no aumentar por debajo de 5 min en GCP |
| Atención | 1 h | ~0,017/min | Baja | No (timer) | No | Bajo |
| Export reconcile | 1 h | ~0,017/min | Baja | No | No | Bajo |
| Cuota WhatsApp | por operación | depende de tráfico | Alta (admisión) | n/a | n/a | No aplica (no es polling) |
| IA | dentro del turno | depende de tráfico | Alta | n/a | n/a | No aplica |

### 3.1 Propuestas de latencias objetivo (para aprobación en W4.2, no aplicadas)

- Realtime: mantener 250 ms en Docker; en GCP mantener relay con CPU always-allocated o aceptar degradación. No aumentar sin medir latencia percibida.
- Inbox/Outbox: mantener 2 s/1 s en Docker; en GCP ya request-driven.
- Campañas: candidato 2 s (reducción ~50 % de scans sin destinatarios).
- Bulk: candidato 5 s en worker.
- Export: candidato 5 s.
- Media: candidato 10 s.
- Delivery: candidato 10 s.
- Reconciliador: mantener 5 min en GCP (no reducir; es rescate).

Estas propuestas requieren aprobación explícita (W4.2) y no se aplicaron en W4.0.

## 4. Distribución y progreso multi-tenant

- Reconciliador multi-tenant: 3 tenants × 150 eventos = 450; 60 ciclos, 1 capped por `maxPerType=250`; 450 intentos/efectos; 0 pendientes; 0 duplicados observados.
- Sesgo por `id`: tenant A 339 ms, B 402 ms, C 1.440 ms (primer dispatch desde siembra). No se declara fairidad estricta por tenant (riesgo residual documentado).
- Aislamiento multi-tenant preservado (ALS + `runWithTenant`/`runAsSystem`).

## 5. Estados durables y retención (W4.0-I)

### 5.1 Cuota WhatsApp (W2-B6)

- Dimensiones: `line` (phoneNumberId), `tenant_line` (tenantId:phoneNumberId), `recipient` (recipient phone).
- Límites: por tasa configurable (`WHATSAPP_LINE_RATE_PER_SECOND` default 5, `WHATSAPP_TENANT_LINE_RATE_PER_SECOND` default max(1, line/2), `WHATSAPP_RECIPIENT_RATE_PER_SECOND` default 10). Capacidades enteras (`ceil`).
- Token bucket con refill continuo; reserva (`reserved`), consumo (`consumed`), incertidumbre (`uncertain`), liberación pre-efecto (`released_pre_effect`).
- Operaciones que participan: envío de salida (outbox), campaña, bulk (vía outbox). Operaciones clasificadas separadamente: plantillas, media (descarga/upload) no consumen esta cuota de envío.
- Límites cuenta/portfolio de Meta: **no implementados** (solo por línea/tenant-línea/destinatario). No se presentan límites oficiales de Meta sin verificación de documentación vigente.

### 5.2 Rate limit counters (IP/scope)

- Tabla `rate_limit_counters (scope, bucket_key, window_start)` PK; índice `(scope, window_start)`.
- Ventana fija; upsert atómico; sin purga periódica implementada (`prune()` existe pero no se programa). Riesgo de crecimiento ilimitado si no se programa.
- `prune(scope, olderThanHours=24)` sin lotes ni lease; puede bloquear si la tabla crece mucho.

### 5.3 Retención y estados terminales

- Reservas `uncertain` se preservan (no se purgan) por auditoría/recuperabilidad.
- `whatsapp_rate_buckets` y `whatsapp_send_reservations` crecen con el tráfico; sin política de purga versionada para reservas terminales.
- Propuestas de limpieza deben preservar evidencia durable, recuperabilidad, incertidumbre y auditoría. No se purgó nada en W4.0.

## 6. Seguridad y control de variables (W4.0-J)

Verificado en los escenarios de carga:
- Efectos simulados: 450/450 en multi-tenant; 3/3 en media.
- Efectos duplicados: 0 observados.
- Claims exitosos/perdidos: reconciliador con claims vencidos recuperados (media stale claim → stored).
- Retries: backoff respetado (inbox/outbox).
- Estados inciertos: preservados (media `uncertain` no reenviado automáticamente).
- Progreso por tenant: registrado (dispatched por tenant).
- Trabajo restante: 0 pendientes en multi-tenant.
- Recuperación exitosa: stale claim recuperado en 28 ms.

Garantías no desactivadas: fencing, claims, leases, ownership, ALS/aislamiento multi-tenant, Prisma fail-closed, incertidumbre durable, admission control, shutdown, cuota WhatsApp, adaptadores por ID, persistencia/despacho post-commit, reconciliación durable, seguridad IA, protección de artefactos.