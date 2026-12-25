# WhatsApp tool session isolation — phases 1 and 2
Branch: `feat/whatsapp-tools-tenant-context`; baseline: `6a9a605ecf31aae8d30fad338c8421e38dc719c2`.
Delivery: exception-ok, one coherent work-unit commit on the branch above, explicitly selected by the user; publication requested separately. Runner: backend Jest, TypeScript and ESLint.

## Specs
- S1: “Extiende el contexto de ejecución de `InternalToolRunner` para inyectar automáticamente los identificadores de la sesión activa resueltos por el servidor: `tenantId`, `conversationId`, `citizenId` (o `contactId`) y `phone`.” Context must remain server-owned through orchestration; tests attempt spoofing.
- S2: “Elimina por completo las siguientes tools, sus registros en `InternalToolRunner`, sus referencias en `ai-module.seed.ts`, en prompts y en tests:” `getMunicipalInfo`, `getWeeklyEvents`, `sendMessage`. Check reverse dependencies before deletion.
- S3: “Fusiona `createCitizen` y `updateCitizenProfile` en una sola tool llamada `upsertContactProfile` (archivo `upsert-contact-profile.tool.ts`):” Preserve partial updates, tenant/phone uniqueness and address resolution; rename confirmation and verify ownership.
- S4: “Deja únicamente `closeTicket` expuesta al LLM (leyendo `conversationId` del contexto y aceptando solo `reason` y `summary`).” Department assignment accepts only slug; escalation accepts only reason and deactivates AI.
- S5: “Renombra `tagCitizen` a `tagContact` (`tag-contact.tool.ts`).” Session-owned identity and server-owned source; explicit tenant in audit; active commercial topic links.
- S6: “Revisa los métodos de `CitizenRepository` y `DepartmentRepository` que hoy dependen solo de la extensión de Prisma (`findById`, `findByIdMinimal`, `updateCitizen`, `updateLeadStatus`, `listActive`, etc.) y añade `requireTenantId()` explícito en sus cláusulas `where` (o verifica que fallen de forma segura si faltara contexto).” Support topic exposes escalation and close.
- S7: “Ejecuta el build/typecheck (`npm run build` o `tsc --noEmit`) y la suite de tests del backend.” Cover runner, upsert, tagging, assignment and cross-tenant denial; report files and final inventory.
- Constraints: “NO modifiques el esquema de Prisma (`schema.prisma`) ni renombres tablas/modelos de BD en esta fase”; “Mantén el aislamiento multi-tenant fail-closed (`runWithTenant` / `requireTenantId()`).”

## Tasks
- T1 [S1,S2,S3,S4,S5] inline — verified; session plumbing, tool consolidation and regression tests. No writer trigger: one dependent behavior. Risk: item 2 (tenant identity boundary). Commit: this work unit, `feat/whatsapp-tools-tenant-context`.
- T2 [S6] inline — verified; explicit repository isolation and regression tests. Risk: items 2 and 3 (tenant guards in shared repositories). Commit: this work unit, `feat/whatsapp-tools-tenant-context`.
- T3 [S2,S3,S4,S5,S6,S7] inline — verified; seed, prompts, affected references, documentation and final verification. Independent verifier: all S1-S7 met after one bounded correction. Commit: this work unit, `feat/whatsapp-tools-tenant-context`.

## Log
### L1 — Original request (verbatim)
Actúa como arquitecto backend senior trabajando en el módulo WhatsApp Bot de Nexo Comercial. Vamos a ejecutar las Fases 1 y 2 de la auditoría multi-tenant sobre las herramientas del agente (`backend/src/ai/**`, `backend/src/repositories/**`, `backend/prisma/seed/dev/ai-module.seed.ts` y tests asociados).

