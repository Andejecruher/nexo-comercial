# Hybrid AI tool isolation and Frankfurter smoke test
Branch: `feat/ai-tools-hybrid` · Base: `23ea6bd` · Delivery: `ask-on-risk`; forecast ~550–750 authored lines.
Runner: backend Jest, real local PostgreSQL, and unauthenticated Frankfurter GET.

## Specs

S1. “Verifica que todo seeder de ejemplo/dev use únicamente `ensureGlobalInternalTools` y `default-commercial-ai.template.ts` para las herramientas internas.” “Conserva intacta la paridad 1 a 1 con las 10 tools internas de `backend/src/ai/registry/internal-tool.catalog.ts` y `ensureGlobalInternalTools`.” “**NO** desactive ni borre tools `kind = 'external'` (solo debe tocar `kind = 'internal'`).”

S2. “Las 10 tools `kind = 'internal'` (`tenantId = null`) deben estar disponibles para TODOS los tenants existentes y nuevos (tanto vía API como en el orquestador/runner).” “Cualquier tool futura creada por un tenant (`kind = 'external'` o custom) debe llevar obligatoriamente `tenantId = requireTenantId()` desde contexto (nunca del body/LLM) y ser invisible para cualquier otro tenant.” “Al consultar tools disponibles de un tenant, devolver únicamente `(kind = 'internal' AND tenantId IS NULL) OR tenantId = requireTenantId()`.”

S3. “Un tenant NO puede crear tools con `kind = 'internal'` ni con `tenantId = null`.” “Un tenant NO puede editar, desactivar ni eliminar tools globales internas (`tenantId IS NULL`) ni tools pertenecientes a otro tenant.” “Al asociar una `toolId` a un tópico de Tenant A, validar que esa tool sea global interna o pertenezca a Tenant A (bloquear cualquier intento de vincular por UUID una tool de Tenant B).” “Al cargar/ejecutar tools en el orquestador y runners, validar nuevamente que cada tool pertenezca al tenant activo o sea global interna.” “No edites migraciones ya aplicadas. Si hace falta ajustar `schema.prisma`, crea una migración forward-only.”

S4. “una petición HTTP `GET` segura hacia una API pública con parámetros del LLM” “con timeout acotado (ej. 5s).”

S5. “`NODE_ENV !== 'production'`” “**nunca** dentro de `TenantProvisioningService.provision` cuando `includeDemoContent: false`” “`getExchangeRate`” “`GET https://api.frankfurter.app/latest` con parámetros `from` (ej. `"USD"`), `to` (ej. `"MXN"`) y `amount` (número opcional, default `1`).” “Consulta el tipo de cambio vigente entre dos monedas (por ejemplo USD a MXN o EUR a MXN) para dar equivalencias aproximadas al cliente.” “Asóciala en `ai_topic_tools` únicamente al tópico `ventas_y_pedidos` del tenant de desarrollo.” The user approved the canonical `https://api.frankfurter.dev/v1/latest` destination in L7; the query contract is unchanged.

S6. “Tenant A y Tenant B ven las 10 tools internas globales; Tenant A ve y puede ejecutar `getExchangeRate`, pero Tenant B **no** la ve al listar, **no** puede vincularla por UUID a sus tópicos y **no** puede ejecutarla.” “Test determinístico (con HTTP mockeado en Jest para no depender de internet en CI) validando que el runner externo construye la URL/query correctamente, parsea la respuesta JSON y maneja timeout/error HTTP limpiamente.” “`https://api.frankfurter.app/latest?from=USD&to=MXN&amount=100`” “Corre `prisma generate`, migración (si hubo), `tsc --noEmit` (backend y tests), `lint`, `build` y la suite completa de Jest.” The live smoke uses the authorized canonical destination with the original query.

## Tasks

