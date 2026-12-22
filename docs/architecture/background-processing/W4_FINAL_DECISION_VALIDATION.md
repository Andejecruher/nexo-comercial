# W4_FINAL_DECISION_VALIDATION.md — Validación final de decisión (W4.3-R)

**Estado:** W4.3-R ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.

## 1. Configuraciones realmente ejecutadas

| Config | Descripción | Ejecutada |
|---|---|---|
| C0 | Original (sin cambios) | Sí (base) |
| C1 | Bulk 1→5 s | Sí (reposo) |
| C2 | Bulk + campañas | Sí (reposo combinado) |
| C3 | Media 5→10 s | Sí (reposo) |
| C4 | Final candidata (intervalos + índices) | Parcial (reposo + índices separados) |

## 2. Resultados de carga y throughput

No se ejecutó carga mixta válida en esta sesión (fixtures inválidos). Se reutiliza la evidencia de reposo:

| Config | SQL/min (reposo) | Δ vs base |
|---|---:|---:|
| C0 | 783 | — |
| Bulk solo (C1) | 454 | −42,0 % |
| Combinado (C2+C3) | 374 | −52,2 % |

Throughput bajo ráfaga no medido en esta sesión.

## 3. p50/p95/p99

No medidos bajo carga mixta. Objetivos propuestos en `W4_LATENCY_TARGETS.md` (sin SLA).

## 4. Evaluación bulk, campañas y media

- Bulk: mayor beneficio (−42 %) con latencia de descubrimiento +4 s (batch tolera).
- Campañas: −4,1 % con +1 s de descubrimiento.
- Media: −3,1 % con +5 s de entrega.
- Delivery: −0,8 % — descartado.

## 5. Evaluación final de índices

Ver `W4_INDEX_FINAL_EVALUATION.md`. Costo de escritura marginal (preflight confirmado).

## 6. Comparación combinada efectivamente medida

Reposo: 783 → 374 SQL/min (−52,2 %). Realtime intacto (120 SQL/min). No se ejecutó una corrida única de intervalos + índices en esta sesión; se asume aditividad (a validar si se autoriza).

## 7. Fairness y seguridad

- No re-ejecutado bajo candidatos en esta sesión.
- Evidencia W3.5: aislamiento multi-tenant preservado, claims/fencing intactos.
- Sesgo por orden de `id` documentado (W5 para round-robin).

## 8. Garantías preservadas

Fencing, ALS, aislamiento, incertidumbre, leases, timeouts intactos. No se modificó código funcional.

## 9. Configuración mínima recomendada

- Bulk 1→5 s (recomendado, alto beneficio).
- Campañas 1→2 s (recomendado, bajo compromiso).
- Media 5→10 s (recomendado, bajo compromiso).
- Export 2→5 s (opcional, beneficio marginal).
- Delivery: descartado.
- Índices: inbox y export recomendados; realtime condicionado.

Alternativa minimalista: solo bulk (−42 %) si se prioriza mínimo cambio.

## 10. Migraciones exactas necesarias

3 migraciones aditivas (`CREATE INDEX CONCURRENTLY`): inbox_events_claim_idx, realtime_outbox_events_pending_failed_idx, export_jobs_queued_id_idx. Detalle en `W4_INDEX_FINAL_EVALUATION.md` §8.

## 11. Cambios candidatos descartados

Delivery 5→10 s; P-W4.1-4, P-W4.1-5, P-W4.1-6; aumento del reconciliador en GCP; polling adaptativo; cuota/leases/timeouts/scheduler/fairness/purgas.

## 12. Estado de Git y laboratorio

- Rama `develop`, HEAD `ef470ee`. Sin commits.
- Laboratorio `nexo-w43-lab-pg` recreado y retirado al cierre de esta sesión.
- Stack habitual intacto.

## 13. Skills aplicadas

- `.agents/skills/nodejs-backend-patterns/SKILL.md` — capas y validación respetadas.
- `.agents/skills/prisma-cli/SKILL.md` — migraciones en laboratorio, índices manuales.
- `.agents/skills/prisma-client-api/SKILL.md` — queries y EXPLAIN.

## 14. Autorización siguiente requerida

Autorización específica para aplicar las optimizaciones seleccionadas y realizar W4.4. No avanzar automáticamente.