IMPORTANTE ANTES DE EDITAR:
- Revisa todas las referencias existentes en el repositorio (orquestador, prompts, seeds, tests y registros de tools) para no dejar imports rotos ni referencias colgantes.
- NO modifiques el esquema de Prisma (`schema.prisma`) ni renombres tablas/modelos de BD en esta fase (por ejemplo, si el modelo en Prisma se llama `Citizen`, sigue usándolo internamente pero expón la capa de tools con terminología comercial `Contact` donde corresponda).
- Mantén el aislamiento multi-tenant fail-closed (`runWithTenant` / `requireTenantId()`).

Ejecuta los siguientes cambios de forma ordenada:

### 1. Inyección de contexto de sesión en `InternalToolRunner`
- Extiende el contexto de ejecución de `InternalToolRunner` para inyectar automáticamente los identificadores de la sesión activa resueltos por el servidor: `tenantId`, `conversationId`, `citizenId` (o `contactId`) y `phone`.
- Elimina `conversationId`, `citizenId` y `phone` de los schemas de entrada (Zod / JSON Schema) que ve el LLM en todas las tools de conversación y perfil. Las tools deben leer estos valores exclusivamente del contexto de ejecución, nunca de los argumentos del modelo.
- Verifica el punto de llamada del orquestador hacia `InternalToolRunner` para asegurarte de que siempre pasa este contexto completo.

### 2. Eliminación de tools municipales y huérfanas
- Elimina por completo las siguientes tools, sus registros en `InternalToolRunner`, sus referencias en `ai-module.seed.ts`, en prompts y en tests:
  1. `getMunicipalInfo` (`backend/src/ai/tools/get-municipal-info.tool.ts`)
  2. `getWeeklyEvents` (`backend/src/ai/tools/get-weekly-events.tool.ts`)
  3. `sendMessage` (`backend/src/ai/tools/send-message.tool.ts`) — confirma antes que ningún servicio fuera del agente IA dependa de este archivo; si el outbox no lo usa, elimínalo.

### 3. Consolidación del flujo de registro de contactos
- Fusiona `createCitizen` y `updateCitizenProfile` en una sola tool llamada `upsertContactProfile` (archivo `upsert-contact-profile.tool.ts`):
  - Usa `phone` y `citizenId` desde el contexto del runner.
  - Si el contacto no existe en el tenant, lo crea (respetando unicidad `(tenantId, phone)`); si ya existe, actualiza solo los campos enviados (`name`, `lastName`, `neighborhood`, `codigoPostal`, `email`, `interests`, `consentGiven`).
  - Mantiene la resolución de dirección vía `CitizensService.resolveAddress` cuando se envíen colonia/CP.
  - Descripción clara para el LLM: "Crea o actualiza los datos de perfil del contacto actual en la conversación (nombre, correo, dirección, intereses o consentimiento)."
- Refactoriza `confirmCitizenRegistration` → renómbrala a `confirmContactRegistration` (o mantén compatibilidad si hay tests que exijan el key, documentándolo), leyendo `citizenId` y `conversationId` desde el contexto y validando explícitamente que el contacto pertenezca al `tenantId` activo antes de actualizar `leadStatus`.
- Conserva `validateNeighborhood` intacta, pero asegúrate de dejarla como tool opcional en el seed (solo en tópicos que capturen dirección).

### 4. Limpieza de cierres, departamentos y escalamiento
- **Consolidación de cierres:** Deja únicamente `closeTicket` expuesta al LLM (leyendo `conversationId` del contexto y aceptando solo `reason` y `summary`). Retira `closeConversation` del seed y del registro de tools del LLM (si algún flujo determinístico interno la necesita, muévelo a un servicio interno fuera de `ai/tools`).
- **`assignDepartment` (v2):**
  - Lee `conversationId` del contexto del runner; el LLM solo envía `departmentSlug`.
  - Corrige la descripción en el seed y en los prompts: elimina cualquier mención a `"Atención General usa \"general\""` y a `"departamento municipal"`. Nueva descripción sugerida: `"Transfiere la conversación a un departamento activo del negocio usando su slug exacto según los departamentos disponibles y valida su horario de atención."`
