# Línea base de rendimiento · W0, W1.1 y W2-B0/B1

**En reposo se midieron 1.368 sentencias PostgreSQL en aproximadamente 61 s con un worker y un relay dedicado.** De ellas, 601 correspondieron al claim/medición de backlog realtime y 360 a bulk. Son datos de laboratorio sobre tablas de trabajo vacías, no una extrapolación de tráfico, coste ni latencia en producción.

**W4.1:** sin cambios funcionales ni índices aplicados al repositorio. La línea base W4.0 sigue vigente. Los índices candidatos (inbox claim, realtime pending/failed COUNT, export queued-id) se evaluaron en PostgreSQL desechable y se retiraron; sus beneficios no se contabilizan como entregados. Ver `W4_INDEX_EXPERIMENTS.md`.

**W2-B0/B1 (ver §2 y §3):** con etiquetas explícitas de flags se confirmó que el worker embebido escanea ~120 SQL realtime/min, el relay dedicado ~480/min y ambos juntos ~600/min. En la configuración Docker corregida (worker con `REALTIME_EMBEDDED_RELAY_ENABLED=false` + relay dedicado único) la línea base queda alineada con un solo escáner. El benchmark sigue siendo de tablas vacías, 60 s, 3 repeticiones y no mide tráfico real.

## Medición observada

Commit y preparación en [TESTING](TESTING.md). Dos ventanas independientes, con `REALTIME_DURABLE_ENABLED=true`, polling por defecto, batching desactivado y base `idle` recién migrada sin carga. El primer escenario ejecutó `src/worker.ts` con `ts-node` (pool por defecto); el segundo ejecutó `dist/worker.js` y `dist/realtime-relay.js`, pool configurado 2 por rol. Ambos cargaron valores sintéticos del setup mediante `ts-node/register/transpile-only`. El primer escenario compartió máquina con verificaciones backend. No comparar estas muestras como un antes/después de optimización.

| Sentencias completadas (delta por `queryid`) | Solo worker · 05:00:13–05:01:14 UTC | Worker + relay · 05:01:43–05:02:44 UTC |
|---|---:|---:|
| Inbox · claim | 30 | 30 |
| Outbox WhatsApp · claim | 61 | 60 |
| Campañas · buscar elegibles | 61 | 60 |
| Bulk · lock, expiración, count, último claim, selección y update | 360 | 360 |
| Exports · siguiente job | 30 | 30 |
| Media · dos updates de recuperación y selección | 36 | 36 |
| Delivery · selección de recibos | 12 | 12 |
| Realtime · claim + agregado de edad/count | 122 | 601 |
| BEGIN/COMMIT | 168 | 168 |
| `SELECT $1` sin atribución al dominio | 9 | 11 |
| **Total** | **889** | **1.368** |

| Recurso | Solo worker | Worker + relay |
|---|---|---|
| Tiempo SQL acumulado (`total_exec_time`, no incluye ida y vuelta) | 16,46 ms | 24,74 ms |
| CPU de proceso (ticks usuario+sistema, 100/s) | 1,40 s | Worker 1,25 s + relay 0,83 s |
| RSS inicial → final, KiB | 232.528 → 70.900 | Worker 188.488 → 153.772; relay 152.628 → 126.560 |
| Conexiones a `idle` antes → después, dos instantáneas | 4 → 4 | 4 → 5 |
| stdout + stderr de los procesos | 388 líneas / 56.140 bytes | Worker 388 / 56.140; relay 484 / 71.638 |
| Cola y conectividad | `/ready` 200; SQL ejecutado; ningún evento inyectado | Ambos `/ready` 200, gauges de pendientes en cero; no se generó tráfico a Meta/GCS/IA |

El RSS son instantáneas, no un pico ni el consumo de una imagen de producción. Las conexiones se contaron por base, no por PID; no usar esos números para dimensionar Cloud SQL. Los gauges de realtime ya suprimen valores repetidos hasta un heartbeat (`createRealtimeMetrics`), pero se sigue consultando backlog y `runAsSystem` registra la entrada de contexto en cada tick. Preservar trazabilidad y errores; optimizar frecuencia y consultas, no ocultar eventos de seguridad.

