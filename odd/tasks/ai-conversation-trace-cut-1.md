# Corte 1: trazabilidad del agente IA por conversación
Rama: `feat/ai-conversation-trace-cut-1` · Entrega local: `ask-on-risk` · Pruebas: Jest y PostgreSQL dev

## Specs
S1. «Esquema de Prisma, migración y extensión multi-tenant»: extender `AiRun` y `AiToolCall`, crear `AiTraceStep` en `ai_trace_steps`, registrar modelo operativo y actualizar conteos. «Todas las migraciones deben ser **forward-only** (nunca edites migraciones ya aplicadas) y todas las columnas nuevas en tablas existentes deben ser nullable o con default para compatibilidad con runs históricos.» Verificar con `prisma migrate deploy` y `prisma generate`.

S2. «Repositorio y grabador `AiTraceRecorder` (100% fail-safe)»: exigir `requireTenantId()` en `createStep`, `updateRunSummary`, `linkOutboundToRun`; asignar `sequenceOrder` monotónico por run y probar que errores de Prisma no interrumpen el turno. «Nunca guarda `promptSnapshot`, URLs completas con query strings ni cuerpos HTTP crudos de tools externas.» Probar claves sensibles y máximo de 500 caracteres por valor.

S3. «Instrumentación causal en el flujo del agente»: registrar `routing`, `llm_call`, `tool_call`, `tool_rejected`, `state_transition`, `guardrail`, `outbound`. Registrar versiones, motivos y uso normalizado; enlazar el mensaje y el outbox durables y los IDs de todos los mensajes del lote. «Captura el estado previo (`flowState`, `attendanceMode`, `botEnabled`, `departmentSlug`) antes de ejecutar la transición y el estado posterior **confirmado** después de persistirla». Probar recorrido causal, reintentos, rechazo y totales. «NO modifiques, redactes ni limpies `AiToolCall.inputPayload` en sitio».

S4. «mueve la carga de tools visibles del tópico **dentro** del bloque `try/catch` principal del run (o marca el run como `failed` con `terminationCode: 'error'` y `finishedAt` si falla esa carga)». Verificar que ya no quede en `running`.

S5. «elimina el log de headers HTTP, cuerpo crudo de error del proveedor y cualquier prefijo/fragmento de credencial o API key»; en el orquestador, «solo `toolName` y un hash corto o lista de nombres de claves sin valores». Probar ambos sinks de logging.

S6. «Ejecuta `prisma generate`, `prisma migrate deploy` (en BD local/dev), `tsc --noEmit` (backend y tests), `lint`, `build` y la suite completa de Jest.» Entregar archivos, migración y confirmación de los tres fixes.

## Tasks
- T1 · S1 · inline · completada · `a4b85c3` · riesgo 1 (migración), 2 (tenant)
- T2 · S2 · inline · completada · `91fbbf7` · riesgo 2 (tenant y redacción)
- T3 · S3–S5 · integración por superficies disjuntas · completada · `a8267f7`, `d3675ba`, `8d72993`, `2abde54` · riesgo 2 (redacción), 4 (guarda y orden)
- T4 · S6 · completada · verificación final de `2abde54` en PostgreSQL dev y Jest

## Log
- L1 · 2026-12-25 · solicitud original:

```text
Actúa como arquitecto backend senior trabajando en Nexo Comercial. Vamos a implementar el Corte 1 de trazabilidad del agente IA por conversación: modelo de datos, grabador de trazas fail-safe en el flujo de ejecución, corrección de runs colgados y redacción de fugas en logs.

IMPORTANTE ANTES DE EDITAR:
- Inspecciona primero:
  - `backend/prisma/schema.prisma` (modelos `AiRun`, `AiToolCall`, `Message`, `OutboxEvent` y sus enums/relaciones)
  - `backend/src/database/prisma-tenant.extension.ts`
  - `backend/src/ai/orchestrator/orchestrator.ts`
  - `backend/src/ai/services/ai.service.ts` (o donde viva `AIService.handleMessage`)
  - `TopicRegistry` (`resolve`)
  - `ToolRunner` (incluyendo la guarda contra reejecución que compara `AiToolCall.inputPayload` y el runner externo HTTP)
  - `openai.provider.ts` y `anthropic.provider.ts` (o adaptadores LLM existentes)
- **Regla crítica de no regresión:** NO modifiques, redactes ni limpies `AiToolCall.inputPayload` en sitio, porque `ToolRunner` lo utiliza para detectar reejecuciones inciertas o en curso entre runs. Toda redacción de este corte aplica a `AiTraceStep.metadata` y a los logs del servidor.
- Todas las migraciones deben ser **forward-only** (nunca edites migraciones ya aplicadas) y todas las columnas nuevas en tablas existentes deben ser nullable o con default para compatibilidad con runs históricos.

Ejecuta los cambios en este orden:

### 1. Esquema de Prisma, migración y extensión multi-tenant
En `backend/prisma/schema.prisma`:
1. **Extiende `AiRun`** (campos opcionales/default para compatibilidad histórica):
   - `turnId String?` (ID estable del turno para correlacionar reintentos del mismo mensaje/lote)
   - `routingReason String?` (`fsm_registering | keyword_match | explicit_preference | default_topic | first_active`)
   - `promptVersion Int?`
   - `terminationCode String?` (`completed | max_steps | blocked_state | handoff | guardrail | aborted | error`)
   - `totalInputTokens Int?`
   - `totalOutputTokens Int?`
   - `totalTokens Int?`
   - `totalDurationMs Int?`
   - `inboundMessageIds String[] @default([])`
   - `outboundMessageId String?`
   - `outboxEventId String?`
   - Relación 1:N hacia `AiTraceStep` (`traceSteps AiTraceStep[]`).
   - Índice compuesto para consultas del visor: `@@index([tenantId, conversationId, createdAt])`.

2. **Extiende `AiToolCall`** (campos opcionales, sin tocar `inputPayload` ni `outputPayload`):
   - `providerToolCallId String?`
   - `iteration Int?`
   - `position Int?`
   - `httpStatus Int?`
   - Relación inversa opcional hacia `AiTraceStep[]`.

3. **Crea el modelo `AiTraceStep`** (`@@map("ai_trace_steps")`):
   - `id String @id @default(uuid())`
   - `tenantId String`
   - `runId String` (FK → `AiRun`, `onDelete: Cascade`)
   - `toolCallId String?` (FK opcional → `AiToolCall`, `onDelete: SetNull` — referencia la ejecución existente sin duplicar args/output)
   - `sequenceOrder Int`
   - `iteration Int?`
   - `stepType String` (o enum Prisma: `routing`, `llm_call`, `tool_call`, `tool_rejected`, `state_transition`, `guardrail`, `outbound`)
   - `name String`
   - `status String` (`ok`, `error`, `blocked`, `skipped`)
   - `startedAt DateTime @default(now())`
   - `finishedAt DateTime?`
   - `durationMs Int?`
   - `metadata Json @default("{}")`
   - Índices: `@@unique([runId, sequenceOrder])` y `@@index([tenantId, runId, sequenceOrder])`.

- Registra `AiTraceStep` como modelo operativo (tenant-scoped obligatorio) en `backend/src/database/prisma-tenant.extension.ts` y actualiza el conteo/aserciones en `prisma-tenant.extension.test.ts`.
- Crea y aplica la migración forward-only (`prisma migrate deploy` + `prisma generate`).

### 2. Repositorio y grabador `AiTraceRecorder` (100% fail-safe)
- Crea `backend/src/repositories/ai-trace.repository.ts` exigiendo `requireTenantId()` explícitamente en todas las escrituras/lecturas (`createStep`, `updateRunSummary`, `linkOutboundToRun`).
- Crea `backend/src/ai/tracing/ai-trace.recorder.ts` (clase o helper por run):
  - Mantiene el contador monotónico `sequenceOrder` en memoria para ese `runId`.
  - **Fail-safe estricto:** cada llamada (`recordRouting`, `recordLlmCall`, `recordToolCall`, `recordToolRejected`, `recordStateTransition`, `recordGuardrail`, `recordOutbound`, `finalizeRun`) envuelve la escritura en `try/catch`; si falla la BD, emite un `warn` sanitizado y **nunca** lanza ni interrumpe el turno de WhatsApp.
  - **Sanitización defensiva en `metadata`:** aplica un helper de redacción/truncado antes de persistir cualquier JSON en `AiTraceStep.metadata`:
    - Elimina/enmascara claves sensibles (`authorization`, `cookie`, `set-cookie`, `x-api-key`, `apiKey`, `token`, `secret`, `password`, `headers`).
    - Nunca guarda `promptSnapshot`, URLs completas con query strings ni cuerpos HTTP crudos de tools externas.
    - Trunca strings largos en `metadata` (ej. máx. 500 chars por campo) para evitar inflar la tabla.

### 3. Instrumentación causal en el flujo del agente
Integra `AiTraceRecorder` a lo largo del turno sin cambiar el comportamiento funcional del bot:
1. **Resolución de tópico (`TopicRegistry.resolve`):** devuelve junto al resultado el motivo exacto (`routingReason`, `matchedKeyword?`, `promptSource: 'agent_topic' | 'topic_system'`, `promptVersion`). Registra paso `routing` al iniciar el run.
2. **Fix del `AiRun` colgado en `running` (`orchestrator.ts`):** mueve la carga de tools visibles del tópico **dentro** del bloque `try/catch` principal del run (o marca el run como `failed` con `terminationCode: 'error'` y `finishedAt` si falla esa carga), garantizando que ningún error previo al loop deje un `AiRun` atascado en `running`.
3. **Llamadas al LLM (adaptadores + `orchestrator.ts`):**
   - Mide `startedAt`, `finishedAt` y `durationMs` de cada invocación al adaptador.
   - Normaliza en la respuesta del adaptador `finishReason` (`finish_reason` / `stop_reason`), `reportedModel` y `requestId` cuando el proveedor los entregue, además de `usage` (`inputTokens`, `outputTokens`, `totalTokens`).
   - Registra un paso `llm_call` por iteración con `metadata` seguro (`{ provider, requestedModel, reportedModel, requestId, inputTokens, outputTokens, totalTokens, finishReason, toolCallsRequestedCount }`) y acumula los totales para actualizar `AiRun` al cerrar.
4. **Tool-calling (`orchestrator.ts` + `ToolRunner`):**
   - Pasa `providerToolCallId`, `iteration` y `position` al crear `AiToolCall`.
   - En tools externas HTTP, guarda `httpStatus` en `AiToolCall` cuando haya respuesta HTTP.
   - Registra un paso `tool_call` apuntando a `toolCallId` (con `metadata`: `{ toolKind, internalKey, httpMethod, httpStatus, errorCategory }` — sin copiar args/output ni URL/headers).
   - Cuando una llamada sea rechazada antes de ejecutarse (por guarda de reejecución, duplicado cortado por el loop, estado bloqueado o tool no permitida), registra un paso `tool_rejected` (sin `toolCallId`) con `{ rejectionReason, toolName }`.
5. **Transiciones de estado FSM confirmadas:**
   - Captura el estado previo (`flowState`, `attendanceMode`, `botEnabled`, `departmentSlug`) antes de ejecutar la transición y el estado posterior **confirmado** después de persistirla (distinguiendo lo que devolvió la tool de lo que realmente se guardó en BD).
   - Registra un paso `state_transition` con `{ before, after, confirmed: true/false, source }`.
6. **Guardrail, cierre del run y vínculo de salida (`AIService`):**
   - Si el guardrail modifica o bloquea la salida, registra paso `guardrail` (solo motivo/acción, sin contenido crudo sensible).
   - Al finalizar el run, actualiza `AiRun` con `terminationCode`, `totalInputTokens`, `totalOutputTokens`, `totalTokens` y `totalDurationMs`.
   - En `AIService.handleMessage`, persiste `inboundMessageIds` (todos los mensajes del lote) y, tras crear el mensaje saliente y el `OutboxEvent`, enlaza `outboundMessageId` y `outboxEventId` al `AiRun` y registra el paso `outbound`.

### 4. Redacción de fugas en logs existentes (seguridad)
Corrige los dos hallazgos detectados en la auditoría:
1. **`openai.provider.ts`:** elimina el log de headers HTTP, cuerpo crudo de error del proveedor y cualquier prefijo/fragmento de credencial o API key; registra únicamente `status`, código/tipo de error seguro y `requestId` si existe.
2. **`orchestrator.ts`:** reemplaza cualquier log de firmas de herramientas que incluya argumentos serializados por una firma segura (solo `toolName` y un hash corto o lista de nombres de claves sin valores).

### 5. Pruebas y verificación obligatoria
1. Crea pruebas unitarias en `backend/src/__tests__/unit/ai/` para:
   - `AiTraceRecorder`: orden secuencial (`sequenceOrder`), modo fail-safe (si Prisma lanza error, el turno sigue y completa) y redacción de secretos (`Authorization`, `apiKey`, `headers`, etc.) en `metadata`.
   - `orchestrator.ts`:
     - Flujo completo con routing → `llm_call` → `tool_call` → `state_transition` → `llm_call` → cierre con `totalTokens`, `terminationCode` y `totalDurationMs`.
     - Escenario donde falla la carga de tools: el `AiRun` pasa a `failed` con `finishedAt` (ya no queda en `running`).
     - Escenario donde `ToolRunner` rechaza una reejecución: se registra `tool_rejected` y la guarda basada en `AiToolCall.inputPayload` sigue funcionando intacta.
   - `openai.provider.ts`: verifica que en caso de error HTTP el logger nunca reciba headers ni fragmentos de API key.
   - Aislamiento multi-tenant: `AiTraceStep` exige `tenantId` (en `prisma-tenant.extension.test.ts` y `ai-trace.repository.test.ts`).
2. Ejecuta `prisma generate`, `prisma migrate deploy` (en BD local/dev), `tsc --noEmit` (backend y tests), `lint`, `build` y la suite completa de Jest.
3. Muéstrame un resumen final con:
   - Migración creada y estado de `prisma-tenant.extension.ts`.
   - Archivos creados y modificados.
   - Confirmación explícita de los 3 fixes críticos (guarda de reejecución intacta, `AiRun` no queda en `running` al fallar carga de tools, logs redactados en `openai.provider.ts` y `orchestrator.ts`).
   - Resultado de compilación y tests.
```

