# Informe · WhatsApp Event Processing Multi-Tenant

La implementación es exclusiva de simulación. El perfil SaaS normal conserva operaciones deshabilitadas por defecto; no hay tráfico real, campañas ni agentes IA habilitados. **NO-GO para Fase 05.** **JD-01 quedó corregido y verificado:** el despacho simulado vence a los cinco segundos, queda como desconocido sin reenvío y no detiene las demás etapas. [Evidencia y revisión acotada](SECURITY_VALIDATION.md).

| Tramo | Evidencia |
| --- | --- |
| Arquitectura y base | [Flujo y preservación](EVENT_PROCESSING_ARCHITECTURE.md), [tablas y migraciones](DATABASE_CHANGES.md) |
| Webhook y recuperación | [Ingreso](WEBHOOK_INGESTION.md), [Inbox](INBOX_AND_DEDUPLICATION.md), [ventanas y fencing](BATCHING_AND_CLAIMS.md) |
| Atención humana | [Orquestación](CONVERSATION_ORCHESTRATION.md), [asignaciones](ASSIGNMENT_CONCURRENCY.md), [bandeja](FRONTEND_IMPLEMENTATION.md) |
| Operaciones | [Despacho](OUTBOX_AND_DISPATCH.md), [recibos](DELIVERY_RECEIPTS.md), [multimedia](MEDIA_PROCESSING.md), [WebSocket](REALTIME_AND_WEBSOCKET.md) |
| Comprobación | [Regresiones y E2E](TEST_RESULTS.md), [migraciones](MIGRATION_VALIDATION.md), [seguridad](SECURITY_VALIDATION.md), [legacy](LEGACY_COMPATIBILITY.md) |
| Decisiones posteriores | [Riesgos](REMAINING_RISKS.md), [activación controlada](CONTROLLED_ACTIVATION_PLAN.md), [campañas](PHASE_05_DEPENDENCIES.md), [agentes IA](PHASE_06_DEPENDENCIES.md) |

La rama local se comparó contra `saas-phase-03-validated` (`d0b88d1a`). Durante Fases 04 y 04.1 no se hicieron commits ni push; el checkpoint posterior se registra al final. No se inició Fase 05.

## Estado de cierre · Fase 04.1

La estabilización corrigió tres áreas: plazos y recuperación de workers de PostgreSQL, ventanas y recontacto/lecturas, y actualización de la bandeja por línea con estados de despacho en todo el historial. Las migraciones 14–16 son aditivas. La [matriz por identificador](STABILIZATION_MATRIX.md) conserva causa, dependencias, evidencia y aceptación de cada pendiente.

**JD-01 se mantiene corregido.** El plazo de 5 s del proveedor no limitaba PostgreSQL: un lock de fila y un pool saturado reprodujeron esperas sin completar. En la corrección se observaron cancelación SQL efectiva, rollback y límites de admisión sin cambiar parámetros globales. Si se pierde la confirmación después del despacho, el estado durable manda: `accepted` no se repite y un `sending` vencido se recupera como `unknown` sin reenvío automático. `retry_exhausted` queda separado del rechazo confirmado. [Detalle operativo](OUTBOX_AND_DISPATCH.md).

**Regresión SaaS: 63/63 en 10 suites** sin omisiones, frente a 46/46 luego de JD-01 y 30/30 en el checkpoint. Incluye las seis pruebas originales de WebSocket con PostgreSQL y las dos nuevas, pruebas de concurrencia y recuperación, H1–H4 y E2E firmado con Meta simulado tras una falla de Pub/Sub. Se verificaron instalación nueva, upgrade poblado desde ambos checkpoints, RLS y aislamiento del pool. [Resultados detallados](TEST_RESULTS.md) y [validación de migraciones](MIGRATION_VALIDATION.md).

**Decisión: GO técnico para cerrar Fase 04 en simulación.** Pasaron las regresiones completas y dos revisores independientes no encontraron hallazgos altos ni críticos. Se conservan los [riesgos residuales](REMAINING_RISKS.md). Sigue sin autorización cualquier ejecución productiva, activación de Meta real o inicio de Fase 05/06.

## Fase 04.2 · checkpoint local y preparación del piloto

