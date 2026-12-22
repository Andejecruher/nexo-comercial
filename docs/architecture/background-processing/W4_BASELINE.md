# W4_BASELINE.md — Línea base de rendimiento W4.0 (reposo)

**Estado:** W4.0 en ejecución local/versionado (fase de medición; sin cambios funcionales).  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.  
**Fecha de medición:** 2026-12-22.

## 1. Laboratorio (W4.0-A)

| Parámetro | Valor |
|---|---|
| Identidad | `nexo-w40-7c2b-lab` (proyecto Compose-equivalente manual, redes/volúmenes propios) |
| PostgreSQL | 16 (`postgres:16`), `127.0.0.1:25440`, DB `nexo_w40_bench`, usuario `nexo_w40` |
| Pub/Sub | emulador `gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators`, `127.0.0.1:28690`, proyecto `nexo-w40-7c2b` |
| Node.js | v24.22.3 |
| Prisma | 5.22.0 |
| Docker | 29.10.2 |
| CPU | 16 núcleos |
| Memoria | 13 GiB total (~6.6 GiB disponibles) |
| PostgreSQL config | `max_connections=100`, `shared_buffers=128MB`, `work_mem=4MB`, `effective_cache_size=4GB`, `shared_preload_libraries=pg_stat_statements`, `pg_stat_statements.track=all` |
| Extensiones lab | `pg_stat_statements` (solo laboratorio, no proyecto) |
| Credenciales | sintéticas (ver `/tmp/opencode/w40lab/env.sh`) |
| Stack habitual | no modificado (`nexo-comercial-dev-*` intacto) |

El laboratorio fue retirado al cierre (ver sección 8). No se realizaron llamadas a proveedores reales ni a GCP.

## 2. Configuración efectiva del benchmark

- `WORKERS_ENABLED=true`, `DISABLE_INTERNAL_POLLING=false`, `BACKGROUND_EXECUTION_BACKEND=polling`.
- `INBOX_POLL_INTERVAL_MS=2000`, `OUTBOX_POLL_INTERVAL_MS=1000`, `REALTIME_RELAY_INTERVAL_MS=250`, `REALTIME_DURABLE_ENABLED=true`.
- `INBOX_POLLING_ENABLED=true`, `OUTBOX_POLLING_ENABLED=true`, `WS_ENABLED=false`.
- `NODE_OPTIONS=--require /tmp/opencode/w2b0/lab-isolate.js --experimental-vm-modules` (evita inyección de `backend/.env`).
- Warmup 8 s, ventana efectiva 60 s, 3 repeticiones por escenario.
- Métricas: delta de `pg_stat_statements` por `queryid` (`calls`, `total_exec_time`), RSS y ticks de CPU vía `/proc`.

## 3. Escenarios (W4.0-C)

### 3.1 Worker autónomo (relay embebido activo por defecto)

| Rep | Total SQL/min | Realtime SQL/min | `totalExecMs` | RSS worker antes→después (KiB) | CPU ticks Δ |
|---:|---:|---:|---:|---:|---:|
| r1 | 785 | 120 | 9.89 | 208.160 → 209.728 | 72 |
| r2 | 783 | 120 | 10.25 | 210.760 → 212.312 | 74 |
| r3 | 783 | 120 | 9.83 | 208.376 → 209.940 | 75 |
| **Mediana** | **783** | **120** | **9.89** | ~209.000 | 74 |

### 3.2 Worker + relay dedicado, relay embebido activo (diagnóstico)

| Rep | Total SQL/min | Realtime SQL/min | `totalExecMs` | RSS worker (KiB) | RSS relay (KiB) | CPU ticks Δ (worker/relay) |
|---:|---:|---:|---:|---:|---:|---:|
| r1 | 1.267 | 598 | 20.89 | 209.604 → 210.952 | 156.000 → 160.604 | 72 / 60 |
| r2 | 1.263 | 598 | 20.47 | 209.072 → 210.328 | 149.624 → 153.240 | 77 / 54 |
| r3 | 1.270 | 596 | 20.70 | 208.716 → 210.020 | 156.064 → 160.852 | 76 / 60 |
| **Mediana** | **1.267** | **598** | **20.70** | ~209.500 | ~156.000 | 76 / 60 |