- T1 · S1 · inline · Audit seed inventory and protect non-internal tools during cleanup · RED reproduced; 4 focused tests GREEN; commit pending.
- T2 · S2–S3, S6 · inline · Enforce hybrid ownership and topic/runtime isolation · focused Jest and PostgreSQL GREEN; independent verification met; commit pending · Risk: items 1–2.
- T3 · S4, S6 · inline · Safely pass GET arguments through the existing external runner · RED/GREEN, live HTTPS, and scoped independent recheck GREEN; commit pending · Risk: item 2.
- T4 · S5–S6 · inline · Seed the dev-only tool and verify all layers · scoped seed and canonical live smoke GREEN; commit pending.

## Log

### L1

Actúa como arquitecto backend senior en Nexo Comercial. Vamos a ejecutar una auditoría con correcciones sobre los seeders de datos de ejemplo, el modelo híbrido multi-tenant de `ai_tools` (globales internas vs. externas por tenant) y la creación de una herramienta externa de prueba usando una API pública para verificar el flujo completo.

IMPORTANTE ANTES DE EDITAR:
- Inspecciona primero: `backend/prisma/schema.prisma`, `backend/prisma/seed/**`, `backend/src/database/prisma-tenant.extension.ts`, `backend/src/ai/**` (incluyendo runners de tools externas si ya existen), `backend/src/repositories/**` y todos los controllers/services/routes que gestionen `ai_tools` y `ai_topic_tools`.
- No edites migraciones ya aplicadas. Si hace falta ajustar `schema.prisma`, crea una migración forward-only.
- Conserva intacta la paridad 1 a 1 con las 10 tools internas de `backend/src/ai/registry/internal-tool.catalog.ts` y `ensureGlobalInternalTools`.

Ejecuta estas 5 fases en orden:

### 1. Auditoría y alineación de TODOS los seeders de datos de ejemplo
- Revisa todos los archivos dentro de `backend/prisma/seed/**` que creen, actualicen o referencien `ai_tools`, `ai_topic_tools` o nombres de tools en prompts.
- Verifica que todo seeder de ejemplo/dev use únicamente `ensureGlobalInternalTools` y `default-commercial-ai.template.ts` para las herramientas internas.
- Si encuentras algún seeder paralelo creando tools internas obsoletas, duplicadas o con descripciones distintas a `internal-tool.catalog.ts`, alinéalo o elimina el duplicado.

### 2. Auditoría y endurecimiento del modelo híbrido de `ai_tools`
Analiza y asegura que el modelo de visibilidad en BD, repositorios, servicios, API y runtime cumpla estas reglas sin excepciones:
1. **Disponibilidad global de internas:** Las 10 tools `kind = 'internal'` (`tenantId = null`) deben estar disponibles para TODOS los tenants existentes y nuevos (tanto vía API como en el orquestador/runner).
2. **Aislamiento estricto de tools por tenant:** Cualquier tool futura creada por un tenant (`kind = 'external'` o custom) debe llevar obligatoriamente `tenantId = requireTenantId()` desde contexto (nunca del body/LLM) y ser invisible para cualquier otro tenant.
3. **Listado / Lectura:** Al consultar tools disponibles de un tenant, devolver únicamente `(kind = 'internal' AND tenantId IS NULL) OR tenantId = requireTenantId()`.
4. **Creación / Edición / Borrado:**
   - Un tenant NO puede crear tools con `kind = 'internal'` ni con `tenantId = null`.
   - Un tenant NO puede editar, desactivar ni eliminar tools globales internas (`tenantId IS NULL`) ni tools pertenecientes a otro tenant.
5. **Vinculación (`ai_topic_tools`) y Ejecución (Runtime):**
   - Al asociar una `toolId` a un tópico de Tenant A, validar que esa tool sea global interna o pertenezca a Tenant A (bloquear cualquier intento de vincular por UUID una tool de Tenant B).
   - Al cargar/ejecutar tools en el orquestador y runners, validar nuevamente que cada tool pertenezca al tenant activo o sea global interna.

Si detectas brechas en repositorios, servicios, rutas o en `schema.prisma` / `prisma-tenant.extension.ts`, corrígelas ahora.