El checkpoint de simulación es `e384978f0589886242c41dd7125abdb87db09de8`, con padre `saas-phase-03-validated` (`d0b88d1a`). Se revisaron 67 rutas de Fase 04 antes del commit; los 39 archivos de código, pruebas y migraciones coincidieron con el manifest aprobado en la revisión adversarial. Los diez cambios previos quedaron fuera del commit. Esta sección y los documentos del piloto son posteriores al checkpoint.

**NO-GO para piloto real, producción y Fase 05.** La Fase 04.2 prepara el [plan de piloto](pilot/CONTROLLED_PILOT_PLAN.md), el entorno, los controles de seguridad y la [matriz de 24 casos](pilot/LIVE_TEST_MATRIX.md); no configura recursos, no abre el webhook externo y no ejecuta casos reales. La [evaluación de disponibilidad](pilot/AVAILABILITY_RISK_ASSESSMENT.md) documenta que AV-01/02 solo son aceptables con supervisión y recuperación verificada. AV-03 bloquea abrir el webhook: falta demostrar admisión real acotada y durable antes del acuse, en una composición de piloto todavía no implementada. Cualquier paso con Meta requiere primero cerrar los bloqueos y obtener autorización explícita por operación.

**Validación del commit exacto:** se ejecutó desde `git archive`, con PostgreSQL y Pub/Sub emulado sin red externa ni puertos publicados. Pasaron 1.757 pruebas backend, 669 frontend, 4 estructurales, 75 PostgreSQL legacy y 63 PostgreSQL/HTTP SaaS (incluidos H1–H4, RLS y aislamiento del pool), sin omisiones. Pasaron ambos Prisma validate/generate, las 60 migraciones legacy y 17 SaaS desde cero, el upgrade poblado desde Fase 03 sin diferencias Prisma, tipado, lint (14 advertencias backend heredadas, 0 errores) y ambos builds.

**Referencias locales:** etiqueta anotada `saas-phase-04-simulation-validated` y rama de trabajo `feature/whatsapp-controlled-pilot`, ambas en ese SHA. Sin push, cambios a `main` ni movimiento de etiquetas anteriores. La documentación posterior queda sin commit en la rama del piloto. No se ejecutó Daybreak ni se generó un recibo nuevo.

## Fase 04.3 · endurecimiento en seco

AV-01/02 y la admisión AV-03 se corrigieron y verificaron localmente. Las migraciones aditivas 17 y 18 implementan los controles de simulación y el monitor interno sin activar un proveedor real. **NO-GO para solicitar autorización del piloto:** la [revisión independiente de Fase 04.3](pilot/PILOT_HARDENING_REPORT.md) requiere cerrar las condiciones de instantánea de PostgreSQL al reservar o configurar el alcance, y hacer recuperable el kill-switch por un operador de mínimo privilegio. Siguen sin ejecutarse las 24 pruebas reales.

## Fase 04.3.1 · concurrencia y suspensión

Se reprodujeron y corrigieron P43-R01, P43-R02 y P43-R03 en PostgreSQL desechable. La migración aditiva 19 protege ambas direcciones de la designación concurrente, invalida instantáneas anteriores a reservas o liquidaciones y permite detener con sesión vigente sin depender de una versión suministrada por el operador. [Informe y evidencia](pilot/PILOT_CONCURRENCY_REMEDIATION_REPORT.md). No se alteró el checkpoint ni se habilitó Meta real.

**Resultado 04.3.1:** GO técnico para solicitar autorización del piloto, sin habilitarlo. Regresión completa y revisión independiente sin hallazgos altos o críticos pendientes en el candidato corregido.

## Fase 04.4-A · checkpoint de preparación

La etiqueta de preparación se documenta en [el informe del checkpoint](pilot/PILOT_CHECKPOINT_REPORT.md). La validación del candidato de simulación no verifica credenciales, activos de Meta ni el alta de un callback. Los [controles de recepción por etapas](pilot/PILOT_EXECUTION_RUNBOOK.md) mantienen cerrada cualquier operación externa hasta verificar un perfil de solo recepción.

Commit y etiqueta de Fase 04.4-A validados: `23747b93cedb18585495b20d84c5bacd2fe17c3d` · `saas-phase-04-pilot-ready`. No se autoriza recepción real con el artefacto actual.