**W1:** no se realizó un benchmark comparativo adicional; la línea base W0 sigue vigente. Las nuevas rutas por ID no añaden escaneo por cada evento, pero bulk por ID sigue usando el tick global con lock y cooldown.

**Estimación distinta de la medición:** a tablas vacías, relay dedicado a 250 ms × dos consultas por ciclo ≈ 8 consultas/s; bulk a un tick/s ≈ 6 sentencias de aplicación/s sin contar BEGIN/COMMIT. Coste con destinatarios, renovaciones, paginación, reproyecciones o proveedores lentos no se deduce de estos números. Mantenimiento horario, cron y ventanas batch no corrieron en la muestra.

## 2. Reconciliación W2-B0 con flags explícitos

Protocolo: rama `develop` en `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`, build `dist/` previo a B1, PostgreSQL 16.16 de laboratorio en contenedor aislado con `pg_stat_statements`, emulador Pub/Sub aislado, base `bench_b0` vacía recién migrada (64 tablas, 0 tenants), Node `v24.22.3` en host, variables sintéticas, `PORT=18010` worker y `PORT=18001` relay. Tres escenarios × 3 repeticiones; dos snapshots de `pg_stat_statements` separados por una ventana solicitada de 60 s (duración real registrada; calentamiento ~6 s). Se restó por `queryid` antes de agrupar. Reporte crudo de laboratorio: `/tmp/opencode/w2b0/reports/b0-all.json` (no versionado).

| Escenario | Procesos | Realtime SQL/min mediana (rango) | Total SQL/min mediana (rango) | Tiempo SQL total mediana (rango) | Tiempo SQL realtime mediana (rango) |
|---|---:|---:|---:|---:|---:|
| Solo worker autónomo (embebido default `true`) | 1 | **120** (120–120) | **878** (877–879) | 41,14 ms (38,38–43,91) | 7,11 ms (6,00–7,31) |
| Worker + relay dedicado, embebido activo | 2 | **600** (576–600) | **1.360** (1.264,5–1.362) | 32,20 ms (29,46–57,68) | 15,06 ms (13,91–28,53) |
| Worker + relay dedicado, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | 2 | **481** (480–482) | **1.243** (1.243–1.266) | 81,84 ms (70,64–142,28) | 28,11 ms (26,02–33,35) |

Categorías estables (medianas B0): bulk 295, transacciones 166, outbox 60, campañas 60, media 36, inbox 30, export 30; `other` 81–85 (r1 de embebido desactivado con 109 por introspección de catálogo Prisma). En "embebido activo", r1 duró 62,4 s (576 realtime, 1.316 total) y las otras dos 60,0 s (600 realtime, 1.360–1.362 total). En "embebido desactivado" las tres duraron 60,0 s.

**Lectura:** 120/min corresponde al timer embebido del worker (≈2 SQL por ciclo de 1 s); ~480/min al relay dedicado (≈2 SQL por ciclo de 250 ms); ~600/min a ambos. Confirma que las 601 SQL realtime de W0 y 602 de W1.1 eran dos escáneres activos, no un dueño único. También confirma que bajar solo el flag del worker deja el relay dedicado como único escáner (~480/min; total ~1.243/min, sin intentar reducción artificial).

## 3. Comparación W0 → W1.1 → W2-B0 → W2-B1