- Base `d555ebf`; conservar cambios locales preexistentes en `.atl/` y `opencode.jsonc`. El guard de reejecución y los registros durables de herramientas siguen siendo la fuente de verdad. PostgreSQL dev detectado en Docker. Previsión: >400 líneas, sin publicación solicitada.
- T1: RED sin registrar `AiTraceStep` (2 fallos de aislamiento); GREEN con el modelo operativo (13 pruebas). `prisma validate`, `prisma migrate deploy` en `nexocomercial` local y `prisma generate` correctos.
- T2: RED sin repositorio ni grabador; GREEN con cinco pruebas unitarias. Prueba PostgreSQL real: rechazo fuera del tenant, orden único, `SET NULL`, cascada y vínculo del mensaje/outbox.
- T3: RED observado en cierre de run, enrutamiento y lectura del status HTTP antes de consumir el cuerpo. El orquestador y el servicio comparten la clave de idempotencia como `turnId`; el grabador no controla el estado durable del run ni el contrato de despacho.
- La revisión independiente comparó contra `d555ebf`, reprodujo la falla de carga de tools, verificó la guarda y detectó dos brechas corregidas: trazar el corte del loop que conserva texto y solicitar uso en streaming. Ambos probes pasaron en la revisión focalizada posterior. El adaptador solo quita la opción y repite el pedido si recibe un rechazo de validación que identifica esa opción; no se usaron proveedores reales.
- T4: `pnpm --dir backend typecheck`, `typecheck:test`, `build`, `lint` y `test --silent` pasaron sobre el diff final. Lint: 0 errores y un aviso preexistente en `backend/src/database/prisma.ts`. Jest: 219 suites pasaron, una omitida; 2088 pruebas pasaron, dos omitidas. Integración focalizada PostgreSQL: una prueba pasó.
- Inventario backend: `git diff --name-status d555ebf 2abde54 -- backend`. Nuevos: migración 73, `ai-trace.recorder.ts`, `ai-trace.repository.ts`, pruebas unitarias `ai-trace.recorder.test.ts`, `ai-trace.repository.test.ts`, `orchestrator.trace.test.ts`, `public-http.trace.test.ts`, `tool-runner.trace.test.ts`, `topic-registry.trace.test.ts` y `ai-trace.postgres.test.ts`. Modificados: `schema.prisma`, `prisma-tenant.extension.ts`, `core/types.ts`, `fsm-router-v2.ts`, `ai.logger.ts`, `orchestrator.ts`, `anthropic.provider.ts`, `base.provider.ts`, `openai.provider.ts`, `topic.registry.ts`, `external-tool.runner.ts`, `public-http.ts`, `tool.runner.ts`, `ai.service.ts` y sus suites existentes listadas por el diff.
