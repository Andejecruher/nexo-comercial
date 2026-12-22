# W4_LATENCY_TARGETS.md — Objetivos de latencia por responsabilidad (W4.2)

**Estado:** W4.2 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.

## 1. Propósito

Proponer objetivos locales de latencia por responsabilidad, basados en mediciones W4.0/W3.5, sin declarar SLA de producción ni adoptar degradaciones visibles sin aprobación.

## 2. Objetivos propuestos

| Responsabilidad | Objetivo de descubrimiento | Objetivo de efecto confirmado | Base de medición | Nota |
|---|---|---|---|---|
| Realtime relay | ≤ 250 ms (ciclo) | ≤ 1 s (publicación) | W4.0: señal inmediata 33 ms | Conservar; no degradar |
| Inbox | ≤ 2 s (descubrimiento) | ≤ 5 s (respuesta usuario) | W4.0: media 33 ms; multi-tenant 339–1.440 ms | Conservar |
| Outbox | ≤ 1 s | ≤ 3 s (envío) | W4.0: envío observable | Conservar |
| Campañas | ≤ 2 s (candidato) | ≤ 10 s por lote | W4.0: 9,14 ms/540 calls | Pendiente autorización |
| Bulk | ≤ 5 s (candidato) | ≤ 1 min por lote | W4.0: 8,02 ms/532 calls | Pendiente autorización |
| Export | ≤ 5 s (candidato) | ≤ 30 s (archivo) | W4.0: 6,45 ms/270 calls | Pendiente autorización |
| Media | ≤ 10 s (candidato) | ≤ 30 s (entrega) | W4.0: 1,18 ms/108 calls | Pendiente autorización |
| Delivery status | ≤ 10 s (candidato) | ≤ 30 s (recibo) | W4.0: 1,26 ms/108 calls | Pendiente autorización |
| Reconciliador (GCP) | 5 min (rescate) | n/a | W4.0: ciclo 4–5 ms | Conservar (es rescate) |

## 3. Métricas de soporte

Para cada responsabilidad se mide: SQL/min, consultas/ciclo, CPU, RSS, latencia de descubrimiento (p50/p95/p99 cuando ≥60 muestras), latencia total, throughput, aging del backlog, recuperación de señales perdidas, progreso por tenant.

## 4. Restricciones

- No se declaran SLA de producción.
- No se adoptan degradaciones visibles sin aprobación.
- Los objetivos numéricos de producto requieren aprobación cuando impliquen espera adicional para el usuario.
- Percentiles con muestras insuficientes no se presentan como representativos.

## 5. Resultados W4.3 (reposo)

Medidos en laboratorio aislado (3 rep × 60 s). No se declaran SLA. El efecto de los intervalos sobre la latencia de descubrimiento es el aumento del peor caso al nuevo intervalo.

| Responsabilidad | Intervalo nuevo | SQL/min Δ | Impacto latencia de descubrimiento |
|---|---:|---:|---|
| Campañas | 2 s | −4,1 % | +1 s máx. |
| Bulk | 5 s | −42,0 % | +4 s máx. (batch) |
| Export | 5 s | −2,2 % | +3 s máx. (asíncrono) |
| Media | 10 s | −3,1 % | +5 s máx. |
| Delivery | 10 s | −0,8 % | +5 s máx. (descartado) |

Combinado: 783 → 374 SQL/min (−52,2 %). Realtime 250 ms, inbox 2 s, outbox 1 s conservados.