### 3. Revisión del runner de herramientas externas (`kind = 'external'`)
- Inspecciona cómo el backend ejecuta actualmente tools con `kind = 'external'` (cliente HTTP, interpolación de parámetros/query/body, timeout, manejo de errores y validación básica contra SSRF/URLs privadas).
- Si falta alguna pieza mínima para ejecutar una petición HTTP `GET` segura hacia una API pública con parámetros del LLM (o si el orquestador aún no enruta `kind = 'external'` hacia el runner externo), impleméntala siguiendo la arquitectura del proyecto y con timeout acotado (ej. 5s).

### 4. Creación de herramienta externa de prueba para un solo tenant (API Pública)
- Crea en el seed de desarrollo/datos de ejemplo (con guard estricto `NODE_ENV !== 'production'` y **nunca** dentro de `TenantProvisioningService.provision` cuando `includeDemoContent: false`) una herramienta externa de prueba perteneciente únicamente al tenant de desarrollo:
  - `kind`: `'external'`
  - `tenantId`: ID del tenant de desarrollo (NUNCA `null`).
  - Nombre/key sugerido: `getExchangeRate` (o el formato de identificador que use `ai_tools` para externas).
  - API pública (sin API key): **Frankfurter** — `GET https://api.frankfurter.app/latest` con parámetros `from` (ej. `"USD"`), `to` (ej. `"MXN"`) y `amount` (número opcional, default `1`).
  - Descripción clara para el LLM: `"Consulta el tipo de cambio vigente entre dos monedas (por ejemplo USD a MXN o EUR a MXN) para dar equivalencias aproximadas al cliente."`
  - Asóciala en `ai_topic_tools` únicamente al tópico `ventas_y_pedidos` del tenant de desarrollo.
  - Asegúrate de que la auto-limpieza de tools obsoletas en `ai-module.seed.ts` **NO** desactive ni borre tools `kind = 'external'` (solo debe tocar `kind = 'internal'`).

### 5. Pruebas y verificación obligatoria
1. **Tests unitarios / integración (Jest):**
   - **Visibilidad híbrida:** Tenant A y Tenant B ven las 10 tools internas globales; Tenant A ve y puede ejecutar `getExchangeRate`, pero Tenant B **no** la ve al listar, **no** puede vincularla por UUID a sus tópicos y **no** puede ejecutarla.
   - **Protección de escritura:** Tenant A no puede crear `kind = 'internal'`, ni editar/borrar una tool global interna, ni editar/borrar una tool de Tenant B.
   - **Ejecución de tool externa:** Test determinístico (con HTTP mockeado en Jest para no depender de internet en CI) validando que el runner externo construye la URL/query correctamente, parsea la respuesta JSON y maneja timeout/error HTTP limpiamente.
2. **Prueba real en vivo (smoke check fuera de Jest):**
   - Ejecuta el seed actualizado en dev y realiza una verificación puntual (script corto o invocación controlada) contra `https://api.frankfurter.app/latest?from=USD&to=MXN&amount=100` a través del runner externo para confirmar que responde con datos reales de extremo a extremo.
3. **Checks estándar:**
   - Corre `prisma generate`, migración (si hubo), `tsc --noEmit` (backend y tests), `lint`, `build` y la suite completa de Jest.

### Reporte final requerido
Muéstrame un resumen estructurado con:
1. **Auditoría de seeders:** qué seeders se revisaron y qué se alineó.
2. **Matriz de aislamiento de `ai_tools`:** estado antes y después para cada uno de los 5 puntos de la Fase 2.
3. **Herramienta externa `getExchangeRate`:** cómo quedó configurada en BD, resultado del smoke check real contra Frankfurter y confirmación de que está aislada al tenant de desarrollo.
4. **Archivos creados/modificados y resultado de compilación y tests.**

### L2

The working tree had pre-existing seeder, onboarding, and skill-index changes. Preserve them and keep them out of authored commits. No prior migration may be edited. CodeGraph map and narrow source inventory confirmed that `dev/ai-module.seed.ts` is the only seed with direct tool operations; it uses the shared catalog and commercial template. A UUID-only retirement write remains a gap. PostgreSQL link FKs do not compare owners. The existing external dispatch drops GET parameters.

