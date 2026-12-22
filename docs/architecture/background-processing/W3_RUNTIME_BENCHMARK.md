# W3_RUNTIME_BENCHMARK.md — Benchmark de runtime (W3.5-I)

**Estado:** W3.5 COMPLETADO en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb`
**Fecha:** 2026-12-22.

## 1. Alcance y entorno

Benchmark comparativo de runtime con procesos reales, PostgreSQL 16 aislado y variables sintéticas. No se usó tráfico real ni infraestructura GCP real. Evidencia cruda (no versionada): `/tmp/opencode/w35lab/reports/w35-all.json`, `/tmp/opencode/w35lab/reports/w35-extra-all.json`, `/tmp/opencode/w35lab/logs/*`; arneses `/tmp/opencode/w35lab/bench-extra.js` y el arnés principal de W3.5-I.

- PostgreSQL 16: `nexo-w35-9f3a-lab-postgres-1`, `127.0.0.1:25432`; base `nexo_w35_bench` migrada con 68 migraciones, tablas de trabajo vacías para el benchmark principal.
- Emulador Pub/Sub aislado: `nexo-w35-9f3a-lab-pubsub-emulator-1`, `127.0.0.1:28680`.
- Procesos: `backend/dist/worker.js` y `backend/dist/realtime-relay.js`; Node `v24.22.3` en host; `NODE_OPTIONS=--require /tmp/opencode/w2b0/lab-isolate.js --experimental-vm-modules`. El hook evita que Prisma inyecte `backend/.env`.
- Métricas: delta de sentencias por `queryid` en `pg_stat_statements` durante la ventana, `total_exec_time`, RSS de `/proc/<pid>/status` y `utime+stime` de `/proc/<pid>/stat` antes/después. Los datos de tiempo SQL no incluyen ida y vuelta a la base.
- Los números corresponden a un laboratorio de tablas vacías (salvo el backlog sintético de la matriz extra) y no son extrapolables a producción, Cloud SQL ni latencias de proveedores reales.

## 2. W3.5-I · Benchmark principal (3 escenarios × 3 repeticiones × 60 s)

Cada escenario se ejecutó tres veces completas. La tabla muestra la mediana y el rango observados; la duración registrada fue ~60 s por repetición.

| Escenario | Procesos | Realtime SQL/min mediana (rango) | Total SQL/min mediana (rango) | `totalExecMs` mediana (rango) |
|---|---:|---:|---:|---:|
| Solo worker (relay embebido activo por default) | 1 | **120** (120–120) | **782** (782–784) | **18,87** (18,87–19,71) |
| Worker + relay dedicado, relay embebido activo (diagnóstico) | 2 | **600** (600–600) | **1.266** (1.266–1.267) | **29,39** (29,22–30,02) |
| Worker + relay dedicado, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | 2 | **480** (478–480) | **1.146** (1.145–1.146) | **27,30** (26,43–28,01) |

Detalle por repetición:

| Escenario | Rep | Total SQL/min | Realtime SQL/min | `totalExecMs` | RSS worker antes → después (KiB) | `cpuTicksDelta` worker |
|---|---:|---:|---:|---:|---:|---:|
| worker-only | 1 | 782 | 120 | 18,869 | 207.484 → 208.532 | 65 |
| worker-only | 2 | 782 | 120 | 18,881 | 207.856 → 209.456 | 64 |
| worker-only | 3 | 784 | 120 | 19,707 | 207.260 → 208.772 | 63 |
| worker-relay-embedded | 1 | 1.266 | 600 | 29,391 | 207.944 → 209.160 | 66 |
| worker-relay-embedded | 2 | 1.266 | 600 | 30,016 | 208.472 → 209.612 | 64 |
| worker-relay-embedded | 3 | 1.267 | 600 | 29,221 | 208.416 → 209.608 | 62 |
| worker-relay-disabled | 1 | 1.146 | 480 | 27,300 | 207.864 → 209.040 | 57 |
| worker-relay-disabled | 2 | 1.146 | 480 | 26,431 | 207.976 → 209.136 | 57 |
| worker-relay-disabled | 3 | 1.145 | 478 | 28,010 | 207.848 → 208.988 | 62 |

Lectura: el worker autónomo mantiene ~120 SQL/min de realtime (relay embebido); con relay dedicado y embebido desactivado, el realtime baja a ~480 SQL/min y el total a ~1.146 SQL/min, coherente con un único escáner continuo. La configuración con ambos escáneres activos (~600 realtime) se incluye solo como diagnóstico de la topología.

### Comparación con líneas base históricas

| Referencia | Realtime SQL/min | Total SQL/min | Nota |
|---|---:|---:|---|
| W0 · worker solo | 122 | 889 | Línea base histórica |
| W0 · worker + relay | 601 | 1.368 | Línea base histórica |
| W2-B1 · worker solo | 120 | 879 | Mediana de laboratorio W2 |
| W2-B1 · worker + relay, embebido activo | 602 | 1.365 | Diagnóstico |
| W2-B1 · worker + relay, embebido desactivado | 480 | 1.243 | Configuración Docker corregida |
| W2-B4-R6 (referencia) | — | 1.233 | Línea base previa documentada |
| **W3.5 · worker solo** | **120** | **782** | Mediana de esta corrida |
| **W3.5 · worker + relay, embebido activo** | **600** | **1.266** | Diagnóstico |
| **W3.5 · worker + relay, embebido desactivado** | **480** | **1.146** | Mediana de esta corrida |

La diferencia frente a las referencias W2 no se declara como mejora ni como optimización. Tampoco se atribuye a una regresión nueva de W3.5: las corridas no son estrictamente equivalentes en forma de consulta/fencing previo y condiciones del laboratorio. El objetivo de esta medición fue verificar que la topología efectiva conserva un solo dueño de escaneo y que no se introduce duplicación masiva de SQL.

## 3. Matriz extra de reconciliación y media

Corridas reales adicionales de 60 s (reconciliador) y una corrida corta de señal inmediata + recuperación (media), con las mismas condiciones de laboratorio aislado.

| Escenario | SQL/min | `totalExecMs` | Ciclos / efectos | Latencia de ciclo mediana / máx | Startup / connect / shutdown | RSS antes → después (KiB) | `cpuTicksDelta` |
|---|---:|---:|---|---:|---|---:|---:|
| Reconciliador con backlog vacío | 581 (580,7/min) | 22,21 | 61 ciclos / 0 efectos / 0 pendientes | 4 ms / 30 ms | 152 / 32 / 24 ms; código 0 | 98.380 → 112.784 | 60 |
| Reconciliador con backlog multi-tenant (450 eventos: 150 A/B/C) | 1.921 (1.920,9/min) | 141,45 | 60 ciclos / 1 ciclo capped / 450 intentos / 450 efectos / 0 pendientes | 5 ms / 101 ms | 165 / 34 / 27 ms; código 0 | 100.568 → 118.864 | 89 |
| Media: señal inmediata + recuperación por reconciliador | 37 SQL en 54 ms de ventana | 1,38 | 3 adjuntos almacenados; 2 pendientes recuperados; 1 claim vencido recuperado | Inmediata 31 ms (`processed`); duplicada 2 ms (`noop`); recuperación 19 ms | 245 / 34 / 23 ms; código 0 | 120.880 → 124.888 | 2 |

Detalle de latencia multi-tenant: primer dispatch relativo al inicio A 28 ms, B 82 ms, C 1.122 ms (desde la siembra: 287/341/1.381 ms). El orden por `id` entero produce sesgo visible a favor de los tenants con IDs bajos; no se declara fairidad estricta por tenant. El límite `maxPerType` acota el trabajo por ejecución y la idempotencia/claims evitan duplicar efectos. Ver `W3_CONCURRENCY_VALIDATION.md`.

## 4. Límites de interpretación

- Tablas de trabajo vacías en el benchmark principal: no representa tráfico real, campañas activas, bulk masivo, latencia de proveedores ni coste de renovaciones/paginación bajo carga.
- Las métricas de CPU y RSS son observaciones de proceso, no picos ni dimensionamiento de Cloud SQL/Cloud Run.
- No se ejecutó benchmark en GCP real ni con proveedores reales; no se declaran p50/p95/p99 de producción ni SLA.
- El benchmark no justifica cambios de frecuencias globales de polling. Las frecuencias y límites existentes se mantuvieron.
- La anomalía de apagado del relay con Pub/Sub caído y la respuesta 500 del duplicado concurrente se documentan en `W3_CONCURRENCY_VALIDATION.md` y `W3_RUNTIME_VALIDATION.md`; no se ocultan como si el runtime fuese perfecto.

## 5. Conclusión

**W3.5-I: COMPLETADO** en alcance local/versionado. El benchmark confirma la topología de escaneo realtime y mide el coste del reconciliador y de la recuperación de media con procesos reales y PostgreSQL aislado. No se declara producción lista ni mejora de rendimiento no demostrada.
