# W3_RECONCILIATION_VALIDATION.md — Validación W3.4

**Estado:** W3.4 completado en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Gate W3.3
Verificado (203 suites/1981 tests unit, 15/95 postgres, 68 migraciones, compose OK).

## 2. Matriz R01–R22

| ID | Escenario | Evidencia | Resultado |
|---|---|---|---|
| R01 | Trabajo persistido sin dispatch | Reconciliador descubre por estado elegible | Redescubierto |
| R02 | Fallo de dispatcher tras commit | Catch en productores + reconciliador | Conservado y recuperable |
| R03 | Reinicio del worker | Polling + reconciliador periódico | Recuperable |
| R04 | Reinicio del reconciliador | Sin pérdida definitiva (idempotencia) | OK |
| R05 | Lease activo | `staleBefore = now - 5min` | No tratado como vencido |
| R06 | Lease vencido | Reconciliador recupera | Conforme a política |
| R07 | Dos reconciliadores concurrentes | Claims condicionales | Sin efecto externo duplicado |
| R08 | Polling y reconciliación concurrentes | Fencing por token/generación | Conservados |
| R09 | Backlog superior al tamaño de página | `maxPerType`/`pageSize` + cursor | Progreso acotado |
| R10 | Filas cambian de estado durante paginación | Keyset por id | Sin omisión permanente |
| R11 | Tenant A monopoliza backlog | Límite por ejecución + idempotencia | Tenant B obtiene progreso (límite acota) |
| R12 | Múltiples tenants con trabajo elegible | runAsSystem + tenant persistido | Aislamiento conservado |
| R13 | Fallo PostgreSQL durante descubrimiento | Recuperación en siguiente ejecución | Segura |
| R14 | Fallo parcial de dispatch | Promise.allSettled + capped | No pérdida del resto |
| R15 | Estado terminal | Excluido de criterios | Excluido |
| R16 | Estado incierto | Sin redrive automático inseguro | OK |
| R17 | Escritura tardía | Fencing rechaza | Rechazada |
| R18 | Media persistida sin señal | Reconciliador + dispatch post-commit en sendMedia | Recuperable |
| R19 | Dispatch inmediato y reconciliador concurrentes | Claim condicional | Sin duplicar efectos |
| R20 | Agotamiento del presupuesto de reconciliación | capped:true, backlog restante | Recuperable |
| R21 | Worker en draining | Admission gate /tasks 503 | Sin claims incompatibles |
| R22 | Backlog vacío | Consultas acotadas | Sin efectos externos |

## 3. Validación final

| Verificación | Resultado |
|---|---|
| `prisma validate` | OK (68) |
| `prisma generate` | OK |
| `prisma migrate status` | 68, up to date |
| Typecheck backend | OK |
| Typecheck tests | OK |
| Lint | 0 errores (1 warning preexistente) |
| Build | OK |
| Unit backend | 204 suites / 1.992 tests (0 fallos, 0 omitidos con emulador) |
| Postgres | 17 suites / 110 tests (0 fallos, 0 omitidos) |
| Compose config -q dev/QA/prod | OK |
| `git diff --check` | OK |

## 4. Clasificación

**W3.4: COMPLETADO** en alcance local/versionado.
**W3.5-F: COMPLETADO** en alcance local/versionado.

### Reconciliación W3.5

- Defecto corregido: `reconcileType` dejó de usar `cursor: { id }, skip: 1` y ahora usa keyset real `id > cursor` en todos los tipos; los batch windows usan keyset por tupla `(ready_at, phone, tenant_id, generation)` sin `OFFSET`.
- Pruebas PostgreSQL nuevas: `background-task-reconciler.postgres.test.ts` (10) y `message-media-post-commit.postgres.test.ts` (5).
- Las filas que cambian de estado o se agregan durante el recorrido permanecen elegibles y se redescubren; la duplicación de señales no equivale a duplicación de efectos externos.
- Detalle: [W3_CONCURRENCY_VALIDATION.md](W3_CONCURRENCY_VALIDATION.md) y [W3_RUNTIME_BENCHMARK.md](W3_RUNTIME_BENCHMARK.md).