### L3

T1: the seed contract test first reproduced the unscoped retirement write; the focused Jest suite then passed 4/4. The retirement scan, tool update, and link update now select internal tools only. A read-only preflight on local dev PostgreSQL found zero rows with mismatched kind/owner and zero cross-owner links.

### L4

T2: hybrid filter and internal-create regressions reproduced before the extension change; 46 focused Jest tests then passed. PostgreSQL migration 72 applied cleanly in a separate local database. The tenant isolation and onboarding suites passed 9 tests, and the API/ownership integration passed, including atomic link replacement and PostgreSQL rejection of a foreign tool link.

T3: before the fix the runner sent the bare URL instead of the three requested query parameters. Its focused Jest suite now passes URL/JSON, default value, timeout, HTTP failure, ownership, and POST compatibility checks.

T4: a repeatable synthetic development seed completed in the isolated local database. SQL confirmed 10 active global internal tools and exactly one link: `demo|ventas_y_pedidos|external|GET|5000`. The live invocation through the runner returned HTTP 301; a no-follow header check of the exact requested destination confirmed `Location: https://api.frankfurter.dev/v1/latest?from=USD&to=MXN&amount=100`. The redirect was not followed and no rate was inferred. The switch to the canonical hostname requires the user's authorization.

### L5

An isolated `core`-only seed exposed an additional catalog gap: 0 global tools before the fix, 10 global internal tools and 0 externals after reusing `ensureGlobalInternalTools` in the core entrypoint. Backend compile/build and both typechecks passed. One Jest expectation still asserted the previous controller-owned nested write and was updated to the repository contract verified on real PostgreSQL. Lint and the configured Jest suite were relaunched after correcting the reported test-only lint findings; results are pending.

### L6

The rerun exited 0 for backend lint (one existing warning in `src/database/prisma.ts`) and the configured backend Jest suite (213 suites and 2,050 tests passed; one suite and two tests skipped). The core seed entrypoint was verified separately on isolated PostgreSQL, because it changed during the rerun and is not part of its lint target. The Frankfurter destination authorization is still pending.

### L7

Si adelante esta autorizado

The user authorized configuring the canonical Frankfurter endpoint and executing the anonymous GET directly, without enabling redirects.

After re-running the development seed, `pnpm --dir backend exec ts-node --project prisma/seed/tsconfig.json scripts/smoke-exchange-rate.ts` loaded the persisted sales topic and tool, then returned `{"date":"2026-12-24","USD":100,"MXN":1993.64}`. Focused recheck after the host change: four suites, 17 tests passed. No redirect was followed.

The final isolated DB read confirmed one canonical HTTPS tool linked to one demo sales topic and a 5000 ms timeout. A production seed invocation exited with the expected refusal; the local tool state hash was unchanged. Independent verification of the feature (Risk items 1 and 2) is running in a separate scratch copy.

### L8

The independent verifier found that explicitly providing `date` against a closed GET schema silently dropped the argument. RED reproduced on that input. The correction rejects undeclared keys before HTTP for `additionalProperties: false`, while keeping scalar keys for open schemas. The focused Jest and independent scratch recheck each passed six tests. Both final TypeScript checks passed, and the persisted Frankfurter smoke again returned 1,993.64 MXN for 100 USD. Final backend lint/build/full Jest are running on the corrected candidate.

### L9

Final backend checks passed: Prisma generate and isolated forward-only migrate deploy; backend and test typechecks; build; lint (one unchanged warning); full configured Jest (213 suites and 2,051 tests passed; one suite and two tests skipped). The focused PostgreSQL evidence covers ten tests across ownership/API, isolation, and tenant provisioning. Parent spot-checked lint and `git diff --check`. No commits or native candidate review were started. The clean baseline does not contain the canonical shared helper or the onboarding wiring, which were pre-existing working-tree changes and are needed for a self-contained delivery. Ask before including this pre-existing catalog and provisioning work in a delivery commit.
