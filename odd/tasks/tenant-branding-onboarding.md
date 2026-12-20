# Tenant branding onboarding
Branch: `fix/tenant-branding-onboarding` · Delivery: `ask-on-risk` (local only) · Forecast: approximately 550 authored lines, actual implementation: 847.
Runner: Jest and isolated PostgreSQL (backend), Vitest (frontend), TypeScript and scoped ESLint/Prettier.

## Specs

S1. “Crea el registro en `tenant_memberships` vinculando al usuario owner con el nuevo tenant y asignándole el rol de super admin.” “Crea el registro en `user_roles` con los datos necesarios para vincular al usuario, su rol y el tenant.” “Asegura atomicidad: si falla la inserción en alguna de estas tablas, toda la transacción de aprovisionamiento debe hacer rollback.” Blocked: the requested existing role grants global platform authority; do not assign it to a registrant.

S2. “Implementa (o ajusta si ya existe parcialmente) un endpoint autenticado y validado en `backend/src/routes/tenants.routes.ts` (registrado en `backend/src/routes/index.ts`), `backend/src/controllers/tenants.controller.ts` y su lógica en el servicio correspondiente para crear/actualizar (`upsert`) el registro en `tenant_branding` del tenant del usuario autenticado.” “Asegura que solo un usuario con permisos de owner/super admin de ese tenant pueda modificar su branding y valida los formatos de los campos (colores, URLs, etc.).” Accept only the existing managed logo upload, not a client-supplied storage key or URL.

S3. “En `frontend/lib/registro/model.ts` y `frontend/lib/registro/http.ts`, agrega los tipos, validaciones y funciones de llamada a la API necesarios para consultar y guardar `tenant_branding`.” “En `frontend/components/onboarding/OwnerWelcome.tsx` (y `frontend/app/onboarding/welcome/page.tsx` si se requiere carga inicial o redirección), agrega la sección/paso de configuración de marca con los campos de `tenant_branding`.” “Incluye vista previa visual en tiempo real (o feedback claro de colores/logo si aplica), estados de carga, manejo de errores de validación y, tras guardar exitosamente, habilita/redirige el acceso a la plataforma.” The dashboard transition is blocked by S1/S5; persist and display branding completion without bypassing panel authorization.

S4. “No rompas el flujo actual de registro en `RegisterForm.tsx` ni `register/page.tsx`.” “Sigue el estilo, patrones de manejo de errores y convenciones de TypeScript del proyecto.” “Al finalizar los cambios, ejecuta las validaciones correspondientes (`npm run typecheck`, pruebas automatizadas o checks de formato disponibles) y dime exactamente qué archivos modificaste y qué pruebas realizaste.”

S5. “debe poder acceder a todos los modulos del rol super_admin ya que este es el rol que le daremos al owner” (2026-12-19). Blocked without a separate tenant-scoped authorization contract; global tenant administration, global RBAC, and system operations cannot be granted in self-service registration.

## Tasks

- T1 · S1/S5 · inline decision (existing authorization mapped) · blocked · no commit.
- T2 · S2/S4 · inline (one shared owner authorization and storage flow) · verified · `0245d0a`, correction `dbe3b20` · Risk: item 2 (tenant owner mutation boundary).
- T3 · S3/S4 · inline (depends on T2 HTTP contract) · branding verified, dashboard transition blocked by T1 · `16f2a36`.

## Log

L1 (2026-12-19), original request:

