# Matriz de resultados Cloud Tasks

| Resultado HTTP | Significado | Recuperación |
|---|---|---|
| `processed` (2xx) | trabajo confirmado o recuperación durable vigente | no reintento ciego |
| `noop` (2xx) | trabajo no adquirido, ya cerrado o claim ocupado con recuperación durable | no reintento ciego |
| `not_found` (2xx) | no existe trabajo durable (contrato lo garantiza) | no reintento |
| HTTP 4xx | error de request / payload permanente | no reintento automático salvo corrección |
| HTTP 5xx | error recuperable o de infraestructura | reintento con riesgo de duplicidad a evaluar |

## Condiciones que respaldan un HTTP 2xx (R3.3)

1. Trabajo completado y resultado durable.
2. Trabajo anteriormente completado.
3. Fallo permanente persistido y sin retry necesario.
4. Otro propietario vigente con recuperación durable efectiva.
5. Resultado incierto persistido con próxima acción verificable.
6. Trabajo definitivamente inexistente, cuando el contrato garantice que no puede existir posteriormente.

Un `noop` o `processed` del handler NO es por sí mismo condición suficiente: debe existir el registro durable correspondiente.

## Resultados internos (R3.2)

`ExternalEffectOutcome` (conocimiento sobre el efecto externo) y `BackgroundTaskOutcome`
(resultado de ejecución y confirmación) se mantienen separados. Ver
`backend/src/services/external-effect-outcome.ts` y
`backend/src/services/tasks/background-task-outcome.ts`.

`BackgroundTaskOutcome` granular: `completed`, `already_completed`, `claim_occupied`,
`not_found`, `not_eligible`, `recoverable_failure`, `permanent_failure`,
`uncertain_persisted`, `ownership_lost`, `infrastructure_failure`.

La proyección HTTP es `BackgroundTaskResult` = `processed` | `noop` | `not_found`
(`backend/src/services/tasks/cloud-tasks-dispatcher.service.ts`).

## Reconciliación

Las reentregas consultan el estado durable (reconciler + barrido de vencidos) y no
repiten efectos externos inciertos: `dead_lettered` + `deliveryState='uncertain'`
(outbox), `dispatchState='uncertain'` (campañas), `status='uncertain'` (bulk),
`processing` + watchdog (export/media).

Ver `W2_B4_DESIGN_GATE.md` sección 7 y `W2_B4_R3_TASK_OUTCOME_VALIDATION.md`.
