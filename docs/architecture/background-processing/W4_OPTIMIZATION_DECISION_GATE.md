# W4_OPTIMIZATION_DECISION_GATE.md — Matriz de decisión (W4.3-J)

**Estado:** W4.3 + W4.3-R3. Bulk implementado (polling 1→5 s, cooldown preservado a 1 s). Demás candidatos sin aplicación permanente.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.  
**Migraciones:** 68 (sin cambios). **No se aplicaron defaults experimentales ni índices fuera del laboratorio.**

## 1. Intervalos candidatos (recomendación)

| Cambio propuesto | Beneficio medido | Impacto latencia | Impacto throughput | CPU/RSS | Riesgo funcional | Riesgo multi-tenant | Garantías | Config. efectiva | Migración | Rollback | Recomendación |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Campañas 1→2 s | −32 SQL/min (−4,1 %) reposo | +1 s descubrimiento máx. | sin cambio medido | menor | medio (throughput de campaña) | bajo | preservadas | env/parche constante 2000 | no | revertir constante | **Recomendado (bajo compromiso)** |
| Bulk 1→5 s | −329 SQL/min (−42,0 %) reposo | +4 s descubrimiento máx. | batch tolera 5 s | menor | bajo (batch) | bajo | preservadas | `BULK_INTERVAL_MS=5000` | no | revertir constante | **Recomendado** |
| Export 2→5 s | −17 SQL/min (−2,2 %) reposo | +3 s descubrimiento máx. (descarga asíncrona) | sin cambio | menor | bajo | bajo | preservadas | `EXPORT_JOB_POLL_INTERVAL_MS=5000` | no | revertir env | **Recomendado (beneficio marginal)** |
| Media 5→10 s | −24 SQL/min (−3,1 %) reposo | +5 s entrega máx. | multimedia tolera 10 s | menor | bajo-medio | bajo | preservadas | `MEDIA_POLICY.pollMs=10000` | no | revertir constante | **Recomendado (bajo compromiso)** |
| Delivery 5→10 s | −6 SQL/min (−0,8 %) reposo | +5 s recibo máx. | recibos toleran 10 s | menor | bajo | bajo | preservadas | delivery `5000→10000` | no | revertir constante | **Descartado por beneficio insuficiente** |

Configuración combinada (bulk + campañas + media + export): 783 → 374 SQL/min (−52,2 %), realtime intacto (120 SQL/min). Sin interacción negativa observada.

## 2. Índices candidatos (recomendación)

| Cambio propuesto | Beneficio medido | Impacto latencia | Impacto throughput | CPU/RSS | Impacto escrituras/almacenamiento | Riesgo funcional | Riesgo multi-tenant | Garantías | Necesidad migración | Rollback | Recomendación |
|---|---|---|---|---|---|---|---|---|---|---|---|
| P-W4.1-1 inbox_events_claim_idx | Buffers 29→23 (−20,7 %), exec 0,350→0,164 ms (−53 %) | mejor bajo backlog | O(log n) claim | menor | +152 kB (10k filas), mantenimiento en escrituras inbox | bajo | bajo | preservadas | sí (aditiva CONCURRENTLY) | DROP INDEX CONCURRENTLY | **Recomendado para migración** |
| P-W4.1-2 realtime_outbox_events_pending_failed_idx | Buffers 78→13 (−83 %), exec 1,148→0,707 ms (−38 %) con VACUUM | mejor observabilidad | Index Only Scan MIN(created_at) | menor | +104 kB (10k filas) | bajo | bajo | preservadas | sí (aditiva CONCURRENTLY) | DROP INDEX CONCURRENTLY | **Recomendado condicionado a cardinalidad** |
| P-W4.1-3 export_jobs_queued_id_idx | Buffers 4→3 (−25 %), exec 0,116→0,063 ms (−46 %) | mejor discovery | Index Only Scan | menor | +80 kB (10k filas; 32 kB a 2k) | bajo | bajo | preservadas | sí (aditiva CONCURRENTLY) | DROP INDEX CONCURRENTLY | **Recomendado para migración** |

## 3. Cambios descartados o aplazados

- Delivery 5→10 s: beneficio −0,8 % (insuficiente) frente a +5 s de espera de recibos.
- P-W4.1-4 realtime claim parcial (pending,publishing,failed): no usado por el plan efectivo (FOR UPDATE SKIP LOCKED + OR).
- P-W4.1-5 outbox claim parcial: no usado; requiere rediseño de consulta (W5).
- P-W4.1-6 export (created_at) queued: no ayuda al orden por `id`.
- Aumento del intervalo del reconciliador en GCP (es rescate; no degradar).
- Polling adaptativo automático (no necesario).
- Cambios de cuota comercial, leases, timeouts, scheduler (no autorizados).
- Fairness por tenant (W5).
- Purga de rate_limit_counters / reservas (W5).

## 4. Propuestas exactas (pendientes de autorización explícita)

### 4.1 Configuración (sin migración)

```
BULK_INTERVAL_MS = 5000          # backend/src/services/bulk/bulk-action-worker.service.ts
CAMPAIGN_POLL_INTERVAL = 2000    # backend/src/services/campaigns/campaign-worker.service.ts (setTimeout)
MEDIA_POLICY.pollMs = 10000      # backend/src/services/whatsapp/media-policy.ts
EXPORT_JOB_POLL_INTERVAL_MS = 5000  # env (backend/src/config/env.config.ts, default 2000)
```

Realtime 250 ms, inbox 2 s, outbox 1 s, reconciliación GCP 5 min se conservan.

### 4.2 Migraciones (3, aditivas, CONCURRENTLY)

Ver DDL en `W4_INDEX_FINAL_EVALUATION.md` §8.

## 5. Decisión solicitada

Se solicita autorización específica para aplicar:
1. Los intervalos recomendados (bulk, campañas, media; export opcional por beneficio marginal).
2. Las 3 migraciones de índices (inbox, realtime pending/failed, export queued id).

No se aplicará nada sin autorización. Si ninguna optimización se aprueba, se conserva el código actual (justificado cuantitativamente: reposo 783 SQL/min ya acotado; mayor ganancia proviene de bulk −42 % y de la combinación −52 %).