| Revisión / escenario | Config realtime | Realtime SQL/min | Total SQL/min | Nota |
|---|---|---:|---:|---|
| W0 · solo worker | Worker embebido activo (relay dedicado ausente) | 122 | 889 | Línea base histórica; incluido para comparar. |
| W0 · worker + relay | Ambos activos | 601 | 1.368 | Línea base histórica. |
| W1.1 · worker + relay | Ambos activos | 602 | 1.373 | No aplicaba la bandera del worker; confirma doble escáner. |
| W2-B0 · solo worker | Embebido activo | 120 | 878 | Mediana B0; ≈−1,2 % total vs W0 889, dentro de ruido de laboratorio. |
| W2-B0 · worker + relay, embebido activo | Ambos activos | 600 | 1.360 | Mediana B0; ≈−0,6 % total vs W0 1.368. |
| W2-B0 · worker + relay, embebido desactivado | Solo relay dedicado | 481 | 1.243 | Mediana B0; único escáner, ≈−9,1 % total vs W0 1.368 y ≈−9,5 % vs W1.1 1.373. |
| W2-B1 · solo worker | Solo embebido | 120 | 879 | Mediana B1; −1,1 % vs W0 889, dentro de ruido. |
| W2-B1 · worker + relay, embebido activo | Ambos activos (diagnóstico) | 602 | 1.365 | Mediana B1; confirma doble escáner (~600/min). |
| **W2-B1 · worker + relay, embebido desactivado** | **Solo relay dedicado** | **480** | **1.243** | **Mediana B1; configuración Docker corregida; −9,1 % total vs W0 1.368 y −9,5 % vs W1.1 1.373; ≈−20 % realtime.** |

### 3.1 Benchmark post-B1

Mismo protocolo que B0, con el árbol B1 y `dist/` reconstruido (`worker.js` sha256 `ddec08f0…`, `realtime-relay.js` `f73252ee…`), base `bench_b0` vacía (65 migraciones, 0 tenants), 3 escenarios × 3 repeticiones × 60 s (calentamiento ~6 s), variables sintéticas y Node `v24.22.3`. Reporte crudo: `/tmp/opencode/w2b0/reports/b1-all.json`. Los logs confirman `worker.started.realtimeEmbeddedRelayActive=false` con la bandera desactivada, `true` con embebido ausente y `realtime_relay.started` en 18001/250 ms con flags `true/true`.

| Escenario | Procesos | Realtime SQL/min mediana (rango) | Total SQL/min mediana (rango) | Tiempo SQL total mediana (rango) | Tiempo SQL realtime mediana (rango) |
|---|---:|---:|---:|---:|---:|
| Solo worker autónomo (embebido default `true`) | 1 | **120** (120–122) | **879** (877–879) | 55,29 ms (52,53–57,91) | 9,65 ms (8,86–10,58) |
| Worker + relay dedicado, embebido activo (diagnóstico) | 2 | **602** (514,8–604) | **1.365** (1.176,4–1.366) | 87,09 ms (75,41–90,34) | 40,70 ms (32,73–41,19) |
| Worker + relay dedicado, `REALTIME_EMBEDDED_RELAY_ENABLED=false` | 2 | **480** (479–482) | **1.243** (1.239–1.246) | 30,98 ms (30,34–34,29) | 13,09 ms (12,54–13,26) |

Categorías estables B1 (medianas): bulk 295, transacciones 166, outbox 60, campañas 60, media 36, inbox 30, export 30, `other` 80–87. La r1 de “embebido activo” duró 67,5 s (579 realtime, 1.323 totales); r2/r3 duraron 60,0 s (602/604 y 1.366/1.365). En “embebido desactivado” las tres duraron 60,0 s.

**Lectura B1:** la configuración Docker corregida mantiene un solo escáner y estabiliza el total en 1.243/min (realtime 480/min), sin cambios en las categorías de fondo. No hay objetivo artificial de reducción: la diferencia frente a 1.368/1.373 es exactamente el escáner embebido eliminado (~120 SQL/min). Worker autónomo sigue en 879/min (prácticamente igual a W0 889 y B0 878).

## 4. Cómo repetir y comparar en W4