### 3.3 Worker + relay dedicado, relay embebido desactivado (topología Docker dev/QA/prod)

| Rep | Total SQL/min | Realtime SQL/min | `totalExecMs` | RSS worker (KiB) | RSS relay (KiB) | CPU ticks Δ (worker/relay) |
|---:|---:|---:|---:|---:|---:|---:|
| r1 | 1.142 | 476 | 17.98 | 208.296 → 209.464 | 156.084 → 161.288 | 68 / 61 |
| r2 | 1.143 | 478 | 17.44 | 208.104 → 209.608 | 148.692 → 152.512 | 65 / 51 |
| r3 | 1.143 | 478 | 18.30 | 209.216 → 210.324 | 155.948 → 161.244 | 66 / 61 |
| **Mediana** | **1.143** | **478** | **17.98** | ~208.500 | ~156.000 | 66 / 61 |

### 3.4 Reconciliador

| Escenario | SQL/min | `totalExecMs` | Ciclos | Efectos | Pendientes | Startup (ms) | RSS (KiB) | CPU ticks Δ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Reconciliador vacío | 564 | 8.52 | 60 | 0 | 0 | 166 | 98.380 → 112.784 | 60 |
| Reconciliador multi-tenant (450 eventos, 3 tenants) | 1.921 | 127.20 | 60 (1 capped) | 450 | 0 | 175 | 100.568 → 118.864 | 89 |

Latencia de dispatch multi-tenant (desde siembra): tenant A 339 ms, tenant B 402 ms, tenant C 1.440 ms (sesgo por orden de `id`; documentado en W3).

### 3.5 Media (señal inmediata + recuperación)

| Métrica | Valor |
|---|---:|
| SQL total | 37 (en 54 ms de ventana) |
| Tiempo acumulado SQL | 1.73 ms |
| Señal inmediata | `processed` en 33 ms |
| Duplicado concurrente | `noop` en 3 ms |
| Recuperación por reconciliador | 28 ms |
| Adjuntos almacenados | 3 / 3 |
| Startup | 293 ms |
| RSS | 120.880 → 124.888 KiB |

## 4. Comparación con W3.5

| Referencia | Worker solo SQL/min | Worker+relay embebido SQL/min | Worker+relay desactivado SQL/min | Reconciliador vacío SQL/min | Multi-tenant SQL/min |
|---|---:|---:|---:|---:|---:|
| W3.5 (mediana) | 782 | 1.266 | 1.146 | 581 | 1.921 |
| **W4.0 (mediana)** | **783** | **1.267** | **1.143** | **564** | **1.921** |
| Δ | +1 (0,1 %) | +1 (0,1 %) | −3 (−0,3 %) | −17 (−2,9 %) | 0 |

Las diferencias son del orden del ruido de laboratorio (≤3 %). No se declara mejora ni regresión. La leve reducción del reconciliador vacío (564 vs 581) se atribuye a variación de arranque/condiciones y no a cambio funcional (no se modificó código). Variables controladas: mismas migraciones (68), mismo backend compilado, mismos intervalos y lotes.

## 5. Estabilidad de las repeticiones

Rangos observados: worker solo 783–785 (0,3 %), embebido 1.263–1.270 (0,6 %), desactivado 1.142–1.143 (0,1 %). Por la baja variación no se añadió una corrida de duración extendida (W4.0-C lo permite cuando hay variaciones importantes).

## 6. Limitaciones de comparabilidad

- Tablas de trabajo vacías en el benchmark principal (salvo backlog sintético del reconciliador).
- Sin latencia de proveedores reales ni coste de renovaciones/paginación bajo carga masiva.
- CPU/RSS son observaciones de proceso, no dimensionamiento de Cloud SQL/Cloud Run.
- Sin GCP real; no se declaran p50/p95/p99 de producción ni SLA.
- El benchmark no justifica cambios de frecuencias globales de polling. Las frecuencias y límites existentes se mantuvieron.