> Necesito que corrijas y completes el flujo de creación de tenant y onboarding en el proyecto **Nexo Comercial**, atendiendo los dos siguientes requerimientos:
>
> ### 1. Backend: Creación de `tenant_memberships` y `user_roles` en el registro
> Al registrar un nuevo tenant/owner desde el flujo de registro, actualmente no se están creando las relaciones necesarias para otorgarle permisos de super admin al creador del espacio de trabajo.
> - Revisa el esquema de base de datos / migraciones / modelos para confirmar las columnas exactas y restricciones de las tablas `tenant_memberships`, `user_roles` y el catálogo de roles (cómo se identifica exactamente el rol de `super_admin` o equivalente en este proyecto).
> - Dentro de la misma transacción en `backend/src/services/tenants/tenant-provisioning.service.ts` (o donde se orqueste el alta del tenant y del usuario owner):
>   - Crea el registro en `tenant_memberships` vinculando al usuario owner con el nuevo tenant y asignándole el rol de super admin.
>   - Crea el registro en `user_roles` con los datos necesarios para vincular al usuario, su rol y el tenant.
> - Asegura atomicidad: si falla la inserción en alguna de estas tablas, toda la transacción de aprovisionamiento debe hacer rollback.
> - Verifica si alguna respuesta de `tenants.controller.ts` o validación en `tenants.routes.ts` necesita ajustarse para reflejar esta información.
>
> ### 2. Onboarding: Configuración inicial de `tenant_branding`
> Actualmente en `/register` no se solicitan los datos de `tenant_branding`. Queremos agregar este paso en el **onboarding** (en `OwnerWelcome` / `/onboarding/welcome`), de modo que el usuario configure su marca y, una vez guardada, pueda acceder a la plataforma.
> - **Backend:**
>   - Revisa la estructura exacta de la tabla `tenant_branding` en el esquema/migraciones.
>   - Implementa (o ajusta si ya existe parcialmente) un endpoint autenticado y validado en `backend/src/routes/tenants.routes.ts` (registrado en `backend/src/routes/index.ts`), `backend/src/controllers/tenants.controller.ts` y su lógica en el servicio correspondiente para crear/actualizar (`upsert`) el registro en `tenant_branding` del tenant del usuario autenticado.
>   - Asegura que solo un usuario con permisos de owner/super admin de ese tenant pueda modificar su branding y valida los formatos de los campos (colores, URLs, etc.).
> - **Frontend:**
>   - En `frontend/lib/registro/model.ts` y `frontend/lib/registro/http.ts`, agrega los tipos, validaciones y funciones de llamada a la API necesarios para consultar y guardar `tenant_branding`.
>   - En `frontend/components/onboarding/OwnerWelcome.tsx` (y `frontend/app/onboarding/welcome/page.tsx` si se requiere carga inicial o redirección), agrega la sección/paso de configuración de marca con los campos de `tenant_branding`.
>   - Incluye vista previa visual en tiempo real (o feedback claro de colores/logo si aplica), estados de carga, manejo de errores de validación y, tras guardar exitosamente, habilita/redirige el acceso a la plataforma.
>
> ### Archivos involucrados
> Revisa estos archivos antes de proponer o aplicar cambios (nota: revisa también el esquema de BD/migraciones y cualquier archivo de tipos o middlewares de auth relacionado):
> - `frontend/app/onboarding/welcome/page.tsx`
> - `frontend/components/onboarding/OwnerWelcome.tsx`
> - `frontend/app/(auth)/register/page.tsx`
> - `frontend/components/register/RegisterForm.tsx`
> - `frontend/lib/registro/model.ts`
> - `frontend/lib/registro/http.ts`
> - `backend/src/routes/index.ts`
> - `backend/src/routes/tenants.routes.ts`
> - `backend/src/controllers/tenants.controller.ts`
> - `backend/src/services/tenants/tenant-provisioning.service.ts`
>
> ### Restricciones y verificación
> - No rompas el flujo actual de registro en `RegisterForm.tsx` ni `register/page.tsx`.
> - Sigue el estilo, patrones de manejo de errores y convenciones de TypeScript del proyecto.
> - Al finalizar los cambios, ejecuta las validaciones correspondientes (`npm run typecheck`, pruebas automatizadas o checks de formato disponibles) y dime exactamente qué archivos modificaste y qué pruebas realizaste.

L2 (2026-12-19): “debe poder acceder a todos los modulos del rol super_admin ya que este es el rol que le daremos al owner”

L3: Baseline `9e2ffcd`. The owner membership already commits in the provisioning transaction without a role. `roles` and `role_permissions` are global; auth serializes role names, and `SUPER_ADMIN` can enter the system context without selecting a tenant. Keep S1/S5 blocked, not silently substituted with a differently named role.

L4: RED: the owner PUT returned 404 instead of 400 (Jest); the welcome had no `Color principal` field (Vitest). GREEN: 52 backend focused checks, 4 PostgreSQL tests on a disposable PostgreSQL 16 DB with all 64 migrations, and 4 frontend focused checks passed. Per-package `npm run typecheck`, ESLint/Prettier on touched TypeScript, and `git diff --check` passed. The two existing registration HTTP tests failed identically on the exported `9e2ffcd` baseline because the test fixture has an empty password. The frontend structure check already failed on `RegisterForm.tsx -> lib/registro/model.ts` before the welcome implementation. Broad suites and an independent authorization check remain pending.

L5: Broad Jest: 1,860 passed, 1 failed, 2 skipped; the invited-membership expectation failed identically at `9e2ffcd`. Broad Vitest: 664 passed, 4 failed; both registration failures and both landing `IntersectionObserver` failures reproduced on the base. Frontend structure: 3 passed, 1 existing failure. Independent verifier launched. The extra backend `typecheck:test` identified four fixture assignments affected by the new nullable column (fix after the verifier completes) plus existing failures in unrelated suites.

L6: Independent verifier confirmed tenant isolation and did not authorize global roles. Persisted its owner/unsafe-field probe; updated nullable-column fixtures. Final focused Jest: 65 passed; production typechecks still pass; the optional test typecheck retains 17 identical unrelated baseline diagnostics. The backend review corroborated a possible late-commit logo deletion. Reproduced RED (published logo returned 404), corrected by retaining uploads when the save outcome is unknown, then observed six passing real-PostgreSQL tests. Native targeted validation approved and exact acknowledgement consumed the backend review authority. Follow-ups (non-blocking): explicit concurrent first-save and ownership-revocation-during-upload coverage, and reconciliation of uploads retained after an uncertain rollback. Backend work exceeded the work-unit line heuristic to keep its migration, security boundary, documentation and real-DB regression in the same unit.

L7: Frontend `16f2a36` assessed `medium` / `under_budget`, so no separate native review was due. No source changes to `/register`, panel entry guards or any pre-existing dirty file. The branch was not published. Open decision for a follow-up: define the tenant-scoped operational permissions before provisioning a role assignment or enabling the panel for newly registered owners.
