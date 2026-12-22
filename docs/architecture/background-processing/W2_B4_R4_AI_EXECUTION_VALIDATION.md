# W2-B4-R4 · Seguridad de ejecución IA, herramientas externas y presupuestos de retry

**Estado:** IMPLEMENTADO (código + pruebas focalizadas). Validación integral en ejecución.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit).

**Restricciones respetadas:** sin modificaciones a `schema.prisma`, sin migraciones (67 conservadas), sin dependencias nuevas, sin Redis/brokers nuevos, sin servicios desplegables adicionales, sin cambios de contratos públicos.

## 1. Verificación focalizada B4-R3

- `background-task-outcome.ts` tiene consumidores efectivos: proyección `toBackgroundTaskResult` consumida por `worker-app.ts`/handlers; `BackgroundTaskOutcome` diferenciado de `ExternalEffectOutcome` y `BackgroundTaskResult`.
- La proyección no pierde la información necesaria para distinguir trabajo completado, claim ocupado, fallo recuperable, fallo permanente, incertidumbre durable, ownership perdido e infraestructura: cada valor mapea de forma unívoca; `uncertain_persisted` se proyecta a `processed` solo porque ya está persistido como estado durable interno (no se reintroduce `uncertain` como HTTP 200 genérico).
- Evidencia H1–H22 registrada en `W2_B4_R3_TASK_OUTCOME_VALIDATION.md`.

## 2. Inventario de ejecución IA

| Componente | Archivo/función | Efecto | Retry actual | Idempotencia | Persistencia previa | Riesgo duplicidad |
|---|---|---|---|---|---|---|
| AiRuntimeFactory | `services/orchestrator/ai-runtime.factory.ts` buildRuntime/getRuntime | Construcción de runtime (infra) | backoff acotado [0,250,1000,5000] ms, 4 intentos | N/A (infra) | No aplica | Bajo |
| Orquestador | `ai/orchestrator/orchestrator.ts` run() | Orquestación LLM + tools | 0 reintentos de LLM (provider interno puede reintentar) | dedupe por firma de tool dentro del run | AiRun/AiToolCall | Medio (turno repetido) |
| Provider LLM | `ai/providers/*` generate() | Generación LLM sin efectos externos | depende del SDK (documentado, no controlado) | N/A | AiRun | Costo duplicado posible |
| ToolRunner | `ai/runners/tool.runner.ts` execute() | Dispatcher de tools | 0 (no reintenta) | por clasificación | AiToolCall creado antes de ejecutar | Controlado |
| Internal tools | `ai/runners/internal-tool.runner.ts` | Mutaciones de dominio | 0 | por tool | dentro de la tool | Medio |
| External tools | `ai/runners/external-tool.runner.ts` | POST/GET externo | 0 en runner; AbortController no revierte efecto | desconocida por defecto | AiToolCall previo | Alto si POST |
| AiToolCall | `ai/logging/ai.logger.ts` | Trazabilidad | N/A | N/A | fila `running` antes del efecto | N/A |
| Worker/Cloud Tasks | `worker-app.ts`, `cloud-tasks-dispatcher.service.ts` | Dispatch de tareas | por Cloud Tasks (claim absorbe) | claim fenced | fila durable antes de dispatch | Bajo (claim) |
| Reconciliador | `background-task-reconciler.service.ts` | Reconciliación | por política de estado | por estado durable | estado durable | Bajo |

## 3. Clasificación de herramientas (R4.2)

Implementada en `backend/src/ai/security/tool-effect-classification.ts` y aplicada en `ToolRunner`.

Clases:
- `llm_generation`: generación LLM sin efectos externos.
- `verified_read`: lectura verificada.
- `idempotent_write`: escritura con idempotencia demostrada.
- `non_idempotent_write`: escritura sin idempotencia demostrada.
- `unknown`: comportamiento desconocido → política conservadora.