1. Crear el laboratorio de [pruebas](TESTING.md). Crear una **segunda** BD vacía `idle` en ese PostgreSQL desechable, aplicar las mismas migraciones, habilitar `pg_stat_statements` allí (servidor iniciado con `shared_preload_libraries=pg_stat_statements`). No usar la base que están poblando las suites.
2. Con `DATABASE_URL` apuntando a `idle`, emulador privado y `NODE_ENV=test`, ejecutar el worker y relay del build en puertos internos distintos. Usar mismos flags/pools y versión de Node en las dos revisiones. Esperar `/ready` en ambos. Usar una ventana adicional de calentamiento y varias repeticiones (W2-B0/B1: ~6 s de calentamiento, 3 repeticiones de 60 s).
3. Tomar dos snapshots separados 60 s: `queryid,calls,total_exec_time,query` de `pg_stat_statements` filtrado por `dbid` de `idle` y sin consultas a `pg_stat*`. Restar por `queryid` antes de agrupar por tabla/operación. No resetear estadísticas compartidas. En paralelo capturar `/proc/<pid>/status` (VmRSS), `/proc/<pid>/stat` (utime/stime), bytes/líneas de logs y conexiones por base desde otra BD. Guardar métricas agregadas, no payloads.
4. Repetir con tráfico sintético normal, ráfagas, campaña, bulk, media, proveedor lento/no disponible y dos workers. Fijar por corrida mezcla/volumen, tamaño de lote/archivo, tenants, CPU, memoria, pools y retraso del proveedor simulado. Medir entradas, salidas confirmadas, incertidumbre, errores, reintentos, p50/p95/p99 desde commit hasta claim y finalización, backlog máximo y edad más antigua. Comparar la misma mezcla antes/después.
5. Para optimizar SQL, obtener planes reales en copia de prueba con tamaños y distribución conocidos, no en tablas vacías. Priorizar bulk, campañas `needs_review` sin elegibles, agregado realtime, inbox, outbox y media. Aceptar cambios solo si mejoran el coste sin exceder latencias acordadas; no hay SLA numérico aprobado ni reducción del 80 % demostrada en W0.


## W2-B7

Scheduled execution, autenticación de tareas internas y reconciliación durable documentados en `W2_B7_SCHEDULED_EXECUTION_VALIDATION.md`. Configuración versionada añadida en `deploy-infrastructure.sh` y `docs/deploy/deploy-gcp.yml`.

## W3.5

Benchmark de runtime con procesos reales, PostgreSQL 16 aislado y Pub/Sub emulador. Evidencia completa en `W3_RUNTIME_BENCHMARK.md`.

- Principal (3 escenarios × 3 repeticiones × 60 s): worker solo 782 SQL/min mediana; worker + relay con embebido activo 1.266 SQL/min (diagnóstico); worker + relay con embebido desactivado 1.146 SQL/min. Realtime: 120, 600 y 480 SQL/min respectivamente.
- Extra: reconciliador vacío 581 SQL/min (61 ciclos, latencia mediana 4 ms); multi-tenant 1.921 SQL/min (450 intentos/efectos, 0 pendientes); media inmediata 31 ms (`processed`), duplicada 2 ms (`noop`), recuperación 19 ms.
- Comparación con W2: W3.5 worker solo 782 vs W2-B1 879; worker + relay con embebido desactivado 1.146 vs 1.243. No se declara mejora ni regresión nueva; la comparación no es estrictamente equivalente por cambios previos de fencing/forma de consulta.
- Límites: tablas vacías o backlog sintético, sin proveedores reales ni GCP real; no se declaran p50/p95/p99 de producción ni SLA.

## W4.0

Re-medición comparable y reproducible (laboratorio aislado, PostgreSQL 16 + pg_stat_statements, Pub/Sub emulador). Detalle en `W4_BASELINE.md`, `W4_QUERY_COST_ANALYSIS.md`, `W4_WORKLOAD_MATRIX.md`, `W4_OPTIMIZATION_BACKLOG.md`.

- Principal (3 escenarios × 3 repeticiones × 60 s): worker solo 783 SQL/min mediana (783–785); worker + relay con embebido activo 1.267 SQL/min (1.263–1.270, diagnóstico); worker + relay con embebido desactivado 1.143 SQL/min (1.142–1.143). Realtime: 120, 598 y 478 SQL/min respectivamente.
- Extra: reconciliador vacío 564 SQL/min (60 ciclos, 8,52 ms acumulados); multi-tenant 1.921 SQL/min (450 intentos/efectos, 0 pendientes); media inmediata 33 ms (`processed`), duplicada 3 ms (`noop`), recuperación 28 ms.
- Comparación con W3.5: worker solo 783 vs 782 (+0,1 %); embebido 1.267 vs 1.266 (+0,1 %); desactivado 1.143 vs 1.146 (−0,3 %); reconciliador vacío 564 vs 581 (−2,9 %); multi-tenant 1.921 vs 1.921 (0 %). Diferencias dentro del ruido (≤3 %); no se declara mejora ni regresión.
- Atribución: realtime 49,3 % del SQL acumulado, bulk 16,1 %, outbox 8,9 %, campaigns 6,1 %, inbox 4,5 %, export 4,3 %. Consulta más frecuente (realtime discovery, 1.792 calls/9 min) no es la más costosa por ejecución (0,023 ms).
- No se modificaron consultas, intervalos ni cuotas. Índices candidatos documentados sin implementar.

