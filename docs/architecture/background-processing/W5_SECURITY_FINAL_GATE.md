# W5.3 — Gate de seguridad y preparación de liberación

**Estado:** W5.3-K ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## Clasificación de riesgos

| # | Riesgo | Clasificación |
|---|---|---|
| 1 | Autorización diferida de outbox | Limitación residual local: sin actor durable en `OutboxEvent`; bloqueo por tenant suspendido. No bloqueante técnico W5; requiere autorización para persistir actor. |
| 2 | Autorización por actor en IA | Limitación residual local: IA no persiste actor ni revalida permisos por usuario; bloquea escritura por tenant suspendido. |
| 3 | Suspensión y reactivación | Resuelto (validado con PostgreSQL real). |
| 4 | Fairness bajo llegada continua | Limitación residual local: sesgo temporal por `id`; sin starvation permanente en configuraciones medidas; sin scheduler/cursor durable. |
| 5 | Mantenimiento y cuota concurrentes | Resuelto (prune acotado, idempotente, contadores activos preservados). |
| 6 | Ruta cleanup-rate-limits | Resuelto dentro del contrato local (admission control, contexto system, frontera Cloud Run/IAM). |
| 7 | Scheduler de limpieza en GCP | Pendiente de preparación de liberación (bloqueante de producción). |
| 8 | Relay GCP min-instances y throttling | No verificable en local (bloqueante de producción). |
| 9 | Gracia Cloud Run | No verificable en local (bloqueante de producción). |
| 10 | IAM | No verificable en local (bloqueante de producción). |
| 11 | Cloud Tasks dispatchDeadline | No verificable en local (bloqueante de producción). |
| 12 | Cloud SQL | No verificable en local (bloqueante de producción). |
| 13 | Límites efectivos de Meta | No verificable sin credenciales reales. |
| 14 | Bucket cuenta/portfolio | No verificable sin credenciales reales. |
| 15 | Retención de reservas WhatsApp | Resuelto: reservas `reserved/consumed/released_pre_effect/uncertain` preservadas; no se purgan. |

## Defectos confirmados

Ningún defecto crítico de aislamiento confirmado sin resolver.

## Bloqueantes de W5

Ninguno técnico confirmado.

## Bloqueantes de producción

Items 7–14 (infraestructura real y credenciales).

## Conclusión

W5.3 puede clasificarse como **COMPLETADO** en cierre técnico local. No se declara producción lista. Se solicita autorización exclusiva para W5.4.