- **`escalateToHuman`:**
  - Lee `conversationId` del contexto del runner; el LLM solo envía `reason`.
  - Asegúrate de que desactive la IA (`aiActive = false`) igual que `assignDepartment` (verifica si ya lo hace y, si no, agrégalo).
  - Ajusta su descripción para diferenciarla claramente: `"Escala de inmediato la conversación a un agente humano cuando el usuario lo solicite explícitamente, muestre frustración o sea un caso fuera de alcance. No usar si corresponde transferir a un departamento específico."`

### 5. Rescate de `tagCitizen` → `tagContact`
- Renombra `tagCitizen` a `tagContact` (`tag-contact.tool.ts`).
- Lee `citizenId` desde el contexto del runner; el LLM solo envía `tags: string[]` (opcionalmente `source` fijo en `"ai"` desde el servidor, no desde el LLM).
- Corrige la llamada a `AuditService.log` para pasar `tenantId: requireTenantId()` de forma explícita.
- Regístrala en `InternalToolRunner` y agrégala en `ai-module.seed.ts` dentro de `ai_tools` y `ai_topic_tools` para los tópicos comerciales activos.

### 6. Endurecimiento multi-tenant en repositorios y tópicos
- Revisa los métodos de `CitizenRepository` y `DepartmentRepository` que hoy dependen solo de la extensión de Prisma (`findById`, `findByIdMinimal`, `updateCitizen`, `updateLeadStatus`, `listActive`, etc.) y añade `requireTenantId()` explícito en sus cláusulas `where` (o verifica que fallen de forma segura si faltara contexto).
- En `ai-module.seed.ts`, habilita al menos `escalateToHuman` y `closeTicket` en el tópico `soporte_humano` si ese tópico es procesado por el LLM.

### 7. Verificación obligatoria al terminar
1. Actualiza o agrega pruebas unitarias para:
   - `InternalToolRunner` (verificando que el contexto de sesión se inyecta y sobrescribe cualquier intento del LLM de pasar `conversationId`/`phone`/`citizenId`).
   - `upsertContactProfile`, `tagContact` y `assignDepartment`.
   - Aislamiento multi-tenant (un tenant no puede leer, etiquetar ni actualizar un contacto de otro tenant).
2. Ejecuta el build/typecheck (`npm run build` o `tsc --noEmit`) y la suite de tests del backend.
3. Muéstrame un resumen final con:
   - Lista de archivos creados, modificados y eliminados.
   - Tabla del nuevo inventario de tools activas y sus schemas finales.
   - Resultado de compilación y tests.

### L2 — Exploration and safety boundaries
- Read-only explorer mapped orchestration → ToolRunner → InternalToolRunner; parent confirmed context is dropped in executeWithTimeout.
- Existing unrelated modifications: `AGENTS.md`, `.atl/skill-registry.md`, `.atl/.skill-registry.cache.json`; preserve and exclude.
- No remote execution, database migration, seed execution or publishing authorized/needed.
- Test-first applies to deterministic backend behaviors. Keep fixtures/scratch outside repository. No new dependencies.

### L3 — Implementation and observed checks
- Session/explicit-repository regression: observed RED (7 failures), then GREEN (7 passes). Registry stale-schema regression: observed RED (1 failure), then contract checks GREEN (28 tests across 4 suites).
- Source typecheck passed. Seed typecheck exposed widened enum literals; corrected to literal types; recheck delegated.
- Full backend verification delegated to a command-only worker. The default Jest suite excludes PostgreSQL tests; no database seed or migration executed.
- RDD mode is globally off (observed `gentle-ai review mode status`); no review lifecycle or mode changes.
- `aiActive` is an output flag, not a Prisma column. Escalation persists existing `Conversation.botEnabled=false` and `attendanceMode=human`.
- One focused prompt-header assertion failed; baseline comparison requested before attributing causality. No unrelated prompt-policy change authorized.