## W4.3

Experimentos de intervalos e índices en laboratorio aislado `nexo-w43-lab`. Detalle en `W4_INTERVAL_EXPERIMENTS.md`, `W4_INDEX_FINAL_EVALUATION.md`, `W4_OPTIMIZATION_DECISION_GATE.md`.

- Intervalos (reposo, 3 rep × 60 s, worker autónomo): base 783 SQL/min. Candidatos: campañas 1→2 s: 751 (−4,1 %); bulk 1→5 s: 454 (−42,0 %); export 2→5 s: 766 (−2,2 %); media 5→10 s: 759 (−3,1 %); delivery 5→10 s: 777 (−0,8 %, descartado). Combinado: 374 (−52,2 %), realtime intacto (120 SQL/min).
- W4.3-R3: bulk polling implementado (1→5 s) con cooldown preservado (1 s). Archivo: `backend/src/services/bulk/bulk-action-worker.service.ts`. Validación: typecheck/test/build OK, 11/11 tests PASS. Ver `W4_BULK_OPTIMIZATION_VALIDATION.md`.
- Índices (10.000 filas, EXPLAIN ANALYZE): inbox claim buffers 29→23, exec 0,350→0,164 ms; realtime COUNT buffers 78→13 (con VACUUM), exec 1,148→0,707 ms; export discovery buffers 4→3, exec 0,116→0,063 ms.
- No se aplicaron cambios permanentes. Realtime/inbox/outbox conservados.
- W5.1-B2: no se implementó optimización de fairness. Comportamiento actual conservado. Referencias W4 (454/818 SQL/min) no reutilizadas como resultados actuales. Ver `W5_FAIRNESS_BENCHMARK.md`.
- W5.2: limpieza de rate_limit_counters implementada (cutoff 24 h, lotes 1000). Owner: worker. Impacto: acotado por lote, sin interferencia con consumo normal. Ver `W5_RATE_LIMIT_MAINTENANCE.md`.

## W6.0

Benchmark definitivo no ejecutado en esta sesión (sin `pg_stat_statements` aislado). Ver `W6_FINAL_PERFORMANCE_BENCHMARK.md`. Referencias históricas W0/W4/W5 conservadas; no se atribuyen al código actual.

## W6.0-R2

Benchmark definitivo ejecutado en laboratorio aislado `nexo-w6r2-lab` (PostgreSQL 16 + `pg_stat_statements`, Pub/Sub emulador, 68 migraciones). Detalle en `W6_FINAL_PERFORMANCE_BENCHMARK.md`.

- B01 Worker autónomo (3 × 60 s): mediana **456 SQL/min** (456, 454, 457), SQL acumulado 41,73/47,12/16,45 ms, realtime 122/120/120 SQL/min, RSS ~161 MB.
- B02 Worker + relay dedicado (3 × 60 s): mediana **814 SQL/min** (820, 813, 814), SQL acumulado 68,90/50,22/25,66 ms, realtime 481/478/478 SQL/min, RSS worker ~161 MB + relay ~128 MB.
- B03 Carga activa (procesador bulk): 3 tenants × 30 items = 90 items, 0 fallos, 0 backlog, 18 ticks, 12,289 s, 7,32 items/s. Latencias (n=91): p50 6,808 s, p95 12,288 s, p99 12,288 s. Autorización diferida ejercitada por item.
- Sin nuevas optimizaciones. Sin cambios de intervalos, cuotas ni índices.