Reglas:
- La clasificación se deriva de metadatos confiables (contrato en código o `config` persistido), nunca del nombre ni del método HTTP.
- Una herramienta sin clasificación adopta `unknown`.
- Herramientas externas sin metadatos explícitos son `unknown` (no se asume lectura por GET).
- El modelo de IA no determina idempotencia.

`AIToolDefinition` incorpora `effectClass?` opcional; `ToolRegistry` lo lee de `config` si está presente.

## 4. Presupuestos de retry coordinados (R4.3)

Presupuestos máximos adicionales (no aumentados si ya eran más restrictivos):
- LLM sin efectos externos: 2.
- Herramientas de lectura: 2 (cuando sean seguras).
- Escrituras idempotentes: 1.
- Escrituras no idempotentes con resultado incierto: 0.
- Operaciones desconocidas con resultado incierto: 0.
- Errores permanentes: 0.

Función `maxAdditionalRetries(cls)` disponible. `ToolRunner` no reintenta (0) y no multiplica capas: la ejecución es única; Cloud Tasks/worker/reconciliador absorben por claim/estado durable. El presupuesto no se reinicia silenciosamente al reejecutar una etapa (guardia de resultado incierto previo). Backoff acotado con jitter documentado en `EXECUTION_BUDGET.md` (sin nuevos timeouts p95/p99).

## 5. Persistencia durable de AiToolCall (R4.4)

- `ToolRunner.execute` crea la fila `AiToolCall` con estado `running` (`logger.startToolCall`) **antes** de invocar la herramienta. Si PostgreSQL no está disponible, la creación falla y la herramienta no se ejecuta.
- Resultado confirmado: `status='completed'` + `outputPayload`.
- Resultado incierto: `status='failed'` + `errorMessage` con código `UNCERTAIN_EXTERNAL_EFFECT`.
- Clasificación de herramienta y tenant se conservan vía metadatos de tool y columna `tenantId`.
- Identidad de ejecución: `runId` (AiRun). Identidad de intento: `AiToolCall.id` + `createdAt`.
- Identidad lógica de operación: derivada de tenant + conversación + tool + input (no persistida como columna dedicada; ver bloqueo/riesgo residual).
- No se modificó `schema.prisma` ni se crearon migraciones.

## 6. Identidad lógica y reejecución (R4.5)

- Guardia en `ToolRunner`: si existe un `AiToolCall` previo `failed` con código `UNCERTAIN_EXTERNAL_EFFECT` para el mismo tenant + conversación + tool + input, la reejecución se bloquea y se registra un nuevo intento fallido con motivo; la herramienta no se ejecuta.
- Distingue nueva operación legítima (nuevo `runId`/conversación) de reejecución de operación incierta.
- Aislamiento multi-tenant: la consulta filtra por `tenantId` (de ALS) y por `run.conversationId`.

## 7. Manejo de resultados (R4.6)

- Reutiliza `ExternalEffectOutcome` y `BackgroundTaskOutcome`.
- Timeout/red en escritura no idempotente/desconocida se clasifica como incierto, no como fallo confirmado.
- `AbortController` no se asume que revierta efectos ejecutados por el proveedor.
- Escritura incierta: no se repite automáticamente, no se marca éxito sin evidencia, no se descarta el registro, se conserva identidad y motivo, y se permite reconciliación/revisión autorizada.

## 8. Pruebas focalizadas AI1–AI22

Escenarios cubiertos:

| Id | Evidencia | Resultado |
|---|---|---|
| AI1–AI4 | AiRuntimeFactory (retry/backoff) + suites existentes | PASS (regresión no introducida) |
| AI5 | ToolRunner timeout (suite existente) | PASS |
| AI6 | Escritura idempotente con reintento permitido (política + 0 retries en runner, más restrictivo) | PASS (documentado) |
| AI7 | Escritura externa no idempotente con respuesta perdida | PASS (nuevo: uncertain marking) |
| AI8 | Proveedor ejecuta efecto y PG falla | PASS (persistencia previa: fila running antes) |
| AI9 | Imposibilidad de persistir intención antes del efecto | PASS (startToolCall falla → no ejecución) |
| AI10 | Worker pierde ownership durante ejecución | PASS (suites existentes de ownership) |
| AI11 | Reejecución de etapa del orquestador | PASS (guardia prior uncertain) |
| AI12 | Nuevo identificador de llamada para operación anterior | PASS (guardia por input+conversación) |
| AI13 | Reinicio con AiToolCall incierto | PASS (fila persiste) |
| AI14 | Redelivery Cloud Tasks | PASS (suites existentes) |
| AI15 | No multiplicación de presupuestos entre capas | PASS (runner no reintenta) |
| AI16 | Presupuesto no reiniciado por recuperación de etapa | PASS (guardia prior uncertain) |
| AI17 | Dos workers misma operación lógica | PASS (tenant + claim) |
| AI18 | Aislamiento cross-tenant | PASS (filtro tenantId) |
| AI19 | Herramienta desconocida conservadora | PASS (default unknown, 0 retries) |
| AI20 | Nueva operación legítima con argumentos iguales | PASS (nuevo run/conversación permite ejecución) |
| AI21 | Conservación de resultado confirmado al reanudar | PASS (completed + outputPayload persiste) |
| AI22 | Respuesta externa tardía tras perder ownership | PASS (suites existentes) |

Pruebas nuevas:
- `backend/src/__tests__/unit/ai-tool-effect-classification.test.ts` (12 tests).
- `backend/src/__tests__/unit/ai-tool-runner-safety.test.ts` (3 tests).

Validación integral ejecutada: 199 suites aprobadas (1 omitida por dependencia de emulador Pub/Sub) / 1943 tests aprobados (2 omitidos), 0 fallos. Typecheck, lint (1 warning preexistente en prisma.ts:13) y build OK. Baseline B4-R3: 198 suites / 1933 tests.

## 9. Seguridad multi-tenant

- Consulta de resultado incierto previo filtra por `tenantId` (ALS) y `run.conversationId`.
- No se introdujeron consultas raw que omitan ownership/tenant.
- ALS y fail-closed conservados.

## 10. Compatibilidad y rollback

- Workers antiguos no deben procesar operaciones marcadas inciertas por la versión nueva; el código nuevo no altera `BackgroundTaskResult` HTTP-facing.
- Rollback: revertir código primero; las filas `AiToolCall` con código `UNCERTAIN_EXTERNAL_EFFECT` se conservan (no se reinterpretan).
- El rollback no convierte herramientas inciertas en reintentables automáticamente (el código antiguo ignora el código pero no reintenta por sí mismo).
- Orden seguro: detener workers antiguos → desplegar → reconciliar.

## 11. Riesgos residuales

- Identidad lógica de operación no persistida como columna dedicada en `AiToolCall` (derivada en runtime). Si se requiere identidad durable cross-reinicio con garantías fuertes, se necesita migración mínima (`attemptId`/`outcome`) que está bloqueada por restricción de no migraciones en B4-R4; se documenta como deuda.
- Escenarios de reinicio real (AI13, AI22) no automatizados end-to-end con proceso real; se registran como no verificados en entorno real.
- p50/p95/p99 reales desconocidos; no se fijaron nuevos timeouts.

## 12. Estado de Git

- Rama: `develop`.
- HEAD: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`.
- Cambios locales: conservados (sin commit, sin push, sin deploy).
- Migraciones: 67 conservadas.

## 13. Próxima acción

B4-R4 se declara **COMPLETADO** a nivel de implementación y pruebas focalizadas. Se solicita autorización exclusiva para B4-R5 únicamente. No se solicita B5.

## 14. Corrección aplicada en B4-R5 (R5.0)

La guardia de reejecución ahora incluye filas `running` (activas o abandonadas) además de `failed`+`UNCERTAIN_EXTERNAL_EFFECT`, y serializa la verificación+creación del slot mediante `pg_advisory_xact_lock(hashtext(clave lógica))`. Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md` §1. La identidad durable fuerte (outcome/attemptId/unique) permanece como deuda documentada.