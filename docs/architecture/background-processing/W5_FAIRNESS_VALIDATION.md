# W5.1-B2-B — Validación de fairness multi-tenant

**Estado:** B2-B ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Escenarios ejecutados

| ID | Escenario | Test de referencia | Resultado |
|---|---|---|---|
| F01 | Backlog equilibrado entre 3 tenants | `background-task-reconciler.postgres.test.ts` "progresses three tenants" | Ejecutado — sesgo temporal documentado, progreso completo |
| F02 | Backlog desbalanceado (A >> B,C) | `background-task-reconciler.postgres.test.ts` "records the unfairness limit" | Ejecutado — tenant A domina primeros ciclos, B/C progresan después |
| F03 | Backlog superior a maxPerType | `background-task-reconciler.postgres.test.ts` "pages eligible inbox work" | Ejecutado — capped=true, progreso por página |
| F04 | Llegada continua para A mientras B,C elegibles | `background-task-reconciler.postgres.test.ts` "contains state changes and continuous additions" | Ejecutado — keyset pagination recupera filas tardías |
| F05 | Reinicio del reconciliador con trabajo pendiente | `background-task-reconciler.postgres.test.ts` (múltiples) | Ejecutado — redescubrimiento por id keyset |
| F06 | Dos reconciliadores concurrentes | `background-task-reconciler.postgres.test.ts` "coordinates two concurrent reconcilers" | Ejecutado — sin deadlocks, dispatch duplicado tolerado |
| F07 | Polling y reconciliación HTTP concurrentes | `bulk-actions.postgres.test.ts` + `background-task-reconciler.postgres.test.ts` | Ejecutado — claims atómicos |
| F08 | Tenant suspendido junto con activos | `w5-b2a-suspension.postgres.test.ts` | Ejecutado — suspendido no bloquea discovery de otros |
| F09 | Trabajos terminales e inciertos mezclados | `background-task-reconciler.postgres.test.ts` "isolates dispatch failures" | Ejecutado — inciertos preservados, elegibles progresan |
| F10 | Backlog superior al tamaño de lote de bulk | `bulk-actions.postgres.test.ts` | Ejecutado — polling 5s, cooldown 1s |

## 2. Resultados por tenant (F01)

- Run 1: A=3, B=1, C=0 (sesgo por id).
- Run 2: A=0, B=2, C=2.
- Run 3: A=0, B=0, C=1.
- Total: A=3, B=3, C=3 (progreso completo en 3 runs).

## 3. Resultados por tenant (F02)

- Run 1: A=4, B=0, C=0.
- Run 2: A=4, B=0, C=0.
- Run 3: A=0, B=2, C=1.
- Total: A=8, B=2, C=1 (progreso completo).

## 4. Diferenciación de sesgo

- **Sesgo temporal:** tenant dominante progresa primero en cada ciclo, pero todos progresan eventualmente.
- **Starvation permanente:** no observado en los escenarios de aceptación. Cuando la demanda no excede permanentemente la capacidad, todos los tenants progresan.

## 5. Bulk scheduling

- Polling efectivo: 5 s (`BULK_POLL_INTERVAL_MS`).
- Cooldown: 1 s (`BULK_INTERVAL_MS`).
- Job superior al tamaño de lote: paginación por item, claim atómico.
- Múltiples lotes: procesamiento secuencial con cooldown.
- 3 tenants: aislamiento por tenant en ejecución.
- Polling y processJobById concurrentes: claims atómicos, sin duplicación.
- Claims y fencing intactos.