### L4 — Verification and restart recovery
- Command worker observed source typecheck, seed typecheck, test typecheck, lint and build exit 0. Full Jest: 201 suites passed, 4 failed, 1 skipped; 1980 tests passed, 13 failed, 2 skipped.
- Baseline reproduction proved one stale prompt-header assertion pre-existing; the other failures were affected session fixtures/filter expectations and an incorrect replacement of the retired closure-tool test with confirmation semantics.
- One correction batch updated affected tests, not production prompt policy. All four affected suites rechecked: 72/72 tests passed. Parent source typecheck and scoped diff whitespace check passed.
- Independent verifier observed 22 passing probes covering identity spoofing, cross-tenant read/update/tag denial, rejected-operation state preservation, profile fields, runner paths and tool dispatch.
- Independent verification remained incomplete: positive/ambiguous address probes, baseline compatibility and independent compilation. A package-manager invocation attempted installation in isolated scratch; no workspace mutation observed.
- User requested continuation after server restart without repeating completed work. Repository changes are intact; temporary verification directories were lost. Resume only missing probes using direct local Node/Jest/TypeScript entry points, no package managers, network, installs, seeds or migrations.

### L5 — Independent closure and durable probes
- Direct-node continuation completed missing baseline/current comparisons, two address probes and independent source/seed typechecks. Baseline compatibility 4/4; current initially 3/4.
- One reproduced blocker B1: the registry rewrote persisted public tool names to internal dispatch keys. Removed only that overwrite; safe input-schema/description overlays remain.
- Independent B1 recheck: 2/2 registry compatibility probes passed; S1-S7 all met. PostgreSQL remains explicitly unverified.
- Added durable session (22), address (2) and compatibility (4) regression probes. Integration run: three suites, 28/28 passed. Fixed two fixture-only type errors; complete test typecheck and focused ESLint passed afterward.
- Full-suite proof and rechecks are distinct executions, not a new full-green run. Two pre-existing skipped tests depend on the Pub/Sub emulator.
- Source schema/migrations unchanged; scoped whitespace check passed. Owned verifier scratch removed; previous scratch directories were already lost at restart.
- Detailed changed-file inventory and honest check results: `docs/saas/whatsapp-agent-tools.md`. Implementation is verified locally; delivery strategy must be selected before any commit because the coherent removal/consolidation exceeds the advisory review budget. No publishing authorized.

### L6 — User-selected local delivery
- Offered selection accepted verbatim: “Una entrega local (Recomendado)”.
- Accepted effect: “Crear un único commit coherente en la rama actual, aceptando el tamaño excepcional de la retirada y consolidación.”
- Strategy: exception-ok. The single dependent tool/seed transition, retired implementations/tests, regression coverage and documentation travel together; no artificial code/test/docs split.
- Observed staged delta: approximately 7.3k authored changed lines (additions plus deletions), dominated by retired implementations/tests and seed consolidation; 65 Git entries including two renames.
- Work-unit subject: `fix(ai): scope contact tools to server-owned tenant sessions`. Its branch ref above identifies the commit; the exact resulting hash is recorded in the session summary after commit creation.
- Rollback boundary: this work unit's tool/session wiring, repository guards, seed/contracts, tests and associated documentation; no schema or data migration to reverse. Runtime boundary: isolated deterministic tool execution, no live DB or external provider calls.
- Source normalization and applicable checks completed before delivery. Unrelated pre-existing `AGENTS.md` and `.atl/` changes remain excluded. No push, PR, merge or release authorized.

### L7 — Requested publication
- Follow-up user request (verbatim): “Publica la rama y genera el PR”.
- Local configured destination: `origin`, `Andejecruher/nexo-comercial`; cached default branch: `main`. No project PR template exists.
- Publication and PR creation requested; exact authorization for the configured SSH credential/session and GitHub CLI session must be resolved before any remote operation. No force push, merge or release requested.
