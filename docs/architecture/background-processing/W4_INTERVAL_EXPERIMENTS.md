# W4_INTERVAL_EXPERIMENTS.md — Experimentos de intervalos (W4.3-C)

**Estado:** W4.3 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68 (sin cambios).  
**Laboratorio:** `nexo-w43-lab` (PostgreSQL 16 `127.0.0.1:25450`, Pub/Sub `127.0.0.1:28700`, proyecto `nexo-w43-7c2b`). Stack habitual no modificado.

## 1. Método

- Código original sin modificar: copia aislada en `/tmp/opencode/w43lab/dist-*` con constantes parcheadas solo en la copia (campañas 1000→2000, bulk `BULK_INTERVAL_MS` 1000→5000, media `pollMs` 5000→10000, delivery 5000→10000). Export vía env `EXPORT_JOB_POLL_INTERVAL_MS`.
- Intervalos mantenidos: realtime 250 ms, inbox 2 s, outbox 1 s, reconciliación GCP 5 min.
- Warmup 8 s, observación 60 s, 3 repeticiones por configuración, escenario worker autónomo (relay embebido activo por defecto, tablas vacías = reposo).
- Métricas: delta `pg_stat_statements` por `queryid`, SQL/min total y realtime, tiempo SQL acumulado, RSS/CPU por proceso.

## 2. Línea base (original)

| Rep | SQL/min total | Realtime SQL/min | Tiempo SQL acum. (ms) |
|---:|---:|---:|---:|
| r1 | 784 | 120 | 28,09 |
| r2 | 784 | 120 | 27,47 |
| r3 | 782 | 120 | 16,44 |
| **Mediana** | **783** | **120** | **27,47** |

## 3. Resultados individuales

| Configuración | Intervalo | Mediana SQL/min | Δ vs base | Tiempo SQL acum. mediana (ms) |
|---|---:|---:|---:|---:|
| Campañas | 1→2 s | 751 | −32 (−4,1 %) | 19,06 |
| Bulk | 1→5 s | 454 | −329 (−42,0 %) | 14,45 |
| Exportaciones | 2→5 s | 766 | −17 (−2,2 %) | 21,33 |
| Media | 5→10 s | 759 | −24 (−3,1 %) | 22,27 |
| Delivery | 5→10 s | 777 | −6 (−0,8 %) | 21,02 |

## 4. Configuración combinada

| Rep | SQL/min total | Realtime SQL/min | Tiempo SQL acum. (ms) | Duración efectiva (s) |
|---:|---:|---:|---:|---:|
| r1 | 374 | 120 | 16,85 | 60,0 |
| r2 | 353,4 | 116 | 9,67 | 62,3 |
| r3 | 376 | 120 | 6,95 | 60,0 |
| **Mediana** | **374** | **120** | **9,67** | 60,0 |

Reducción combinada: 783 → 374 SQL/min (−52,2 %). El realtime se mantiene en 120 SQL/min (sin cambio), por lo que la reducción proviene exclusivamente de las responsabilidades de menor frecuencia.

## 5. Lectura

- Bulk es el candidato de mayor impacto individual (−42 %).
- Campañas, media y delivery aportan reducciones modestas (−0,8 % a −4,1 %).
- Exportaciones aportan −2,2 %.
- Ningún candidato afecta throughput conversacional (realtime/inbox/outbox conservados).
- La configuración combinada es aproximadamente aditiva (suma de reducciones individuales ≈ −52 %), sin interacción negativa observada en reposo.

## 6. Limitaciones

- Mediciones en reposo (tablas vacías). El comportamiento bajo backlog activo se cubre en `W4_MIXED_WORKLOAD_VALIDATION.md`.
- Latencia de descubrimiento no medida en reposo (no hay trabajo). Los candidatos aumentan la espera máxima de descubrimiento a 2/5/5/10/10 s según responsabilidad; el efecto visible para el usuario se documenta en `W4_LATENCY_TARGETS.md`.
- r2 de la combinada duró 62,3 s por jitter de scheduling; se reporta crudo. No se descarta.