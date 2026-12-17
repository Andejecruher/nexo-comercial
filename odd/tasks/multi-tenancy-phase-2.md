# Phase 2 — Multi-tenant isolation

Objective: implement the authorized Phase 2 incrementally; no operational isolation is assumed. Branch: `develop`, baseline `4ff5f20`.
Delivery: `ask-on-risk`, local checkpoints only, no publishing or branch changes. Forecast: substantially over 400 authored lines. Runners: backend Jest, real PostgreSQL Jest, frontend Vitest; existing package scripts.

## Specs

- S1: "Esta tarea debe producir cambios funcionales en el repositorio, no limitarse a generar recomendaciones o documentación."
- S2: "Trabajar sobre la rama actual." "No sobrescribir cambios del usuario." "No realizar push, merge ni despliegues sin autorización." "No aplicar migraciones en producción."
- S3: "Verificar el estado real de estas implementaciones antes de comenzar." "Obtener el inventario real desde el repositorio." "Crear una matriz completa con todos los modelos existentes."
- S4: "Implementar TenantMembership como relación entre User y Tenant si todavía no existe." "La membresía será la fuente de verdad para determinar si un usuario tiene acceso a un tenant." "Un usuario podrá pertenecer a múltiples tenants."
- S5: "El Owner registrado en las fases anteriores deberá disponer de una membresía asociada." "No eliminar ownerId sin diseñar una migración y verificar su uso." "El Owner de una empresa nunca deberá convertirse automáticamente en superusuario global."
- S6: "No crear un sistema RBAC paralelo sin necesidad." "Los roles operativos deberán pertenecer al tenant correspondiente." "Un usuario no puede recibir roles de otra empresa."
- S7: "Implementar una estrategia incremental de tipo expand, migrate, validate, contract." "No modificar migraciones previamente aplicadas." "No utilizar prisma migrate reset." "No utilizar prisma db push como sustituto de migraciones."
- S8: "Crear un mecanismo de backfill:" "Explícito." "Repetible." "Idempotente." "Auditable." "Con modo dry-run." "Capaz de reportar registros sin propietario definido." "No inventar propietarios, correos electrónicos ni asociaciones."
- S9: "No es suficiente agregar una clave foránea hacia Tenant." "Las relaciones entre entidades operativas deben impedir referencias cruzadas entre empresas."
- S10: "Implementar un mecanismo centralizado para resolver el contexto de cada operación." "Nunca confiar directamente en un tenantId proporcionado por el cliente." "No utilizar variables globales mutables." "No utilizar el tenant inicial como fallback para solicitudes sin contexto."
- S11: "La selección de un tenant mediante slug, encabezado HTTP o parámetro de ruta únicamente será una solicitud de contexto." "El servidor deberá comprobar la pertenencia real del usuario." "Utilizar una política de denegación por defecto."
- S12: "Reutilizar el sistema JWT actual." "Evitar que un refresh token permita recuperar privilegios revocados." "Separar la administración de plataforma de la operación de una empresa."
- S13: "Auditar todos los repositorios." "No permitir que filtros enviados por el usuario sobrescriban tenantId." "No confiar exclusivamente en una extensión automática como frontera de seguridad."
- S14: "No considerar terminado un módulo hasta validar sus rutas, repositorios, relaciones y procesamiento asíncrono."
- S15: "No procesar eventos asociados a líneas desconocidas utilizando un tenant predeterminado." "Conservar el comportamiento actual de la integración con WhatsApp y de las campañas comerciales."
- S16: "Los workers no deben depender del contexto HTTP." "Evitar que un job de una empresa utilice credenciales, archivos o recursos de otra."
- S17: "Los canales, rooms y eventos deben impedir suscripciones cruzadas." "No permitir que un cliente se una a una room únicamente proporcionando su nombre."
- S18: "La clave de almacenamiento debe generarse desde el contexto autorizado." "No mover o eliminar archivos reales sin un plan verificable de migración."
- S19: "Las herramientas ejecutadas por agentes de IA deben heredar el TenantContext." "No permitir que un agente proporcione arbitrariamente otro tenantId para acceder a datos."
- S20: "Los endpoints públicos que correspondan a información de una empresa deben resolver el tenant de manera explícita." "Mantener la landing comercial global de Nexo Comercial."
- S21: "Evaluar la implementación de RLS como defensa adicional." "No declarar RLS implementado hasta verificarlo."
- S22: "No permitir impersonación silenciosa." "Mantener las restricciones de acceso administrativo."
- S23: "Al registrar una empresa, aprovisionar de forma consistente:" "Tenant." "TenantBranding." "Owner." "TenantMembership." "Roles iniciales." "Asignación del rol Owner." "Configuraciones mínimas necesarias." "Invitación de activación."
- S24: "No crear otro sistema de invitaciones si UserInvitation puede evolucionar de forma segura." "Distinguir activación global de cuenta y aceptación de membresía."
- S25: "Adaptar el frontend existente sin reconstruirlo." "El frontend debe obtener el tenant activo desde una respuesta autorizada del backend."
- S26: "Al cambiar de tenant:" "Validar el acceso en el backend." "Invalidar datos y caché de la empresa anterior." "Evitar que aparezcan temporalmente datos de la empresa anterior."
- S27: "Aplicar el branding registrado en TenantBranding al espacio de trabajo autenticado." "No modificar globalmente la marca de la landing." "Garantizar contraste accesible."
- S28: "Toda caché de información operativa debe incorporar el alcance del tenant y, cuando corresponda, del usuario."
- S29: "No retirar esas restricciones antes de garantizar el aislamiento." "Un tenant solamente podrá utilizar los módulos cuya adaptación multi-tenant esté verificada." "No cambiar automáticamente todos los tenants a active."
- S30: "Aplicar una política de denegación por defecto." "No devolver información sensible al indicar que un recurso pertenece a otro tenant."
- S31: "Incorporar tenantId en los eventos operativos cuando corresponda." "No registrar:" "Contraseñas." "Tokens JWT." "Tokens de invitación." "Access tokens de WhatsApp." "Secretos."
- S32: "Las pruebas negativas de aislamiento son obligatorias." "Debe demostrarse que rechaza operaciones sobre otras empresas."
- S33: "Utilizar PostgreSQL de pruebas." "No declarar exitoso el backfill de datos reales si solamente se verificó con datos sintéticos."
- S34: "TypeScript estricto." "Utilizar undefined para valores no definidos." "Respetar los requisitos explícitos de Prisma para operaciones sobre columnas nullable." "Evitar any." "No modificar pruebas para ocultar regresiones."
- S35: "Crear documentación bajo:" "docs/saas/multi-tenancy/" "Incluir diagramas Mermaid:" "Actualizar Swagger/OpenAPI."
- S36: "No realizar una modificación masiva de todos los archivos sin establecer checkpoints verificables." "No limitarse a agregar tenant_id al esquema Prisma."
- S37: "Si algún módulo no cumple los criterios de aislamiento, mantenerlo deshabilitado para nuevos tenants y reportarlo como pendiente."
- S38: "No afirmar que una prueba pasó si no fue ejecutada." "Documentar errores preexistentes y nuevas regresiones por separado."
- S39: "Al finalizar, entregar:" "Resultados reales de pruebas." "Matriz de aislamiento." "Riesgos." "Bloqueos." "Limitaciones." "Instrucciones de validación manual." "Plan de habilitación progresiva."
- S40: "No implementar todavía:" "Suscripciones comerciales." "Stripe." "Mercado Pago." "Facturación." "Planes comerciales." "Inventario." "Catálogo digital." "Dominios personalizados." "Nuevos módulos ajenos a esta fase." "Microservicios." "Bases de datos independientes por tenant." "No reincorporar módulos electorales eliminados anteriormente."
- S41: "No reinicies el proyecto, no repitas checkpoints completados y no reemplaces las implementaciones existentes sin una justificación técnica."
- S42: "Reanudar la verificación independiente de seguridad si el agente correspondiente está disponible."
- S43: "Si continúa indisponible, realizar una revisión técnica y pruebas negativas reproducibles, identificándolas explícitamente como una revisión no independiente."
- S44: "Mantener restringida la habilitación operativa de nuevos tenants."
- S45: "Utilizar un contexto tipado, centralizado y seguro." "No representar todos los contextos mediante un objeto ambiguo con propiedades opcionales."
- S46: "La identificación enviada por el cliente debe tratarse únicamente como una solicitud de contexto." "El servidor debe comprobar la membresía, el estado del usuario, el tenant solicitado y su estado antes de construir TenantContext."
- S47: "No confiar en permisos serializados en JWT durante toda su vigencia si ello permite mantener privilegios revocados."
- S48: "Seleccionar la alternativa con menor riesgo de regresión y mayor claridad de seguridad." "No duplicar innecesariamente el catálogo de permisos."
- S49: "No habilitar nuevos módulos operativos dentro de este checkpoint."
- S50: "Si la revisión independiente de seguridad continúa pendiente, identificar el checkpoint como implementado pero pendiente de aprobación de seguridad."
- S51: "No declarar la fase 2 completa."
- S52: "Seleccionar una estrategia principal y documentarla."
- S53: "La existencia de un permiso no deberá habilitar automáticamente un módulo operativo todavía no aislado."
- S54: "Los nuevos Owners no deben obtener privilegios globales."
- S55: "Ningún permiso o rol enviado por el cliente debe alterar el alcance autorizado."
- S56: "Una membresía suspendida debe bloquear las capacidades correspondientes aunque el usuario tenga una sesión JWT válida."
- S57: "No permitir que una sesión refrescada recupere privilegios revocados."
- S58: "Crear un ADR que documente:" "Estrategia de TenantContext." "Resolución del tenant." "Estrategia JWT." "Modelo RBAC seleccionado." "Compatibilidad con roles globales." "Política de denegación por defecto." "Restricciones temporales de módulos operativos."
- S59: "Los contextos concurrentes están aislados."
- S60: "Actualizar Swagger/OpenAPI si se incorporan o modifican endpoints."
- S61: "Dado que este checkpoint modifica autenticación y autorización, los fixtures antiguos relacionados con contraseñas deben revisarse cuidadosamente."
- S62: "Si corresponde corregirlos:" "Mantener la intención original de cada prueba." "Proporcionar los datos actualmente requeridos." "No debilitar las validaciones." "No eliminar expectativas de seguridad." "Documentar las modificaciones por separado."
- S63: "No modificar pruebas de frontend ajenas al alcance, salvo que exista una dependencia directa y justificada."
- S64: "No declarar que toda la suite está aprobada mientras existan fallos."
- S65: "Completar y verificar el aislamiento del CRM antes de comenzar la adaptación de mensajería y WhatsApp." "No reinicies el proyecto ni repitas implementaciones previamente realizadas."
- S66: "No realizar commit, push, merge ni despliegue sin autorización." "No ejecutar migraciones sobre bases de datos reales." "No ejecutar operaciones destructivas." "No utilizar prisma migrate reset." "No modificar pruebas únicamente para conseguir resultados favorables."
- S67: "Preservar el onboarding restaurado" "No volver a introducir un campo obligatorio de contraseña en el formulario público." "No cambiar invitationStatus a not_required para evitar el envío de correo." "Nunca enviar contraseñas temporales por correo ni incluirlas en logs o respuestas HTTP."
- S68: "Las operaciones tenant-scoped deberán requerir un contexto autorizado." "No permitir que undefined, parámetros ausentes o filtros vacíos provoquen consultas globales." "No permitir filtros del cliente que sobrescriban tenantId." "No utilizar un tenant predeterminado como fallback."
- S69: "Reutilizar TenantContext" "No crear un segundo mecanismo de contexto." "No construir contextos autorizados directamente desde el body, query parameters o encabezados no verificados."
- S70: "Validar la restricción compuesta tenantId + phone." "Revisar la semántica de unicidad cuando tenantId sea nullable." "Demostrar mediante PostgreSQL que:" "Tenant A y Tenant B pueden registrar el mismo teléfono." "Un mismo tenant no puede duplicar un teléfono cuando la regla de negocio lo impida." "Las búsquedas no recuperan contactos de otro tenant." "Los registros históricos sin asignación no son visibles para nuevos tenants."
- S71: "Impedir que:" "Un Citizen de Tenant A reciba un Tag de Tenant B." "Un usuario consulte etiquetas de otra empresa." "Una eliminación masiva afecte etiquetas de otro tenant." "Una relación Prisma connect o nested write omita la validación de pertenencia." "Las restricciones deben impedir referencias cruzadas directamente en PostgreSQL."
- S72: "Determinar qué representa funcionalmente Neighborhood." "No mantener una semántica ambigua de tenantId opcional que permita exponer datos privados como catálogo global." "Documentar la decisión y las pruebas correspondientes."
- S73: "Completar la clasificación y aislamiento de:" "Department." "DepartmentSchedule." "DepartmentScheduleInterval." "DepartmentScheduleException." "DepartmentExceptionInterval." "Los departamentos operativos deben pertenecer a la empresa correspondiente." "No existen relaciones cruzadas."
- S74: "No declarar aislado el CRM si un consumidor externo todavía puede acceder a sus datos sin autorización." "Adaptar dependencias mínimas cuando sea seguro." "En los demás casos, mantener bloqueados los caminos inseguros para nuevos tenants."
- S75: "Crear únicamente migraciones nuevas y aditivas cuando sean necesarias." "No editar migraciones aplicadas." "No utilizar Prisma validate como única evidencia de que PostgreSQL dispone de las restricciones necesarias." "Ejecutar las pruebas contra PostgreSQL real en un entorno desechable."
- S76: "Diseñar o completar el backfill de entidades CRM." "Dry-run por defecto." "Explícito." "Idempotente." "Auditable." "No asignar automáticamente todos los registros al primer tenant." "No determinar pertenencia mediante teléfonos, correos o nombres." "No ejecutar el backfill sobre información real."
- S77: "No habilitar el CRM automáticamente para Owners." "No ampliar tenant.workspace.read para permitir acceso a datos operativos." "La política de denegación por defecto debe mantenerse."
- S78: "No utilizar únicamente mocks de Prisma para demostrar restricciones reales de PostgreSQL." "Crear fixtures con:" "Tenant A." "Tenant B." "Owner A." "Owner B." "Usuario con membresía en ambos tenants." "Usuario sin membresía." "Usuario con membresía suspendida." "Administrador global autorizado." "Datos históricos sin asignar."
- S79: "Investigar los 22 fallos reportados." "Corregir los fallos directamente relacionados con onboarding, CRM o seguridad." "No desactivar pruebas ni debilitar assertions."
- S80: "Solicitar una revisión independiente mediante el agente o herramienta de seguridad disponible." "La revisión no debe limitarse a revisar los nuevos archivos." "Corregir los hallazgos críticos y altos." "No afirmar que la revisión independiente fue completada." "No habilitar operación comercial mientras la revisión requerida continúe pendiente."
- S81: "No declarar exitosas validaciones no ejecutadas." "Distinguir expresamente:" "Implementación técnica." "Validación de PostgreSQL." "Revisión independiente." "Migración de datos históricos." "Autorización de habilitación operativa." "No declarar completa la fase 2 general."
- S82: "No comenzar la implementación de Phase 2.4 dentro de esta tarea." "Implementar los cambios necesarios; no limitarse a generar un informe."

## Tasks

- T1 [S2,S3,S35,S36,S38] inline; done; refreshed audit, exact 61-model classification and access-surface map; baseline `4ff5f20`; read-only exploration delegated. No commit.
- T2A [S4,S5,S7,S8,S23,S32-S34,S42-S44,S50] inline; implemented, pending independent security approval; parent non-independent review plus 11 PostgreSQL negative/transaction tests and 37 relevant auth/RBAC tests passed; no production data. Independent verifier failed again at launch from exhausted runtime usage. Risk: items 1,2,3. No commit.
- T3 [S10-S12,S22,S29,S30,S32,S41,S45-S47,S49,S53,S56,S59] inline; in progress; TenantContext, active membership resolution, onboarding/operational discrimination and fail-closed request context; keep unadapted operations disabled. Risk: items 2,3.
- T4 [S6,S13,S23,S48,S52,S54,S55,S58] inline; in progress; ADR-001 selects membership-scoped tenant role assignments with the existing Permission catalogue; platform Role/UserRole/JWT remain platform-only. No platform-role grant to Owners. Risk: items 1,2,3.
- T9 [S12,S15,S22,S24,S41,S47,S57,S61,S62] inline; in progress; contextual selection endpoints, active session/refresh revalidation, platform separation and owner onboarding membership checks. Risk: items 2,3.
- T10 [S14,S17,S20,S32,S37,S49-S51,S58,S60,S63,S64] inline; in progress; route-level negative tests, fail-closed rollout, API docs/ADR, focused corrections to directly-related stale registration fixtures, and non-independent security evidence without claiming approval. Risk: items 2,3.
- T5 [S15-S19,S31,S32] blocked by T2; workers/webhooks/realtime/storage/AI remain global and unisolated.
- T6 [S20,S25-S28,S32] blocked by T2; frontend workspace switching/cache/branding not implemented; frontend results are baseline only.
- T7 [S7-S9,S21,S33] partial evidence: synthetic empty-schema migration and prior-schema upgrade verified; no real-data backfill, contract migration or RLS. Real-data contract requires confirmed ownership evidence. Risk: items 1,2.
- T8 [S1-S40] incomplete; full Phase 2 acceptance not met. Backend/frontend baseline failures, isolation gaps and unavailable independent verifier are documented; no push, merge, production migration or deployment.
- T11 [S3,S38,S65-S67,S79] delegated baseline test action plus inline audit; in progress; independently reproduce current results and classify every failure; preserve invitation onboarding. Risk: items 2,3. No commit authorized.
- T12 [S7,S9,S70-S73,S75] inline; pending; additive CRM schema/migration, definitive Neighborhood classification, department/schedule isolation and cross-tenant database constraints. Risk: items 1,2,3.
- T13 [S10,S13,S68,S69,S71,S74,S77] inline; pending; mandatory authorized repository scope and minimal safe indirect-consumer adaptations or fail-closed blocks. Risk: items 2,3,4.
- T14 [S8,S33,S76] inline; pending; explicit idempotent dry-run-first CRM backfill with authorized mappings and synthetic-data proof only. Risk: items 1,2.
- T15 [S32-S34,S70-S75,S78] inline; pending; disposable PostgreSQL migration/upgrade and negative two-tenant isolation suites. Risk: items 1,2,4,6.
- T16 [S67,S79] inline; pending; fix only reproduced onboarding/CRM/security-related existing failures without weakening assertions. Risk: items 2,3.
- T17 [S42,S43,S50,S80] delegated independent read-only security verification after implementation checks; pending; full diff and all security boundaries. Risk: items 1,2,3,4.
- T18 [S35,S38,S39,S60,S64,S81,S82] inline; pending; final real validation matrix, documentation, blockers and Phase 2.4 recommendations without implementing Phase 2.4. Risk: items 2,3.

## Log

- L1: Original authorized request: "# Nexo Comercial — Phase 2: Multi-Tenant Architecture & Data Isolation". Full original request remains in the root conversation; Engram prompt `2162` exposes only a truncated copy. Specs above preserve exact selected requirements, not a claim of full verbatim archival.
- L2: User correction: "Retoma la tarea pero realiza la exploracion nuevamente porque la rama estaba desactualizada".
- L3: User continuation: "Intenta de nuevo".
- L4: Initial exploration at `147edec` is obsolete. Fresh baseline is `4ff5f20` on `develop`; preserve modified `opencode.jsonc` and untracked `.gentle-ai-default-agent.json`. New verified count: 60 models, 39 enums, 62 migrations. Tenant/branding/owner registration exist; membership and operational tenant isolation do not.
- L5: Current signup creates an active password-authenticated Owner and pending tenant. Preserve this newer flow; do not reintroduce inactive-account expectations just because old tests/docs are stale. Reproduce failures before changing expectations.
- L6: Read-only mapping completed by `gentle-ai-explore`, with project skills loaded. Recommended role enum is rejected: membership state and existing RBAC must remain distinct, with no parallel role authority.
- L7: RDD last observed globally disabled. Recheck before closure; do not enable automatically. No production data or external credentials inspected. Earlier isolated PostgreSQL scratch was stopped and removed.

## Phase 2.5A — Ticket and customer-service domain audit

Status: audit complete; design only. No functional change, migration, commit,
push or deployment. No tenant enabled.

Deliverables:

- [Ticket domain audit](../../docs/saas/multi-tenancy/TICKET_DOMAIN_AUDIT.md)
- [Ticket isolation plan](../../docs/saas/multi-tenancy/TICKET_ISOLATION_PLAN.md)
- [Ticket security matrix and test plan](../../docs/saas/multi-tenancy/TICKET_SECURITY_MATRIX.md)

Verified findings:

- 65 models, 41 enums and 74 migrations in the repository.
- Ticket domain models: `Ticket` and `TicketMessage`; adjacent ticket links in
  `Conversation.activeTicketId`, `Message.ticketId` and `Notification.ticketId`.
- No ticket category, SLA, history, transfer, attachment, automation or worker
  model exists. SLA is only an in-memory analytics heuristic.
- Neither `tickets` nor `ticket_messages` has a tenant column. Ownership is
  indirect through nullable `conversations`/`citizens` parents with no
  agreement constraint.
- `GET /tickets`, `GET /tickets/:id`, `GET /conversations/:id/tickets`, ticket
  mutations by id, analytics and the notification feed are tenant-blind.
- 17 confirmed defects and 6 potential risks are recorded in the audit.

Checkpoints: 2.5B data ownership and PostgreSQL integrity; 2.5C scoped
repositories and services; 2.5D HTTP authorization and capabilities; 2.5E
assignments, departments and scheduling; 2.5F notifications and async
processing; 2.5G security verification and acceptance.

Blockers: independent security review unavailable; no authorization to backfill
real ownership; disposable PostgreSQL required; bulk actions lack tenant
context; `tickets` capability must stay disabled.
- L8: Membership RED 3 failed/1 passed; first GREEN 6/6. After independently suggested boundaries were reproduced, a single correction batch fixed ignored dry-run `expectedOwnerId` and partial writes from an explicitly supplied full Prisma client. Final focused PostgreSQL suite: GREEN 9/9; concurrent applies yielded `created` + `preserved`, one row.
- L9: Backend typecheck, lint and build passed after that correction. Full backend Jest: 1793 passed, 10 failed, 2 skipped; all 10 failures reproduced on `4ff5f20`: 6 provisioning unit, 4 tenants-route integration.
- L10: Full PostgreSQL suite: after applying 63 local migrations to the explicitly disposable database, 13/14 suites and 83/87 tests passed; the three failures in `tenant-management.postgres.test.ts` (password-less fixtures) reproduced on an exact 62-migration `4ff5f20` baseline DB. Do not hide them by weakening tests.
- L11: Upgrade proof: synthetic User/Tenant/Branding survived an actual baseline62→current63 migration with row counts unchanged; migration added exactly the membership table/FKs/indexes. CLI dry-run then exact-owner apply created one synthetic active membership. No real data inspected.
- L12: Independent verifier was launched and reported its scratch copy lacked dependency runtime files; parent repaired the same scratch and proved all 62 baseline migrations. Its continuation then failed with runtime usage exhaustion before probes; no independent behavioral verdict exists. A read-only second verifier was denied by runtime policy earlier. T2 remains partial; dependent T3-T6 are not runnable.
- L13: Frontend baseline captured in scratch with no Phase 2 frontend edits: build/typecheck pass; lint fails (200 Prettier errors + 2 warnings), structure test fails (register→registro import), Vitest fails 2 stale password tests. No frontend defect is attributed to this change.
- L14: Final user request: "Retoma la tarea y conluye con ella". Conclude honestly with the verified foundation and remaining Phase 2 blockers; do not label multi-tenant isolation complete.
- L15: Follow-up request: "# Nexo Comercial — Phase 2 Continuation: Tenant Context, Authentication & RBAC". Preserve the completed membership checkpoint, implement 2A-2E incrementally, keep the operational modules disabled, and choose a low-regression RBAC design. The exact full prompt remains in this conversation.
- L16: Independent verifier was retried for T2A and again hit the runtime usage limit before returning a report. As explicitly authorized in S43, the parent performed a non-independent technical review. Current PostgreSQL membership suite passed 11/11, including roleless Owner denial by the panel guard, restrictive user deletion, and tenant-delete membership cascade; current auth/authorization/scope suites passed 37/37. No T2 source change; added two regression tests only. Mark T2A implemented, pending independent approval.
- L17: CodeGraph CLI reported its existing index is truncated. `codegraph sync -q` did not rebuild it; used source-level filesystem inspection only after that failure. No administrative/destructive index command was run. SDD registry/artifact discovery found no SDD implementation; continue the existing ODD feature log.
- L18: User authorized Phase 2 Continuation specifically for Tenant Context, Authentication and RBAC, with checkpoint 2A followed by 2B-2E; exact full prompt remains in this conversation. Scope excludes operational-module isolation, RLS and production data.
- L19: Non-independent checkpoint 2A review: current membership suite 11/11 PostgreSQL tests passed (adds panel-only Owner denial, user-delete restrict and tenant cascade); auth/authorization/scope suites 37/37 passed. Code inspection confirms existing operational route families use `requirePanelRole` or global `requirePermissions`; Owners receive no global `UserRole`. Independent review remains unavailable, so approval is pending, not independently complete.
- L20: SDD discovery: `.atl/skill-registry.md` contains no SDD entry and no `openspec/`, `.sdd/` or `changes/` artifacts exist; continue this feature's ODD tracker.
- L21: Phase-2-continuation verifier launch again failed with runtime usage exhaustion before returning a report. Parent review remains explicitly non-independent. Current test runs: membership/security PostgreSQL 11/11; auth, authorization, scope and permission-management Jest 37/37.
- L22: ADR-001 selects membership-scoped `TenantRole` plus tenant membership assignments and the existing global `Permission` catalogue. Global `Role`, `UserRole`, JWT role claims and platform guards remain platform-only to prevent tenant-to-platform privilege contamination. Only the safe workspace-context permission will be provisioned; operational permissions/modules remain disabled.
- L23: New RED tests exposed that the backend returned invitationStatus `sent` without delivering an invitation, and the password-authenticated signup page did not expose its required password field. The form/parser/API fixtures and frontend tests are being updated to accurately represent the existing password-based active-account flow while keeping tenant status pending.
- L24: The additional valid password fixture exposed a multipart parts limit of 9, too small for the 10 supported registration fields plus an optional logo. It was increased to 11; public/admin multipart routes then pass their existing integration cases.
- L25: T9/T10 remain in progress. Keep the Tenant Context permission separate from the platform RolePermission path, and never enable CRM, messaging, campaigns or other unisolated routes.
- L26: User authorized "# Nexo Comercial — Phase 2.3.1: CRM Hardening & Security Verification" twice in the current conversation. The complete request is preserved there; S65-S82 quote its selected requirements verbatim. Implement and verify CRM hardening only; no Phase 2.4 work, no commits/publishing/deployment, no real-data migrations or destructive operations.
- L27: Initial Phase 2.3.1 reconciliation on `develop`: CodeGraph index is present and `codegraph sync -q` succeeded. Repository has 64 migration directories, while the reported Citizen/Neighborhood/Tag tenant columns have no migration 65 yet. Existing acceptance report still describes the superseded password-required registration and must be corrected. The actual invitation-based provisioning source and current tests remain the authority. Engram mirror 3605 is older than this file; this file is the source and will refresh the mirror at task transitions.

## Phase 2.4 — Messaging & Inbound Tenant Isolation (checkpoint, partial)

Objective: continue Phase 2.4 (2.4B/2.4C/2.4D/2.4E) on `develop`, preserve
existing changes, no commits/publishing/deployments, no real-data migrations.
Deliver an evidence-based report without declaring Phase 2.4 complete.

- T2.4B [S7,S9,S32,S33] done; messaging ownership columns, RESTRICT tenant FKs,
  tenant-immutability trigger, composite FKs + consistency triggers in migrations
  65/66. Verified on a fresh disposable PostgreSQL database.
- T2.4E [S15,S31,S32] done; line resolver + inbound derivation, inbox
  tenant/line persistence, fail-closed retry semantics, explicit tenant-aware AI
  block. Verified by real-PostgreSQL tests.
- T2.4C [S10,S13,S14,S29,S30] done for the messaging boundary; tenant HTTP
  router `/api/v1/tenant/messaging` wired through JWT → TenantContext →
  membership → tenant permission → scoped repository (read/manage). Outbound
  send stays explicitly disabled. Operational messaging for tenant data is
  still gated by the open items (AI runtime, backfill, independent review).
- T2.4D [S13,S14] done; `MessageRepository`/`ConversationRepository` require a
  branded, runtime-validated scope (tenant / verified-tenant /
  platform-historical / infrastructure). No optional `tenantId`, no default.
- T2.4 backfill [S8] not performed; no trustworthy ownership source, historical
  rows stay `NULL`.
- T2.4 independent review [S44] unavailable; review is non-independent.

Evidence:
- `prisma validate`: passed. Fresh `phase24_verify`: 66/66 migrations applied.
- PostgreSQL Jest (2.4C/2.4D closure): 18/18 suites, 153 passed, 1 skipped.
  New `tenant-messaging-http.postgres.test.ts` runs the 28-case HTTP matrix on a
  disposable database; new `messaging-child-integrity.postgres.test.ts` proves
  the migration-67 rules and runtime scope enforcement. The pre-existing
  `conversation-cycle` suite fails only when a seeded active line exists (also
  fails at HEAD) and passes with it deactivated.
- Earlier 2.4B/2.4E evidence: PostgreSQL Jest 16/16 suites, 110 passed, 1
  skipped. `messaging-tenant-isolation.postgres.test.ts` covers equal phones
  across tenants, unique `whatsapp_phone_number_id`, cross-tenant FK/trigger
  rejection, tenant-clear rejection, inbound derivation, retry tenant
  immutability and unambiguous line resolution.
- Unit Jest: 182/182 suites, 1807 passed, 2 skipped (unchanged by 2.4C/2.4D).
- `tsc --noEmit` and `tsc --noEmit -p tsconfig.test.json` passed; `npm run build`
  passed; `npm run lint` 0 errors (3 pre-existing warnings).
- Reported failures were stale mocks, not product bugs: `citizen-repository`
  P2002 now mocks `findFirst`; `tagCitizen` mocks `findFirst` + `tag.create`;
  orchestrator/multimodal suites mock `resolveInboundLine`.

- L28: Phase 2.4 checkpoint implemented messaging ownership (migration 66) and
  corrected migration 65 in place. Decided `(channel, external_identifier)` stays
  the global provider routing identity; `whatsapp_phone_number_id` is the webhook
  routing key and is unique. Tenant is derived from the resolved line, never from
  the payload. Raw composite FKs + triggers are kept as DB-only defense in depth
  (same accepted pattern as migration 64); `prisma migrate diff` zero-drift is not
  a gate because pre-existing introspection drift already exists.
- L29: Phase 2.4 is partial. 2.4B and 2.4E are implemented and verified on real
  PostgreSQL. 2.4C (HTTP `tenantCrmScope` flow) and 2.4D (full repository scope)
  remain pending, and tenant-owned inbound AI is intentionally blocked. Do not
  mark Phase 2.4 complete; operational messaging, campaigns and workers stay
  disabled for tenant-owned data.
- L30: Closed 2.4C/2.4D for messaging on `develop` (no commit). Tenant HTTP
  router mounts separately from legacy routes and derives scope from
  `TenantContext` only; repositories require a branded runtime-validated scope
  with no default. Migration 67 adds child-integrity triggers and the two
  messaging permissions (never auto-granted; no `tenant.messaging.send`).
  Verified: unit 182/182 (1807 passed, 2 skipped), PostgreSQL 18/18 (153
  passed, 1 skipped), both tsc configs clean. Phase 2.4 still NOT complete:
  AI runtime tenant awareness, ownership backfill and independent security
  review remain open.


## Phase 2.4F — Outbound messaging, Outbox & worker isolation

Objective: continue Phase 2.4 with tenant-scoped outbound messaging only, on
`develop`, preserving local work, no commits/publishing/deployments, no real
data migrations or real WhatsApp sends.

- T2.4F.1 [S7,S9,S31,S32,S33] done; Outbox ownership (`tenant_id`, `message_id`,
  `communication_line_id`, `actor_user_id`, `correlation_id`), composite
  RESTRICT FKs, owner/link immutability, per-partition idempotency, and
  transactional `Message` + `OutboxEvent` persistence (migration 68).
- T2.4F.2 [S10,S13,S29,S30,S49,S53,S68,S69] done; `tenant.messaging.send`
  permission, server-owned module availability gate (default off), send
  endpoint authorization. Commercial operation remains disabled.
- T2.4F.3 [S15,S16,S31] done for direct outbound; worker context rebuilt from
  rows, line-scoped credential resolution with no default/historical fallback.
- T2.4F.4 [S32,S56,S57] done; scoped idempotency, atomic claim/lease, bounded
  retries, uncertain-result quarantine, revocation revalidation.
- T2.4F.5 [S32,S33,S34,S35,S38] done for the technical checkpoint; unit and real
  PostgreSQL tests, seed validation, docs/OpenAPI. Independent review remains
  blocked and is not claimed.

Evidence:
- Unit Jest: 183/184 suites (1 skipped), 1821 passed, 2 skipped.
- PostgreSQL Jest (fresh disposable DB): 19/19 suites, 191 passed, 1 skipped.
- `tsc` both configs, build and lint pass (0 errors).
- New `tenant-outbound-messaging.postgres.test.ts` (36) and
  `tenant-outbound-authorization.test.ts` (14); HTTP matrix now 30.
- `conversation-cycle` fixture line is now owned by the test.

- L31: 2.4F implemented the tenant outbound path without enabling it. The
  existing `OutboxEvent` had no owner, a globally unique idempotency key and a
  payload-driven worker context; migration 68 and a dedicated tenant execution
  path close that. Historical events keep `tenant_id = NULL` and the legacy
  path. No commit, push, merge, deployment or real send was performed.

## Phase 2.4G — Media, delivery status & realtime isolation

Objective: continue Phase 2.4 on `develop`, preserving local work, with no
commits/publishing/deployments, no real-data migrations, no real WhatsApp sends
and no customer files. Commercial operation stays blocked.

- T2.4G.0 [S15,S16,S34,S38,S41,S56,S57] done/partial; baseline reproduced,
  send-attempt fence (migration 69), credential-cache bypass + alias-wide
  invalidation, core department seed fixed and proven idempotent. Per-tenant
  enablement documented, not implemented.
- T2.4G.1 [S9,S18,S31,S32] partial; media worker ownership reconstructed from
  rows, tenant storage namespace for new objects. `Attachment.tenantId` remains
  pending because the unbound-upload path still has no tenant signal.
- T2.4G.2 [S18,S30,S32] done for the worker/download path; SSRF controls verified
  as pre-existing; signed URLs documented with their expiry/revocation limit.
- T2.4G.3 [S15,S29,S30,S32] done; line-derived tenant scope, owning-line check,
  read terminal, no historical fallback, uncertain outcomes never resent.
- T2.4G.4 [S17,S31] done; realtime outbox owner columns, trigger, relay
  validation and tenant-room routing.
- T2.4G.5 [S17,S32,S56,S57] done with a documented 60 s revocation window;
  subscription authorization reuses `tenant.messaging.read`.
- T2.4G.6 [S32-S38,S42,S43,S50] done for technical verification; independent
  review unavailable and not claimed.

Evidence: unit 183/184 suites (1832 passed, 2 skipped); PostgreSQL 20/20 suites
(195 passed, 1 skipped); migration 69 from empty and as a 68→69 upgrade;
`prisma:seed:core` twice without duplicates; both typechecks, build and lint
(0 errors) pass. Details in `odd/acceptance-report.md` and
`docs/saas/multi-tenancy/TESTING.md`.

- L32: 2.4G found that `RealtimeOutboxEvent` had no owner at all and that
  tenant-owned durable events were broadcast namespace-wide. Migration 69 adds
  the owner columns plus a trigger; the notifier derives them from the
  conversation and the relay refuses payload/row disagreement.
- L33: Delivery receipts were applied through a historical platform scope, so
  tenant messages never received them (and line identity was not checked). The
  receipt now carries `phoneNumberId`, resolves its line, derives the tenant and
  updates only a message of that tenant and line.
- L34: Lease recovery could resend a message the provider had already accepted
  when the process died before persisting the wamid. The attempt fence closes
  that window at the cost of quarantining a crash between the fence and the HTTP
  call; exactly-once is still not claimed.
- L35: The line cache invalidation helpers were never called and did not clear
  the `ext:`/`id:` aliases. Security paths now bypass the cache and invalidation
  clears every alias; ordinary reads keep the TTL.
- L36: `departments.seed.ts` used `where: { slug }` although Department is unique
  by `[tenantId, slug]`. The core seed now targets `tenantId: NULL` explicitly,
  so it never adopts a tenant-owned department.
- L37: Phase 2.4 remains incomplete: Attachment ownership, backfill, frontend
  switching, per-tenant enablement and independent review remain open.

## Phase 2.4H — Security hardening & independent verification

Objective: close residual Phase 2.4 risks and prepare an independent review. No
new commercial modules, no commits/publishing/deployments, no real-data
migrations, no real sends. Commercial operation stays disabled.

- T2.4H.1 [S17,S30,S32] done/verified by unit tests: tenant private durable events
  and notifications no longer reach `platform:admin`; the tenant room now
  requires `tenant.messaging.read` (not membership alone); the legacy bridge no
  longer broadcasts to the whole namespace. Distributed fan-out remains blocked.
- T2.4H.2 [S9,S18,S31,S32] implemented/verified on real PostgreSQL: migration 70
  adds `attachments.tenant_id` (RESTRICT FK, index), a consistency/immutability
  trigger and an unambiguous-only backfill; create/bind paths derive the tenant
  from the authorized context; legacy download routes 404 tenant-owned files.
- T2.4H.3 [S12,S47,S56,S57] implemented/verified by unit tests: access tokens
  carry `sid`; connect and the 60 s heartbeat validate session, expiry and user
  status, so a revoked session loses its socket within the documented window.
- T2.4H.4 [S15,S16,S32,S33] partial: outbox success/failure writes are now fenced
  by the attempt token; credentials reviewed (no fallback, bypass on sensitive
  paths, alias-wide invalidation). Media worker dedicated concurrency suite and
  Pub/Sub distributed tests remain blocked (emulator not installed).
- T2.4H.5 [S32,S38] partial: full PostgreSQL suite 20/20 green; legacy route audit
  is not exhaustive and tenant modules remain disabled.
- T2.4H.6 [S42,S43,S50,S80] blocked: no independent reviewer; a reproducible
  package was prepared in `INDEPENDENT_SECURITY_REVIEW.md`.

Evidence: migration 71/71 from empty; unit 183 suites passed + 1 skipped, 1838
passed, 2 skipped; PostgreSQL 20/20, 199 passed, 1 skipped; both typechecks, lint
(0 errors, 3 pre-existing warnings) and build pass. See
`docs/saas/multi-tenancy/SECURITY_HARDENING_PHASE_2.4H.md`,
`SECURITY_FINDINGS.md`, `THREAT_MODEL.md`, `INDEPENDENT_SECURITY_REVIEW.md`,
`ADR-002-tenant-capability-enablement.md`.

- L38: 2.4H found and fixed four High defects: platform-admin delivery of tenant
  private events, tenant rooms granted without a messaging permission, sockets
  surviving session revocation, and unbound Attachment reuse across tenants.
  Attachment ownership is now explicit (migration 70) with an immutable owner;
  ambiguous history stays NULL. Phase 2.4 remains NOT complete: distributed
  realtime verification, media worker concurrency, per-tenant enablement,
  frontend switching and independent review are still open/blocked.

## Phase 2.4I — controlled tenant enablement

Status: **partially implemented; Phase 2.4 not complete.**

Done in this checkpoint:
- Residual outbox fencing races closed with token-fenced writes and a real
  PostgreSQL race test.
- `TenantCapability` persistence (migration 71), closed catalog, central
  resolver with global-gate precedence and default deny.
- Audited `SUPER_ADMIN` administration (`GET/PUT /tenants/:id/capabilities`).
- Capability snapshot in `TenantContext`; enforcement in tenant messaging HTTP,
  outbound worker, media worker and realtime subscriptions.
- Tenant-scoped attachment download (signed URL after full ownership checks).
- Frontend workspace provider/store with generation-guarded transitions and
  stale-response discard, plus tests.

Pending/blocked: exhaustive legacy route audit, legacy attachment HTTP matrix,
dedicated media two-worker suite, credential-rotation suite, Pub/Sub emulator
verification, inbound capability enforcement, full workspace UI and independent
security review. Nothing is commercially enabled; `TENANT_OUTBOUND_MESSAGING_ENABLED`
remains `false`.

## Phase 2.4J — final acceptance checkpoint

Closed in this checkpoint: inbound capability enforcement, tenant attachment
HTTP matrix, legacy attachment 404 proof, dedicated media worker PostgreSQL
suite, credential rotation negatives, Pub/Sub distributed suites (emulator),
frontend workspace mounting, real migration upgrade and core seed verification.

Still open: exhaustive per-endpoint route audit, independent security review,
historical backfill. No tenant enabled; `TENANT_OUTBOUND_MESSAGING_ENABLED`
remains `false`.

## Phase 2.3.2 — CRM HTTP integration

- T2.3.2 [S65,S68-S74,S77] done for the CRM HTTP boundary: tenant CRM router at
  `/api/v1/tenant/crm` (JWT → TenantContext → tenant permission → `crm`
  capability → controller → scoped repository). Contacts, tags/assignments,
  departments/schedules and Neighborhood catalog read. Contact deletion is
  blocked while dependent modules are not isolated.
- Migrations: 72 adds the `tenant.crm.*` permission catalogue rows (never
  granted); 73 fixes the leftover global tag-name index so tag names are unique
  per tenant.
- Evidence: `tenant-crm-http.postgres.test.ts` 23/23; unit 184 suites + 1
  skipped (1847 passed, 2 skipped); typechecks, lint, build and `prisma validate`
  pass; frontend Vitest 663 passed.
- Not done: independent security review, historical CRM backfill, exhaustive
  global legacy matrix. CRM is not commercially enabled; no tenant has the
  `crm` capability.

## Phase 2.4 residual acceptance

- Full PostgreSQL suite on a disposable database with all migrations: 25/25
  suites, 255 passed, 1 skipped. The shared local database was not migrated.
- Media worker suite extended to 9/9 (concurrent tenant contexts, content
  integrity, immutable owner, inactive line, lease recovery).
- HMAC rotation suite 5/5; InboxEvent retention policy 8/8 with configurable
  non-contractual defaults; frontend real-HTTP workspace 4/4.
- Mounted-router audit completed at family level in
  `LEGACY_ROUTE_SECURITY_AUDIT.md`; per-endpoint negative proof remains pending
  and non-isolated families stay blocked for tenants.
- Pub/Sub distributed suites blocked: `pubsub-emulator` gcloud component is
  missing and the component manager is disabled.
- Independent security review still pending; no tenant enabled; no commit.

## Phase 2.5B — Ticket data ownership and PostgreSQL integrity

Status: implemented and verified in disposable PostgreSQL. No tenant enabled,
no real-data backfill, no commit/push/deploy.

Deliverables:

- Migration `00000000000074_ticket_tenant_ownership`.
- [Ticket data ownership](../../docs/saas/multi-tenancy/TICKET_DATA_OWNERSHIP.md).
- Updated ticket audit, isolation plan, security matrix, classification,
  security matrix, legacy audit and testing docs.

Implemented:

- `tickets.tenant_id` and `notifications.tenant_id` (nullable historical
  partition, FK RESTRICT, immutable).
- Composite FKs: ticket/conversation, ticket/citizen, ticket/department,
  message/ticket, notification/ticket.
- Triggers: owner consistency, owner immutability, ownership-link immutability,
  assignee membership, ticket message agreement, message ticket guard,
  conversation active ticket, notification ticket agreement.
- Folio uniqueness per tenant plus partial historical uniqueness.
- Legacy containment: historical-only reads, owned-ticket mutation guards,
  partitioned total cache, historical analytics and notification feed.
- Read-only ownership report (`pnpm tickets:ownership-report`).

Verified:

- Fresh migration chain: PASS.
- Real upgrade 73 → 74 with fixtures: 3/3.
- Ticket integrity suite: 32/32.
- Legacy containment unit suite: 6/6.
- Full PostgreSQL suite on a disposable DB: 27/27 suites, 290 passed, 1 skipped.
- Backend typecheck/test typecheck/lint/build: PASS.
- Backend unit suite: 187 suites passed + 1 skipped, 1866 passed, 2 skipped.

Pending: `TicketRepositoryScope` (2.5C), tenant ticket HTTP and `tickets`
capability (2.5D), assignment/department service rules (2.5E), async producer
context (2.5F), independent security acceptance (2.5G).

## Phase 2.5C — Scoped ticket repositories and services

Status: implemented and verified in disposable PostgreSQL. No tenant enabled,
no ticket capability, no commit/push/deploy.
Deliverables:

- `TicketRepositoryScope` with runtime-validated, frozen, branded contexts
  (tenant, verified-tenant, platform-historical, infrastructure).
- Scoped `TicketRepository` and `TicketService`; no constructor without scope
  and no implicit historical fallback.
- Explicit historical scope at every legacy construction site; verified tenant
  scopes in inbound ingestion and the message service.
- Partitioned ticket total cache with per-partition invalidation.
- Shared transaction for `TicketMessage` + `messages.ticket_id`.
- Migration `00000000000075_notification_ticket_relation` (the 74 relation was
  insufficient to exclude inconsistent historical notifications).
- [Ticket scoped repositories](../../docs/saas/multi-tenancy/TICKET_SCOPED_REPOSITORIES.md).

Verified:

- `ticket-scoped-repository`: 16/16 (23 required cases grouped).
- Full PostgreSQL suite on a disposable DB: 28/28 suites, 307 passed, 1 skipped.
- Backend unit suite: 187 suites passed + 1 skipped; 1871 passed, 2 skipped.
- Typecheck, test typecheck, lint (0 errors) and build: PASS.

Pending: tenant ticket HTTP/RBAC/capability (2.5D), assignment and department
service rules (2.5E), tenant-aware AI/worker/notifications (2.5F), independent
security acceptance (2.5G).

## Phase 2.5D — Ticket HTTP authorization and tenant capabilities

Branch: develop. No commit/push/deploy, no tenant enabled.

- `tickets` added to the closed capability catalog and snapshot; default deny,
  no global env gate, no tenant row created.
- `tenant.tickets.read` and `tenant.tickets.manage` catalogue rows (migration
  `00000000000076_ticket_capability_and_permissions`), assignable to tenant
  roles, never auto-granted to the Owner or platform roles.
- Tenant router `/api/v1/tenant/tickets`: list, detail, messages, create,
  status transition and close. Assignment, transfer, reopen and physical
  deletion are explicitly blocked with `409 TICKET_OPERATION_BLOCKED`.
- Per-handler branded scope: read routes use a read scope, mutations a write
  scope; tenant RBAC is validated inside `ticket-scope.ts`.
- Inbound ingestion and MessageService skip automatic ticket creation for a
  tenant-owned conversation when `tickets` is disabled; messages and webhooks
  keep working.
- OpenAPI updated; frontend `tenant-tickets-api.ts` added.
- `tenant-tickets-http`: 39/39. Full unit suite: 188 suites passed + 1 skipped,
  1877 passed, 2 skipped. Isolated PostgreSQL suites pass; the 8 shared-DB
  suites fail on the intentionally stale local database.
- [Ticket HTTP authorization](../../docs/saas/multi-tenancy/TICKET_HTTP_AUTHORIZATION.md).

Pending: assignment/transfer/department rules (2.5E), tenant-aware
AI/worker/notifications/analytics (2.5F), independent security acceptance
(2.5G).

## Phase 2.5E — Ticket assignment, transfer and membership lifecycle

Branch: develop. No commit/push/deploy, no tenant enabled, no migration added.

- Validation gate: the PostgreSQL Jest config now creates one disposable,
  fully migrated database per run (global setup/teardown) instead of using the
  shared development database. All previously failing suites pass.
- `POST /:ticketId/assign`: manage + capability + tenant scope; validates the
  target user is active and has an active membership in the ticket tenant, and
  that a department belongs to the tenant, is active and open. Supports
  reassignment and explicit unassignment (`userId: null`).
- `POST /:ticketId/transfer`: moves the ticket to another department of the
  same tenant in one transaction, aligning `tickets.department_slug` and
  `conversations.assigned_dept`. A no-longer-eligible current assignee makes
  the transfer fail until an explicit reassignment/unassignment.
- Membership/user state is re-read per request; a suspended member loses
  operational access and cannot be newly assigned. Existing assignments are
  preserved and reported with a derived `assigneeEligibility`.
- Row locking (`FOR UPDATE`) plus a conditional `status <> 'CLOSED'` update
  serialize concurrent assign/transfer/close operations.
- No new PostgreSQL constraint was needed: migration 74's assignee-membership
  trigger and tenant composite FKs already cover ownership integrity.
- `tenant-tickets-http`: 62/62. Full PostgreSQL suite: 29/29, 369 passed,
  1 skipped. Unit suite: 188 suites passed + 1 skipped, 1877 passed, 2 skipped.
- [Ticket assignment and transfer](../../docs/saas/multi-tenancy/TICKET_ASSIGNMENT_AND_TRANSFER.md).

Pending: tenant-aware notifications/analytics/AI/bulk and distributed
revocation (2.5F), independent security acceptance (2.5G).

## Phase 2.5F — Tenant-aware notifications, realtime domains and async processing

Branch: develop. No commit/push/deploy, no tenant enabled.

- Migration 77 adds `notifications.recipient_user_id`, `read_at`, two indexes,
  an FK and a membership trigger for new writes. No backfill.
- The projector resolves the recipient from the persisted ticket assignee and
  revalidates active membership, active user and ticket permission. A
  reassigned ticket stops delivering to the previous assignee.
- Assignment, transfer, status change and close now write durable outbox events
  in the same transaction as the ticket mutation.
- New tenant notification HTTP boundary: list, unread count, mark one read,
  mark all read (recipient + owner + current-assignee predicates).
- Ticket realtime events use `tenant:{id}:tickets`, gated by ticket permission
  and the `tickets` capability, separate from the messaging room.
- `getOrCreateActiveTicketAndAttachMessage` composes both writes in one
  transaction at the orchestrator call sites.
- Full PostgreSQL suite: 31/31, 384 passed, 1 skipped. Unit suite: 188 suites
  passed + 1 skipped, 1886 passed, 2 skipped. Frontend shared: 59 files, 437
  passed. Typecheck/test typecheck/lint/build pass.
- [Ticket notifications and events](../../docs/saas/multi-tenancy/TICKET_NOTIFICATIONS_AND_EVENTS.md).

Pending or blocked: push-based distributed revocation, bulk-action worker,
AI/handover ticket consumers, Pub/Sub emulator tests, independent review (2.5G).

## Phase 2.5G update

Phase 2.5G executed; Phase 2.6 was not started. Consolidated evidence:
`docs/saas/multi-tenancy/TICKET_FINAL_ACCEPTANCE_PHASE_2.5G.md`.

## Phase 2.6A — Marketing and WhatsApp campaign domain audit

Status: **audit complete; design only.** No functional change, migration,
backfill, commit, push, deployment, tenant enablement or real WhatsApp send.
`TENANT_OUTBOUND_MESSAGING_ENABLED` remains `false`.

Deliverables:

- [Campaign domain audit](../../docs/saas/multi-tenancy/CAMPAIGN_DOMAIN_AUDIT.md)
- [Campaign isolation plan](../../docs/saas/multi-tenancy/CAMPAIGN_ISOLATION_PLAN.md)
- [Campaign security matrix and test plan](../../docs/saas/multi-tenancy/CAMPAIGN_SECURITY_MATRIX.md)

Verified findings:

- 65 models, 41 enums and 78 migration directories on `develop` (`1a26807`,
  11 commits ahead, 81 working-tree entries).
- Campaign domain: `Campaign`, `CampaignRecipient`, `CampaignAttachment`,
  `ManagedTemplate`, `TemplateStatusEvent`; adjacent `CommunicationLine`,
  `Citizen`, `Message`, `MessageStatus`, `Attachment`, outbox tables.
- No campaign table, route, worker or media path has a tenant owner. Campaign
  HTTP is the legacy platform router (`/api/v1/campaigns`) with global
  permissions only.
- 17 confirmed defects (6 High, 10 Medium, 1 Low) and 6 potential risks are
  recorded in the audit and matrix.
- Existing campaign tests still pass (26 unit, 4 PostgreSQL) but contain no
  second tenant.

Checkpoints designed (not started): 2.6B data ownership and PostgreSQL
integrity; 2.6C scoped repositories/services/audiences; 2.6D templates, media
and lines; 2.6E HTTP authorization and capabilities; 2.6F scheduling, workers
and safe execution; 2.6G delivery status, analytics and realtime; 2.6H security
verification and acceptance.

Blockers: no two-tenant campaign fixtures, no Meta sandbox, no real GCS
migration authorization, no independent security reviewer, historical
ownership unproven. Campaigns stay disabled for tenants.

- L39: Phase 2.6A audited the commercial WhatsApp campaign domain. The feature
  is complete as a single shared workspace but has no tenant ownership in its
  tables, routes, workers, templates or media. Line and citizen are the only
  indirect ownership signals and both come from caller input. The plan keeps
  existing commercial campaigns, preserves historical rows as unowned, and
  sequences isolation before enablement. No code or migration was changed.

## Phase 2.6B status (campaign data ownership and PostgreSQL integrity)

Status: **2.6B technically implemented; 2.6C completed afterwards** (see the
2.6C status below). Campaigns remain disabled for tenants; no
capability/permission was created; no tenant enabled.

Completed:

- [x] Additive migration 78 for Campaign, CampaignAttachment, ManagedTemplate
      and TemplateStatusEvent ownership, FK/index/trigger integrity and WABA
      policy.
- [x] CampaignRecipient derived ownership (Citizen and wamid agreement).
- [x] Campaign/line/phone agreement and owner/line immutability.
- [x] Legacy campaign/template route containment (historical-only).
- [x] Campaign worker, poller, reconciler, status webhook and message
      projection fail closed for tenant-owned campaigns.
- [x] Campaign media containment (no tenant file, public bucket unchanged).
- [x] Read-only ownership diagnostic SQL.
- [x] Two-tenant PostgreSQL integrity suite (27) and upgrade suite (3).
- [x] Prisma validate/generate, fresh and upgrade migration, typecheck, test
      typecheck, lint, build, full unit and PostgreSQL suites.

Open / next: 2.6D private media and tenant-aware template/line operations;
2.6E tenant HTTP authorization and capabilities; 2.6F Outbox execution;
2.6G webhook, status, analytics and realtime; 2.6H verification and independent
review.

## Phase 2.6C status (scoped campaign repositories, services and audiences)

Status: **technically implemented and verified; not a commercial enablement.**
Campaigns remain disabled for tenants; `TENANT_OUTBOUND_MESSAGING_ENABLED` is
`false`; no capability or permission was created.

Completed:

- [x] `CampaignRepositoryScope` (tenant, verified-tenant, platform-historical,
      infrastructure) with runtime validation, branding, immutability and
      read/write separation.
- [x] Scoped `CampaignRepository` and `CampaignRecipientRepository`; no global
      campaign method reachable from private services.
- [x] `CampaignService` requires an explicit scope; list/detail/counts/pagination
      are contextualized; foreign UUIDs return 404.
- [x] Citizen audiences reuse the CRM scope; foreign and historical citizens are
      rejected without copying contact data.
- [x] CSV recipients inherit ownership from the Campaign only; no phone-based
      citizen linking or enrichment.
- [x] Attachment lookup/claim is scoped by tenant, line, template and creator
      audit inside the campaign transaction.
- [x] Migration 79 replaces the global idempotency index with tenant and
      historical partial unique indexes.
- [x] Replay/requestHash contract, bounded P2002 recovery, concurrency and
      rollback proven with real PostgreSQL.
- [x] Private creation persists without dispatch, provider call or historical
      projection.
- [x] 9 unit scope tests and 25 two-tenant PostgreSQL tests; full unit and
      PostgreSQL suites green.

Open / next: 2.6D, 2.6E, 2.6F, 2.6G, 2.6H. See
`docs/saas/multi-tenancy/CAMPAIGN_SCOPED_REPOSITORIES.md`.

## Phase 2.6D update — template, WABA and media isolation

Status: technically implemented and verified. No tenant enabled, no campaign
permission seeded, no real send, no Meta production account, no bucket/ACL
change; `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. 2.6E and 2.6F were not
started.

- `TemplateRepositoryScope` is mandatory, branded and runtime-validated; read
  and write are separated and the historical partition is explicit.
- WABA ownership is concurrency-safe through `waba_ownerships` and an upsert
  (migration 80). Same-tenant lines may share a WABA; another tenant, or a
  historical line, cannot.
- `TemplateManagementService` is scoped; a foreign line/template/WABA is never
  a fallback.
- Tenant template media uses private storage with a tenant namespace and signed
  access. `MessageService.sendTemplate` / `uploadTemplateMedia` resolve
  attachments by explicit tenant owner, not uploader or UUID.
- Private campaigns persist without dispatch; campaign media upload for tenants
  remains blocked until 2.6F.

Details and evidence:
[CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md).


## Phase 2.6E update

Status: implemented and verified technically. No tenant was enabled, no campaign
was executed, no WhatsApp message was sent, no Meta production account was
queried, no bucket or ACL changed and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
Phase 2.6F and 2.6G were not started.

- `campaigns` and `templates` join the closed capability catalog and are disabled
  by default (migration 81 creates no capability row).
- `tenant.campaigns.read|manage|execute` and `tenant.templates.read|manage` are
  catalogue permissions, never automatic grants. `execute` enables no send path.
- The tenant campaign and template HTTP boundaries enforce JWT → TenantContext →
  capability → RBAC → scoped service → scoped repository.
- Private campaign creation persists without dispatch; private media uses the
  private bucket with signed access; the private template stream is blocked.
- Migration 81 also hardens WABA ownership for lines that predate the ownership
  row. The real upgrade path is covered by PostgreSQL tests.
- 2.6E: campaign/template HTTP authorization, capabilities and permissions implemented and verified; 2.6F not started.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

Phase 2.6F implements durable campaign execution authorization, recipient eligibility/exclusions, per-recipient outbox intents, worker revalidation, fencing reuse, media materialization and operational limits. Phase 2.6G was not started.


### Phase 2.6G

Technical implementation of campaign delivery status, reconciliation, analytics and realtime is recorded in `docs/saas/multi-tenancy/CAMPAIGN_DELIVERY_AND_RECONCILIATION.md` and `CAMPAIGN_ANALYTICS_AND_REALTIME.md`. No tenant was enabled and private template SSE remains blocked.


## Phase 2.6H — campaign final acceptance

Completed verification and defect closure for the campaign domain. Added the
dedicated pre-send revalidation barrier test and closed three guard gaps (global
gate, campaigns/messaging_outbound re-read, messaging_media capability). Full
regression green: 1941 unit, 564 PostgreSQL, 13 + 2 distributed realtime, 673
frontend tests. Phase 2.7 was not started; no tenant enabled. Commercial
authorization remains blocked. Record:
`docs/saas/multi-tenancy/CAMPAIGN_FINAL_ACCEPTANCE_PHASE_2.6H.md`.

## Phase 2.7A — Shared infrastructure and distributed systems audit

Status: audit completed. Documentation only; no functional code, migration,
tenant enablement or deployment. `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

- Verified repository state: `develop` at `7226a1d`, 16 commits ahead of
  `origin/develop`, 44 modified and 17 untracked files (the extra one is a user
  file `docker_nuke.sh`), 68 Prisma models, 42 enums, 83 migrations.
- Recovered C-14 (batch-local fairness only) and P-006 (rate-limit counters never
  pruned). No retention exists for outbox, realtime outbox, notifications,
  template status events, campaign work or bulk work.
- Confirmed the highest-impact gap: bulk jobs/items have no tenant owner and the
  worker authorizes only the actor's global permissions (SI-01). The inbox
  polling path also bypasses capability parking (SI-02, contained in the GCP
  deployment by `DISABLE_INTERNAL_POLLING=true`). Access tokens are not checked
  against session revocation per request (SI-03), and non-campaign outbound
  limits are keyed by destination phone, not line or tenant (SI-04).
- Re-ran non-destructive distributed evidence: adapter fan-out 2/2 and realtime
  ingress 13/13 against the local Pub/Sub emulator and disposable PostgreSQL.
- Deliverables: `SHARED_INFRASTRUCTURE_AUDIT.md`,
  `DISTRIBUTED_INFRASTRUCTURE_PLAN.md`, `INFRASTRUCTURE_SECURITY_MATRIX.md`,
  `CROSS_DOMAIN_DEPENDENCY_REGISTER.md`.
- Proposed checkpoints: 2.7B durable job context, 2.7C distributed limits,
  2.7D fairness/backpressure, 2.7E invalidation/revocation, 2.7F tenant-aware bulk
  actions, 2.7G recovery/retention/observability, 2.7H security verification.
- Phase 2.7B was not implemented.

## Phase 2.7B — Durable job context and ownership

Status: implemented and verified on disposable PostgreSQL; tenants remain
disabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.

- SI-02 corrected: Cloud Tasks, polling, batching and lease recovery share one
  persisted inbound execution boundary. 13-test PostgreSQL parity suite.
- Durable job context contract (user/provider/infrastructure/historical; `ai`
  reserved) with runtime validation, private brand, frozen objects and
  controlled factories.
- ConversationBulkJob/Item: explicit owner (tenant + membership or historical),
  tenant-leading index, composite membership FK, immutability and cross-scope
  rejection triggers. Private bulk execution remains blocked.
- ExportJob: explicit `platform_admin` authorization class, immutable dataset
  and authorization, unclassified legacy rows contained, global export pinned
  to historical citizens. Private exports remain unavailable.
- Migration `00000000000083_durable_job_ownership` is additive; fresh and
  upgrade from 82 verified; no backfill.
- `requireActiveSession` bounds SI-03 at the private-work HTTP producers.
- Regression: 1957 unit, 584 PostgreSQL, 2/2 fan-out, 13/13 realtime ingress.
- Deliverables: `DURABLE_JOB_CONTEXT_AND_OWNERSHIP.md`,
  `INBOX_EXECUTION_BOUNDARY.md`, `BULK_AND_EXPORT_OWNERSHIP.md`,
  `ADR-003-postgresql-coordination-for-distributed-limits.md`.
- Not implemented: distributed rate limiting, fairness, invalidation bus,
  generalized retention, private bulk/export execution, tenant-aware AI.
- Phase 2.7C was not started.

## Phase 2.7C update (2026-12-12)

- Distributed rate limiting implemented on PostgreSQL; SI-04/SI-11 corrected in scope; SI-06 cleanup wired (P-006 open).
- Evidence: 19 limiter PostgreSQL tests, 3 multiprocess tests, 2 upgrade tests, 2 outbox deferral tests; contention experiment recorded.
- Not started: Phase 2.7D. Global fairness and distributed semaphores remain out of scope.
- Commercial authorization: unchanged (blocked).

## Phase 2.7D checkpoint (working tree)

Status: implemented and verified locally, not committed.

- Fair tenant outbound selection with durable round-robin cursor.
- Leased distributed semaphore (global/tenant/line), token-fenced lifecycle.
- Atomic per-tenant outbound admission at private producers.
- Bounded Inbox parking backoff without retry consumption.
- Migration `00000000000085_fairness_concurrency_and_backpressure`.
- PostgreSQL regression: 652 passed, 1 skipped (49 suites). Unit: 1982
  passed, 2 skipped. Four-process semaphore and fairness experiments recorded.

P-006 remains open (no scheduled cleanup invocation checked in; general load
evidence pending). C-14 addressed within the private outbound path. SI-07
addressed within the same explicit scope. No tenant enabled.

## Phase 2.7E

- [x] Shared HTTP session policy (SI-03), no sid-less fallback.
- [x] Durable invalidation intent + relay over the existing Pub/Sub.
- [x] Per-instance PostgreSQL catch-up and idempotent consumers.
- [x] WebSocket invalidation, heartbeat fallback and fail-closed staleness (SI-08).
- [x] Cross-instance line-cache invalidation with preserved bypass (SI-09).
- [x] Bounded parked Inbox reactivation.
- [x] Persisted rate-limit capacity that cannot increase from a stale process.
- [x] Unit, PostgreSQL, HTTP and two-process evidence.
- [ ] Pub/Sub emulator transport test (emulator image unavailable here).
- [ ] Retention of invalidation rows (2.7G).

No tenant enabled. No commercial authorization. Phase 2.7F not started.

## Phase 2.7F

- [x] Late-commit-safe invalidation cursor (holdback + bounded tail recheck) with PostgreSQL reproduction.
- [x] Administrative password change revokes refresh sessions in the same transaction.
- [x] Actor/membership concordance verified through direct SQL (migration 83 trigger).
- [x] ConversationBulkRepositoryScope with tenant/verified/historical/infrastructure kinds.
- [x] Owner-scoped idempotency (migration 87) and item result metadata.
- [x] Tenant bulk HTTP boundary, listing/detail/items isolation.
- [x] Per-item reauthorization and fenced lease writes.
- [x] send_message through TenantOutboundMessagingService + Outbox.
- [x] close_tickets through TicketService with a verified tenant scope.
- [x] Bot operations rejected for tenants.
- [x] Export isolation documented; private exports remain blocked.
- [ ] Pub/Sub emulator transport test (emulator image unavailable).
- [ ] Full 204-suite unit + 51-suite PostgreSQL regression in this session (targeted suites run; see report).
- [ ] Retention, general recovery, private export contract (2.7G).

No tenant enabled. No commercial authorization. Phase 2.7G not started.

## Phase 2.7G

- [x] Validation Gate: backend build, typechecks and lint (0 errors, 3 pre-existing warnings), unit (baseline 2011 passed / 3 skipped), PostgreSQL (baseline 683 passed / 1 skipped / 1 timing-flaky suite passing in isolation), frontend (674 passed), typecheck and build.
- [x] Final regression after changes: unit 2026 passed / 3 skipped (205 suites, 2 skipped); PostgreSQL 697 passed / 1 skipped (57 suites, 1 teardown timeout passing in isolation); frontend 674 passed; backend typecheck, test typecheck, build and Prisma validate/generate pass.
- [x] Bulk attempt-token fencing (migration 88) and multiprocess evidence.
- [x] close_tickets target intent persisted before the effect; recovery never closes a replacement ticket.
- [x] Bulk send blocks a registered commercial exclusion.
- [x] Export actor revalidation before file generation and before new credentials.
- [x] Signed URL TTL configurable, default reduced to 15 minutes.
- [x] Retention matrix and transport retention with dry-run by default.
- [x] Inbox retention PostgreSQL evidence.
- [x] Retention maintenance handler on the worker; local invocation verified.
- [x] Storage orphan inventory/cleanup with fake storage evidence.
- [x] Minimal transversal observability contract with bounded labels.
- [ ] Cloud Scheduler job for maintenance (documented contract only, not deployed).
- [ ] Campaign operator revoke / uncertain reconciliation (blocked: no product policy).
- [ ] Bulk per-tenant fairness experiment (deferred to 2.7H load evidence).
- [ ] Realtime progress for bulk (not required by the current HTTP contract).

No tenant enabled. No commercial authorization. Phase 2.7H not started.

## Phase 2.7H (final infrastructure checkpoint)

- [x] Stabilization gate: crashed-holder harness corrected (deterministic DB-clock expiry), teardown hardened, 40/40 multiprocess repetitions green.
- [x] Two integral PostgreSQL runs green (57 and 58 suites; 697 and 699 passed, 1 skipped each).
- [x] SI-01…SI-12 and the 8 potential risks re-verified against effective code and tests.
- [x] Bulk fairness residual reproduced (150/0/0) and corrected by reusing the durable tenant cursor (50/50/50), with ownership, authorization, idempotency and fencing preserved.
- [x] Bounded load experiments for rate limiter, semaphore, fair selection, invalidation and bulk; documented as local, not capacity.
- [x] ADR-003 revalidated from 2.7C–H evidence; PostgreSQL retained, Redis not introduced.
- [x] AI workflow infrastructure handoff documented for Phase 2.8 (contracts only, no implementation).
- [x] Commercial rollout blockers consolidated with owners and acceptance criteria.
- [ ] Independent security review (no reviewer available in this environment).
- [ ] Production Scheduler, service identities, production limits and capacity.
- [ ] Consent/opt-out policy, administrative recovery policy, approved retention periods.
- [ ] Private exports and bot operations (blocked until product/AI contracts exist).

Phase 2.7 infrastructure is technically accepted with conditions. No tenant
enabled. No commercial authorization. Phase 2.8 not started.

## Phase 2.8A — AI agents, tools, workflows and automation domain audit (design only)

- [x] Verified Git state: `develop`, HEAD `7226a1d`, 196 pending entries (97 modified, 99 untracked entries), 0 staged, 0 deleted, `git diff --check` clean, `docker_nuke.sh` preserved.
- [x] Verified inventory: 73 Prisma models, 44 enums, 89 migration directories, last `00000000000088_bulk_attempt_fencing`.
- [x] Inventoried the effective AI domain: ingress, inbox boundary, FSM V2, orchestrator, registries, providers, tool runners, 12 internal tools, external HTTP tools, logger, multimodal, streaming, admin AI, handover, internal test surface and seed.
- [x] Classified AI Prisma models: 8 AI core models have no tenant owner; `CommunicationLine` is tenant-scoped with a historical partition; `AiRun`/`AiToolCall` are derived evidence without tenant, principal or attempt.
- [x] Confirmed tenant AI execution is blocked before the engine; containment is a block plus historical scopes, not isolation.
- [x] Confirmed 16 defects (AID-01…AID-16), no Critical, and separate potential risks (AIR-01…AIR-16).
- [x] Confirmed absence of workflow engine, automation engine, memory service, knowledge base, embeddings, vector search, RAG, browser automation and multicotizador.
- [x] Designed (conceptually) the AI principal, durable execution context, per-call tool authorization, quota reuse, revocation, recovery and workflow ownership.
- [x] Executed the focused non-destructive AI/FSM test subset with fake/mocked providers: 27 suites, 320 tests passed.
- [x] Produced `AI_DOMAIN_AUDIT.md`, `AI_AGENT_AND_TOOL_INVENTORY.md`, `AI_EXECUTION_AND_WORKFLOW_ISOLATION_PLAN.md`, `AI_SECURITY_MATRIX.md`, `AI_DOCUMENT_QUOTATION_REFERENCE_FLOW.md`.
- [ ] 2.8B AI agent data ownership and configuration isolation (not started).
- [ ] 2.8C AI execution context and tool authorization (historical and human-initiated boundaries implemented; commercial acceptance pending).
- [ ] 2.8D tenant-aware workflows and automation (not started).
- [ ] 2.8E messaging, handover and document integration (not started).
- [ ] 2.8F AI quotas, credentials and external effects (not started).
- [ ] 2.8G security, recovery and observability (not started).
- [ ] 2.8H security verification and final acceptance (not started).

No tenant enabled. No AI tool enabled on private resources. No commercial
authorization. Phase 2.8B not started.

## Phase 2.8B record

- Implemented AI configuration ownership (`owner_scope` + `tenant_id`), PostgreSQL integrity triggers, contextual uniqueness and immutable ownership.
- Contained the legacy `/admin/ai` surface to the historical partition; added tenant configuration routes `/tenant/ai` with `tenant.ai.configuration.read|manage`.
- Redacted AI line/tool DTOs; closed the external credential catalogue; mandatory allowlist, HTTPS, no redirects and bounded responses.
- Removed phone-independent global default leakage in `AgentRegistry` and constrained line resolution by owner.
- Added two-tenant PostgreSQL/HTTP matrices, upgrade verification and full regression.
- Did not enable AI execution, tools, bots, capabilities or tenants. 2.8C not started.

Acceptance: `AI_CONFIGURATION_SECURITY_ACCEPTANCE.md`.

## Phase 2.8C record

- [x] Scoped batch keys, AIR-02 line selection and secret-sentinel coverage.
- [x] Historical execution identity, bound local tool authorization and invocation receipts.
- [x] Private `human_initiated` admission behind default-off gate, catalogue-only `tenant.ai.execution` and `ai_execution`; live delegation; transaction-bound CRM/ticket/handover adapters; abandoned-run recovery/quarantine.
- [ ] Full execution acceptance: authenticated producer/HTTP surface, autonomous persisted policy, private outbound/consent, quotas and independent review remain open. 2.8C is not commercially closed.

No commercial enablement or 2.8D implementation. Evidence: `docs/saas/multi-tenancy/AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md`.

## Phase 2.8D.0 record — design only

- [x] Recovered the effective baseline: 73 Prisma models, 45 enums, 92 migration directories,
      HEAD `eecaaf3`, 123 pending entries, 35 commits ahead of `origin/develop`, no staged files.
- [x] Audited every `AiRun` producer: only `historical_compat` is reachable in production;
      `human_initiated` has no producer; `AILogger.startRun` remains a second writer.
- [x] Confirmed no authenticated execution route, no workflow model and no autonomous policy.
- [x] Confirmed the 2.8C.1 guarantees against migration 91 and the authorization service.
- [x] Recorded that a 90 → 91 upgrade was not explicitly tested; only fresh deploy is evidenced.
- [x] Designed the producer frontier, workflow engine (ADR-007), ownership/versioning,
      execution/recovery, trigger policy and security/test matrix.
- [x] Updated the isolation plan, README, rollout plan, blocker register and dependency register.
- [ ] 2.8D.1 authenticated producer, workflow ownership and versioning (not started).
- [ ] 2.8D.2 durable execution and step runtime (not started).
- [ ] 2.8D.3 shared tool authorization, checkpoints and recovery (not started).
- [ ] 2.8D.4 trigger, waiting and resume foundations (not started).
- [ ] 2.8D.5 security verification and final acceptance (not started).

No code, schema, migration, route, workflow, trigger or grant was created. Gates, capability and
permission remain off. Evidence:
`docs/saas/multi-tenancy/AI_AUTHENTICATED_EXECUTION_PRODUCER_DESIGN.md`,
`WORKFLOW_ENGINE_ARCHITECTURE.md`, `WORKFLOW_SECURITY_AND_TEST_MATRIX.md`.

## Phase 2.8D.2 - durable workflow execution

Implemented the deterministic engine core: `WorkflowExecution`,
`WorkflowStepExecution`, `WorkflowStepAttempt`; manual authenticated admission;
contextual idempotency; durable dispatch; claim/lease/UUID-token fencing;
deterministic `validate_input`/`transform_data`/`condition`/`finish`; branch and
inclusive-join evaluation; transactional checkpoints; bounded recovery;
cancellation; revocation; fairness cursor reuse; backpressure; allowlisted
DTOs; PostgreSQL and multi-process tests. Migration
`00000000000093_workflow_execution_and_step_runtime`. Gates, capability and
permissions remain off and no tenant is enabled. AI steps, domain tools, waits,
triggers, bots and sends remain blocked. Evidence:
`WORKFLOW_PHASE_2.8D.2_ACCEPTANCE.md`, `WORKFLOW_DURABLE_EXECUTION.md`.

<!-- phase-2.8d.3 -->
## Phase 2.8D.3 update

- AI admission is durable: an `AiRun` may exist as `pending` before a worker
  claims it. No `running` row represents unclaimed work.
- `ai_execution` and `domain_tool` steps are integrated behind an injected
  effect runtime. Every operational gate remains off by default.
- Workflow steps can be `waiting` (child/effect in progress, no concurrency
  slot) or `uncertain` (terminal, never retried automatically).
- Domain effects keep a durable receipt in `workflow_step_effects`. A confirmed
  effect is adopted, never repeated; incompatible arguments are rejected.
- The AI worker and dispatcher are not deployed, and no tenant, bot or
  commercial capability was enabled.
- Details: `WORKFLOW_PHASE_2.8D.3_ACCEPTANCE.md`, `AI_DURABLE_EXECUTION_DISPATCH_AND_WORKER.md`,
  `WORKFLOW_AI_STEP_INTEGRATION.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
  `WORKFLOW_EFFECT_RECEIPTS_AND_UNCERTAIN.md`, `WORKFLOW_DOMAIN_EVENTS_AND_RECOVERY.md`.

<!-- phase-2.8d.3.1 -->
## Phase 2.8D.3.1 update

- The AI worker now renews its lease with a fenced PostgreSQL update at one
  third of the lease. The heartbeat never extends the deadline, never resets
  budgets and never restores revoked authority; failure aborts local work.
- Real independent Node processes verify exclusive AI claim, crash after claim,
  prolonged calls, killed workers, late writers, cancellation, revocation and
  deadline behavior.
- Independent processes also verify domain-effect recovery: no duplicate
  mutation after a crash between the confirmed receipt and the workflow
  checkpoint, and a late writer is fenced.
- Ticket domain events are written in the same transaction as the domain effect
  and the receipt through the transactional notifier; the outbox relay
  publishes after commit.
- Fairness across work classes is still **not measured**. The invalidation
  latency under full load was reproduced and classified as environment/load
  contention, not a data-integrity defect; authoritative checks still deny
  revoked operations.
- All gates remain off. No tenant, bot, workflow or external tool was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.3.1_STABILITY_AND_ACCEPTANCE.md`,
  `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`,
  `WORKFLOW_DISTRIBUTED_EFFECT_RECOVERY_VERIFICATION.md`.

<!-- phase-2.8d.4 -->
## Phase 2.8D.4 update

- `wait_for_event` suspends durably on a tenant-owned `WorkflowWait`; the worker
  releases its attempt, lease and concurrency slot while the wait is open.
- A durable event inbox with a closed catalogue correlates events by tenant,
  event type and the conversation bound to the execution. No phone or name is a
  correlation identity.
- Resume revalidates the original principal. Manual resume requires
  `tenant.workflows.execution.resume` (catalogue only, no grant) and records the
  resuming actor as evidence, never as a new authority.
- Consumption and the step checkpoint are atomic and idempotent; expiration,
  cancellation and revocation are one-way and physically guarded.
- Autonomous triggers, bots, private sends, external tools and commercial workflow
  enablement remain blocked.
- Detail: `WORKFLOW_PHASE_2.8D.4_ACCEPTANCE.md`, `WORKFLOW_DURABLE_WAITING.md`,
  `WORKFLOW_EVENT_CORRELATION_AND_RESUME.md`,
  `WORKFLOW_TRIGGER_BOUNDARY_AND_AUTONOMY.md`,
  `WORKFLOW_WAIT_EXPIRATION_AND_RECOVERY.md`.

<!-- phase-2.8d.5.1 -->
## Phase 2.8D.5.1 update

- SEC-WF-01 / ADV-04 corrected: `tenant_work_scheduler` is keyed by
  `(tenant_id, work_class)` (`outbox | bulk | workflow | ai`) in migration 97.
  Each claim path keeps its own rotation and deferral; a class cannot move a
  tenant in another class's queue.
- The historical skew regression was inverted: the mixed outbox/bulk run now
  matches the independent run exactly (outbox 6/7/7, bulk 4/3/3) and all four
  predeclared criteria hold. A finite run is not a universal proof.
- SEC-WF-02: `WorkflowConsumerRuntime` wires the runner and AI worker behind
  default-off gates, with fail-closed configuration, one interval per consumer,
  no overlapping cycles and controlled shutdown. No worker was deployed.
- Existing cursor rows become `outbox`; no accepted work is stored in the cursor.
  Mixed-version workers are incompatible (old `ON CONFLICT (tenant_id)` fails
  closed), so a coordinated consumer upgrade is required.
- No capacity was multiplied: the semaphore, token bucket and per-tenant/line
  limits are unchanged. Suspended tenants are excluded from outbox and bulk too.
- Adversarial matrix: 29 DIRECT / 3 PARTIAL (#9, #11, #18).
- No tenant, bot, workflow, provider, tool or automation was enabled.
- Detail: `WORKFLOW_PHASE_2.8D.5.1_ACCEPTANCE.md`,
  `CROSS_WORKLOAD_FAIRNESS_PARTITION.md`.

<!-- phase-2.8e.0 -->
## Phase 2.8E.0 architecture checkpoint (2026-12-14)

- Read-only audit and design. No functional code, schema, migration, permission,
  capability or gate changed; no commit or deployment.
- Verified: 82 models, 54 enums, 98 migrations (last 97), workflow lifetime
  900 s default / 3600 s max, event catalogue with one enabled manual-resume
  event and one blocked inbound-provider event.
- Confirmed: tenant inbound AI turn is blocked by the orchestrator guard; no
  inbound workflow event producer; documents are not processed by the AI turn;
  native document text is a stub; OCR exists only on the internal test surface.
- Delivered the 2.8E.0 design set and a Proposed ADR-008; verdicts A/C/D/E/F
  approved as design with conditions, G blocked by insufficient evidence.

## Phase 2.8E.1 (inbound events and resource binding)

- Implemented the authenticated inbound event producer inside the message
  transaction, behind `WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED` (default off).
- Migration 98 enables only the `conversation.message_received` catalogue data
  row; no capability, permission, grant, tenant or bot.
- Added human-control containment at wait consumption and preserved the
  original `human_initiated` principal.
- Direct two-tenant/two-line signed-webhook evidence completes adversarial #11;
  #9 is deferred to 2.8E.2. No autonomous AI execution is enabled.
- Evidence: `docs/saas/multi-tenancy/AI_PHASE_2.8E.1_ACCEPTANCE.md`.

### Phase 2.8E.2 - handover, human control and conversational authority

- Added a fail-closed control state machine over the existing attendance,
  kill-switch, flow, handover and status fields; no new table or column.
- Added the tenant-aware `POST /tenant/messaging/conversations/:id/release`
  contract (manage permission + messaging capability) with audit and a durable
  realtime event. Return of control never resumes a workflow or AI run.
- Manual and inbound wait resume are contained under human control; pending
  inbound events are parked at return and never replayed.
- AI live guard and `domain_tool` effects re-read control in their own
  transactions. Assignment writes are serialized on the conversation row.
- Adversarial #9 is now DIRECT (foreign tenant ticket, same-tenant ticket
  outside the binding, step-output substitution, post-admission handover,
  incompatible repeat) with no mutation, receipt, event or checkpoint.
- No migration, permission, capability, grant, gate, tenant, bot or provider was
  enabled. Approval remains design-only. 2.8E.3 was not started.
- Evidence: `docs/saas/multi-tenancy/AI_PHASE_2.8E.2_ACCEPTANCE.md`.

## 2.8E.3 private document processing (2026-12-14)

- Implemented migration 99 (`document_processing_jobs`,
  `document_processing_results`, `document_processing_pages`), the `document`
  work class, tenant HTTP surface, ownership reader, bounded PDF inspection,
  native/OCR adapter ports, durable claim/lease/fencing/recovery/cancel/deadline
  and per-page provenance.
- Native PDF extraction and productive OCR are blocked: no parser or OCR engine
  is authorized. Tests use an explicitly fake OCR adapter and a fixture native
  extractor only to exercise orchestration.
- No permission, capability, grant, tenant, bot, workflow, provider or message
  was enabled. No real document or credential was used.
- Evidence: fresh migration, real upgrade 98 -> 99, backend and PostgreSQL
  suites in `docs/saas/multi-tenancy/AI_PHASE_2.8E.3_ACCEPTANCE.md`.

## 2.8E.4 structured document extraction (2026-12-14)

- Scope: turn an authorized, confirmed document processing result into
  versioned structured data with deterministic validation and per-field
  evidence; evaluate the pending PDF parser/OCR decision; complete the direct
  evidence of adversarial scenario #18.
- Implemented: migration 100 (job/result/field/evidence), schema registry and
  digest pinning, strict untrusted-output parsing, evidence offsets verified
  against persisted pages, deterministic validation, decoupled provider port
  with deterministic/hostile fakes, durable claim/lease/fencing/recovery,
  minimal tenant API and human confirmation. The `document` work class and the
  existing scheduler are reused; no new scheduler, grant or capability.
- Not implemented: real AI provider, real PDF parser, productive OCR, parser
  sandbox, full quotation case, WorkflowWait integration. Phase 2.8E.5 was not
  started.
- Evidence: `docs/saas/multi-tenancy/AI_PHASE_2.8E.4_ACCEPTANCE.md`.

## Phase 2.8E.5 - Durable quotation case and workflow integration

- [x] Durable `QuotationCase` aggregate with optimistic versioning.
- [x] Verified document references and consolidated fields.
- [x] Deterministic readiness and structured missing information.
- [x] Quotation workflow operations and existing `WorkflowWait` resume.
- [x] Provider-neutral adapter port and deterministic fake adapter.
- [x] Idempotent request identity, claim/lease/fencing, uncertain outcome.
- [x] Migration `00000000000101_durable_quotation_cases`.
- [x] Unit, PostgreSQL and workflow integration suites.
- [ ] Phase 2.8E.6 (not started).


## Phase 2.8E.6 (2026-12-14)

Acceptance performed; no 2.8F started; commercial authorization blocked. See `docs/saas/multi-tenancy/AI_PHASE_2.8E.6_FINAL_ACCEPTANCE.md`.


## Phase 2.8F.0 (2026-12-14)

- [x] Phase 2.8F.0 (audit and architecture) documented.
- [x] Phase 2.8F.1 (credentials and identities) — implemented boundary with a non-productive SecretStore. See `AI_PHASE_2.8F.1_ACCEPTANCE.md`.
- [x] Phase 2.8F.2 (budgets, ledger, fairness) — implemented boundary, evidence in its acceptance file.
- [x] Phase 2.8F.3 (tool and external-effect boundary) — implemented boundary, evidence in its acceptance file.
- [ ] Phase 2.8F.4 (reconciliation and approval) — not started.
- [ ] Phase 2.8F.5 (parser, OCR, adapters) — not started.
- [ ] Phase 2.8F.6 (security and acceptance) — not started.

No provider, parser or OCR engine is approved. Commercial authorization remains
blocked. See `docs/saas/multi-tenancy/AI_PHASE_2.8F.0_ARCHITECTURE_ACCEPTANCE.md`.

## Phase 2.8F.2 - resource budgets, usage ledger and quotation fairness

- Budget authority in PostgreSQL: versioned policies, UTC periods, durable
  reservations, idempotent settlement, uncertain holds, overage and an
  append-only ledger with verifiable projections.
- E6-F04 fixed by adding the `quotation` class to the existing tenant work
  scheduler and bounding per-tenant in-flight requests.
- Migration 103; no tenant policy, grant, capability or provider enabled.
- Billing, prices, real providers, parser/OCR, universal reconciliation and
  commercial autonomy remain out of scope.
- Evidence and verdicts: `AI_PHASE_2.8F.2_ACCEPTANCE.md`.


## Phase 2.8F.3 - external operation catalogue, effect binding and controlled transport

- [x] Additive migration `00000000000104_external_effect_authorization_and_binding`:
      closed `provider_operation_catalog` (11 operations, all blocked,
      immutable), `external_tools` capability enum value, catalogue-only
      `tenant.tools.external.execute` permission with no grant,
      `external_effect_bindings`, `external_effect_budget_bindings`,
      append-only `external_effect_evidence`, and ownership/identity/lifecycle/
      hold/evidence triggers. Fresh and 103 → 104 upgrade verified on disposable
      PostgreSQL.
- [x] Closed operation catalogue and server-derived request/destination/
      credential/budget policy; every production entry blocked; no HTTP route
      or OpenAPI change.
- [x] `ExternalEffectGateway` with default-off gate, authorization port,
      pre-call revalidation, credential lease revalidation, durable binding
      before send, output guard, replay/conflict semantics and fenced outcome.
- [x] Control-time SSRF policy and resolve-and-pin destination; controlled
      HTTPS transport refusing redirects, compression, non-JSON and
      byte/timeout excess; local TLS tests only.
- [x] Budget reserve-before-dispatch and exact hold binding; confirmed settles
      the held quantity, definitive failure releases with `not_invoked`
      evidence, uncertain retains the hold; no settlement on stale fence.
- [x] Unit + PostgreSQL suites for boundary, triggers and upgrade; full
      backend unit suite verified 2397 passed / 3 skipped; PostgreSQL suite
      results recorded in `AI_PHASE_2.8F.3_ACCEPTANCE.md`.
- [x] Documentation: six Phase 2.8F.3 documents, ADR-009, design/security docs
      and this register updated.
- [ ] Reconciliation and human approval (Phase 2.8F.4) — not started.
- [ ] Real provider adapters, parser/OCR, network egress policy, production
      wiring and independent review — not started/blocked.

No provider, tool, capability, permission grant, tenant policy, IAM identity
or secret was enabled. No commit or push was made.

## Phase 2.8F.5.0 - readiness and dependency approval gate

- [x] Re-validated F.4: 17 unit, 19 PostgreSQL, 104→105 upgrade, F.3/F.2
      regression 38/38, full backend unit suite, frontend suite/typecheck/build.
- [x] Inventoried the baseline: 111 models, 82 enums, 106 migration directories,
      14 capabilities, 13 external-effect routes (the F.4 report said 11), gates
      default-off, no grant for the four F.4 permissions.
- [x] Evaluated exact candidates without installing: `pdfjs-dist@6.5.438`,
      system Tesseract 5.5.0 / `tesseract.js@7.0.0`, `@napi-rs/canvas@1.2.1`,
      `@google-cloud/secret-manager@8.1.0`, with licenses, engines,
      dependencies, integrity hashes and OSV queries.
- [x] Defined the isolated document runtime (tiers, controls, protocol, limits,
      cleanup, recovery, one test per guarantee). `child_process` is not
      claimed as isolation.
- [x] Audited budget coverage across seven consumers: one wired, zero enforced,
      six bypass paths; RB-LIMITS remains open.
- [x] Recorded twelve approval decisions (A-L), all pending explicit approval,
      and ten verdicts.
- [ ] Install any dependency, implement F.5.1, or enable a provider — **not
      started, by design**.

No dependency was installed, no migration was created, no grant was added and
no tenant, provider, parser or OCR was enabled. No commit or push was made.
Evidence: `AI_PHASE_2.8F.5.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.1 (2026-12-15)

- [x] Pin and install `pdfjs-dist@6.5.438` after integrity/OSV validation.
- [x] Implement the sandboxed native PDF extractor and strict IPC.
- [x] Enforce `document_pages` budget around the real parser.
- [x] Real isolation, corpus and PostgreSQL budget tests.
- [x] F.5.2: local OCR, rasterization and the separate OCR budget operation.
- [ ] Object-stream decision and Tier 2 runtime.
- [ ] RB-LIMITS, D-REC, RB-IDENTITY, RB-INV, RB-CAPACITY, D-REVIEW, D-RET.

## Phase 2.8F.5.3 (2026-12-15)

- [x] Validate `@google-cloud/secret-manager@8.1.0` metadata and integrity.
- [x] Record the Node `>=22` incompatibility with `node:20-alpine`; install nothing.
- [x] Implement `GcpSecretManagerSecretStore` behind the injected SDK boundary.
- [x] Closed reference grammar, exact numeric version and server-built resource name.
- [x] CRC32C, UTF-8, size and control-character payload validation.
- [x] Bounded error classification, timeout and retries disabled.
- [x] CredentialResolver operation binding and post-await revalidation preserved.
- [x] 56 unit tests and 6 real-PostgreSQL tests with an injected client.
- [x] Identity/IAM candidate runbook (not executed).
- [ ] Owner authorization of SDK `6.3.0` or a Node 22+ runtime.
- [ ] `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`, `D-REC`.

## Phase 2.8F.5.3.1 (2026-12-15)

- [x] Confirm Node 20 is EOL and the SDK requires Node `>=22`.
- [x] Evaluate Node 22.24.0; reject it after the OCR sandbox WASM OOM.
- [x] Pin Node 24.24.0 LTS by tag + digest in Dockerfiles, CI and `.nvmrc`.
- [x] Install `@google-cloud/secret-manager@8.1.0` exactly.
- [x] Pin `google-gax@6.18.0` / `google-auth-library@11.4.0` for that subtree.
- [x] Verify the real SDK contract on a local gRPC transport (5 tests).
- [x] Build backend/frontend images; start API, worker and frontend.
- [x] Full regression under Node 24.24.0 (backend, PostgreSQL, frontend).
- [ ] GCP identity/IAM and a real ADC flow (`RB-IDENTITY`).
- [ ] F.5.4 provider selection, data policy, output schema and budget wiring.

## Phase 2.8F.5.4.0 (2026-12-15) — design/readiness only

Scope overrides prior functional-phase instructions for this checkpoint:
**evaluation, directed local checks and documentation only**. No new
dependency, functional code, schema or migration. Preserve `develop`, existing
dirty work, runtime pins and `docker_nuke.sh`; no commit/push/deploy.

- [x] Recover AGENTS/SDD-style odd records, Engram, CodeGraph and Git evidence.
- [x] Confirm 111 models / 82 enums / 107 migrations (last 106), Node 24.24.0
  and installed Secret Manager 8.1.0; retain independent 768 MiB runtime.
- [x] Recheck effective providers and budget coverage (3/7 wired, two local
  document guards demonstrated; AI/extraction/quotations/outbox uncovered).
- [x] Fresh targeted tests: **15 suites, 295/295** with ambient `.env` reads
  blocked; reuse full F.5.3.1 regression as **historical** evidence.
- [x] Evaluate official model/schema/usage/pricing/terms documentation without
  provider calls; recommend OpenAI `gpt-5.4-mini-2026-03-17`, Anthropic
  `claude-sonnet-5-5` secondary, both pending approval.
- [x] Define minimized text-only candidate contract, closed fields/evidence,
  prompt-injection boundary, credential/three-unit budget/transport/uncertain
  design and 60-fixture synthetic corpus plan (not executed).
- [x] Record required future extraction effect-kind/catalogue/receipt/atomicity
  changes; no migration implemented or historical migration modified.
- [x] Create seven requested documents; update ten existing records.
- [ ] Owner approval of decisions A–L and future additive database scope.
- [ ] F.5.4.1 authorized adapter/credential/budget implementation — **NOT STARTED**.
- [ ] Any real synthetic-only provider experiment — **NOT AUTHORIZED**.
- [ ] Real-data transfer, IAM/credentials/policies/grants/tenant enablement —
  **NOT AUTHORIZED / NOT PERFORMED**.
- [ ] RB-IDENTITY, RB-LIMITS, RB-INV, RB-CAPACITY, D-REVIEW, D-RET, D-REC.

Technical design does not authorize commercial operation. Evidence/decisions:
`docs/saas/multi-tenancy/AI_PHASE_2.8F.5.4.0_READINESS_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
- [x] F.5.4.1: OpenAI Responses adapter codec/adapter, P-13 credential-kind enforcement, StructuredExtractionJob effect binding (migration 107), measured usage + atomic settlement, local TLS contract. Operations remain blocked/default-off. F.5.4.2 not started.

## Phase 2.8F.5.4.1.1 update (2026-12-15)
- [x] F.5.4.1.1: lease-recovery decision matrix, pinned durable-result adoption, containment without re-invocation, and multiprocess SIGKILL crash injection A-H on real PostgreSQL. Orphan hold and post-settlement recovery remain documented conditions. F.5.4.2 not started.

## Phase 2.8F.5.4.2 update (2026-12-15)
- [x] F.5.4.2: deterministic evidence/value support policy; provider ambiguity preserved as review state; allowed-field projection with sensitive fields withheld; envelope model-identity check; page extraction-method check; contradictory extraction state propagated into QuotationCase consolidation; invoice-value confirmation in readiness ruleset v2; reproducible synthetic quotation corpus. Migration 108 not required. F.5.4.3 not started.
- [ ] Cross-schema field mapping (brand→make, particularUse→privateUse, person-type vocabulary, adaptations/specialEquipment type) remains a product decision.
- [ ] Real-model evaluation, real credentials, data transfer and tenant enablement remain NOT AUTHORIZED / NOT PERFORMED.

## Phase 2.8F.5.4.2.1 update (2026-12-16)
- [x] F.5.4.2.1: closed versioned extraction→quotation mapping contract (brand→make, particularUse→privateUse, personType equivalence, explicit-declaration booleans, invoiceValue minor units) with state-capping and durable provenance; sentinel-verified minimization boundary (page text sent verbatim — real-data transfer stays blocked); evidence-integrity boundary tests; readiness fix for absent optional fields; 12-test real E2E (PDF.js/Tesseract → OpenAI adapter over local TLS → QuotationCase). Migration 108 not required. F.5.4.3 not started.
- [ ] Full regression evidence on the pinned Node.js 24.24.0 runtime (image verified; host evidence on 24.22.3).
- [ ] Real-model evaluation, privacy/retention approval, real credentials and tenant enablement remain NOT AUTHORIZED / NOT PERFORMED.

## Phase 2.9A/B update — SaaS local MVP reorientation (2026-12-15)
- [x] Roadmap reoriented: Phase 2.9 Frontend SaaS → Phase 3 Platform Administration → Phase 4 Plans/Subscriptions/Billing → Phase 5 Inventory → Phase 6 Commercial Catalog → Phase 7 Local Deployment & Functional Acceptance. Phase 2.8 AI work deferred with gates intact, not cancelled (`docs/saas/AI_PHASE_2.8_DEFERRED_WORK.md`).
- [x] 2.9A inventory/architecture/navigation docs under `docs/saas/` (SAAS_LOCAL_MVP_ROADMAP, SAAS_FRONTEND_INVENTORY, SAAS_FRONTEND_ARCHITECTURE, SAAS_NAVIGATION_AND_BRANDING, SAAS_LOCAL_ACCEPTANCE_CHECKLIST).
- [x] 2.9B platform admin at `/platform/*`: SUPER_ADMIN guard + layout (sidebar, breadcrumbs, mobile sheet), real tenants dashboard/list/detail with persisted branding, audited status change and capability toggles against existing `/tenants` API. Honest pending placeholders (no fake data) for users/plans/subscriptions/usage/providers/audit/settings.
- [x] 2.9B workspace: dynamic tenant brand in sidebar header, tenant selector moved into desktop/mobile headers, breadcrumbs, disabled Commerce/Subscription nav entries with reasons, central-admin link only for SUPER_ADMIN.
- [x] Safe branding lib (`lib/shared/tenant-branding.ts`) reused by existing provider: opaque hex only, http(s)/site-relative logo only, control-stripped names.
- [x] Evidence: frontend typecheck 0 errors; 116 files / 693 tests passed (+19 new); production build OK incl. all `/platform/*` routes; local build smoke 200s and `/admin` 307. Backend untouched in this checkpoint (reported baseline 2638 unit / 1169 PostgreSQL not re-run). Local runtime was Node v24.22.3 vs approved 24.24.0 — align in Phase 7.
- [ ] No contracts yet: global users, audit query, plans/subscriptions/billing, inventory, catalog (Phases 3-6). Workspace screens still on legacy platform APIs pending incremental `/tenant/*` migration.
- [ ] Commercial rollout blockers remain OPEN; nothing in 2.9 enables AI/providers/messaging by default. No commit/push/deploy.

## Phase 2.9C–G update — SaaS Workspace Functional Integration (2026-12-15)
- [x] 2.9C access/onboarding verified against existing `/auth/*` flows (invitation flow untouched; server-generated temporary password preserved; plans/checkout still pending Phase 4).
- [x] 2.9D dashboard: bounded per-module aggregates only (no global stats, no invented numbers); module status + quick links + branding.
- [x] 2.9E CRM on `/tenant/crm`: search/cursor pagination, create/edit/detail, tags (assign/remove/bulk), departments (schedule/exceptions/availability/deactivate), neighborhoods read-only. Contact deletion stays blocked (409) and is shown as such.
- [x] 2.9F on tenant APIs: conversations (read/status/assign/transfer/release; sends only behind capability+permission and the server gate), tickets (CRUD-lite + close/assign/transfer + messages), notifications (list/unread/mark read/all).
- [x] 2.9G campaigns/templates on `/tenant/*`: create with consent + citizen/CSV audiences, results rates; execute is authorization/preparation, never rendered as sent. Templates list/create/delete/analytics per authorized line.
- [x] Tenant switching: abort + generation guard in `useTenantFetch`; late responses discarded (tested). Two-tenant isolation verified live (cross-tenant 403).
- [x] Local isolated environment: new `nexo_saas_local` database (108 migrations), guarded idempotent seed (`SEED_TENANT_WORKSPACE=1`) with 2 demo tenants, owners, readers and minimal dataset. Backend on :8000, frontend build on :3000.
- [x] Evidence: frontend 706/706 tests (13 new), typecheck 0, ESLint clean on touched files, production build OK; backend typecheck 0, focused suite 14/14, seed double-run idempotent. HTTP smoke 200s on integrated routes.
- [ ] Browser visual smoke (login/selector/responsive/reload persistence): pending manual pass — no browser automation available in this environment.
- [ ] Node 24.24.0 alignment (local was 24.22.3) — Phase 7.
- [ ] Not migrated yet: mensajes-masivos screen (bulk client ready), eventos, accesos, equipo, configuración, ai/* — legacy platform screens, not presented as tenant data.
- [ ] Commercial rollout blockers remain OPEN; nothing in 2.9C–G enables AI/providers/messaging by default. No commit/push/deploy.

## Phase 3 update — Platform Administration (2026-12-16)
- [x] Central administration completed on existing models (no new migration; 107 remains last): new SUPER_ADMIN router `/platform/*` for summary, global users, tenant memberships (invite/suspend/reactivate/resend/roles), tenant roles & permissions, budget policies (versioned), usage periods, provider-credential metadata (never secret references) and audit queries; tenant status change now accepts optional reason and rejects returning to `pending`. Frontend: real dashboard, cursor-paginated tenant list, editable detail (info/branding/status/capabilities/memberships/roles/budgets/usage), and functional `/platform/{usuarios,cuotas,consumo,proveedores,auditoria}`; planes/suscripciones/configuracion stay honest pending placeholders for Phase 4/env config.
- [x] Evidence: disposable-PostgreSQL `platform-admin.postgres.test.ts` 10/10 (owner 403, unauthenticated 401, invalid UUID 400, protected owner membership/role, invitation without hash exposure, budget versioning/supersede, provider metadata without secret reference, sanitized audit, lifecycle reason persisted); regression tenant-management+capabilities 15/15 and tenants unit/integration 40/40; frontend vitest 709/709, typecheck/ESLint/build OK; read-only HTTP smoke on `nexo_saas_local` (summary + `/platform/*` 200). Full record: `docs/saas/PHASE_3_PLATFORM_ADMINISTRATION_ACCEPTANCE.md`.
- [ ] Browser visual smoke of `/platform/*` pending manual pass (no browser automation here); local `next start` on :3000 still serves the previous build until restarted. `test:structure` failure on `components/workspace` is pre-existing from 2.9C–G, untouched.
- [ ] Node 24.24.0 alignment (local 24.22.3) — Phase 7. Phase 4 (plans/subscriptions/billing) not started. No commit/push/deploy.

## Phase 4 update — Plans, Subscriptions & Billing (2026-12-16)
- [x] Commercial domain implemented (additive migration 108; 109 total, no prior migration touched): versioned plans with immutable published versions, server-priced integer-minor prices, closed entitlements (existing capabilities + commercial limits + future `inventory`/`catalog` modules not functional), one principal subscription per tenant with explicit lifecycle, idempotent checkout + `PaymentEvent` processing behind a `PaymentProvider` port, exactly-once provisioning reusing Phase 1 onboarding, internal (non-fiscal) billing documents, simulated renewal/cancel/plan-change/maintenance ops, and commercial gating inside `TenantCapabilityService` without replacing RBAC/gates/budgets. Transitional `legacyCommercialExempt` keeps pre-Phase-4 tenants unblocked until explicit incorporation (checkout or platform assignment).
- [x] Surfaces: `/platform/{planes,suscripciones}` functional (SUPER_ADMIN), landing `#planes` from published catalogue, `/registro?planPriceId=` checkout with guarded local fake payments (`BILLING_FAKE_PAYMENTS_ENABLED`, never production), `/admin/suscripcion` tenant self-service (mutations owner-only). Synthetic seed: 3 demo plans, Alfa active, Beta expired.
- [x] Evidence: disposable-PostgreSQL `billing.postgres.test.ts` 7/7 + platform/tenant regression 13/13; backend full suite 2686 passed (3 OCR-engine env failures, unrelated); PostgreSQL full suite 1174 passed — 12 Phase-4-collateral failures in migration-upgrade fixtures fixed via raw-SQL legacy inserts (suites now 16/16), remaining failures are the same OCR-engine environment tests + 1 multiprocess latency assertion; frontend vitest 712/712 with `test:structure` 4/4 (SaaS `workspace` alias registered in that test, fixing the pre-existing Phase 2.9C–G failure noted above); typechecks/builds OK; full HTTP E2E + restart persistence on `nexo_saas_local`. Full record: `docs/saas/PHASE_4_SUBSCRIPTIONS_AND_BILLING_ACCEPTANCE.md`.
- [ ] Browser visual smoke pending manual pass (no browser tool here); Node 24.24.0 alignment — Phase 7. No commit/push/deploy.

## Phase 5 update — Inventory Management (2026-12-16)
- [x] Multi-tenant inventory module (additive migration 109; 110 total, no prior migration touched): categories, products with unified variants (simple products own a default variant), services without stock, warehouses + locations (default location), exact `DECIMAL(18,3)` balances and immutable input/output/adjustment/transfer/reversal movements with `FOR UPDATE` balance locking, in-transaction authoritative previous balance for adjustments, payload-bound idempotency (SHA-256), single compensating reversal, and same-transaction audit. Every private row carries `tenant_id` and composite `(tenant_id, id)` FKs make cross-tenant references physically impossible.
- [x] `inventory` capability added to the closed catalog and wired to the Phase 4 module entitlement in the commercial gate (subscription usable + tenant capability row + RBAC still required; a plan without inventory grants nothing; expired/suspended tenants blocked; `legacyCommercialExempt` unchanged and never a bypass). Four tenant permissions are catalogue rows without automatic grants.
- [x] API `/api/v1/tenant/inventory/*` (dashboard/alerts, categories, products/variants, warehouses/locations, balances read-only, movements + typed endpoints + reverse) with strict Zod contracts, pagination/filters and OpenAPI documentation. Stock changes only through movements.
- [x] Frontend `/admin/inventario` enabled in the workspace sidebar (permission + capability gated): dashboard with alerts, products (search/create/deactivate/detail/variants), categories, warehouses/locations, balances per warehouse, movement history with reversal, and input/output/adjustment/transfer forms with loading/empty/error states and toasts.
- [x] Evidence: backend typecheck/test-typecheck/lint(0 errors)/build OK; backend suite 2694 passed, 3 skipped, 0 failed; unit inventory contract 5/5; disposable-PostgreSQL `inventory.postgres.test.ts` 9/9; focused PostgreSQL regression billing+capabilities+inventory 28/28; full PostgreSQL regression 103/103 suites (1207 passed, 1 skipped, 0 failed); frontend typecheck/ESLint/`test:structure` 4/4/Vitest 712/712/build OK; local HTTP smoke 27/27; seed double-run idempotent. Fresh + 108→109 upgrade verified on isolated DBs. Full record: `docs/saas/PHASE_5_INVENTORY_ACCEPTANCE.md`.
- [x] Local profile: Pub/Sub client construction now depends on `REALTIME_DURABLE_ENABLED`, so the backend starts without ADC while the PostgreSQL invalidation poller remains authoritative (fail-closed; enabled providers still surface errors).
- [ ] Browser visual smoke of `/admin/inventario` pending manual pass (no browser automation here). Product images explicitly limited (no dedicated local adapter); CodeGraph sync unavailable in this environment (CLI/tool absent). No commit/push/deploy.

## Phase 6 update — Commercial Catalog (2026-12-16)
- [x] Multi-tenant commercial catalog (additive migration 110; 111 total, no prior migration touched): one main catalog per tenant with a unique normalized public slug, commercial publications over existing `Product`/`ProductVariant` (never a parallel product model), per-variant exact minor-unit prices, categories reused from inventory, publication states (draft/published/unpublished/archived), storefront settings and locally stored validated images. Every private row carries `tenant_id` with composite `(tenant_id, id)` FKs.
- [x] Availability is derived from `InventoryBalance` at read time (services need no stock); the catalog never stores a second quantity and never writes inventory. Public DTOs are an explicit allowlist without tenant/product/variant ids, SKU, quantities, warehouses, costs, storage keys, owner data or subscription data.
- [x] `catalog` capability added to the closed catalog and wired to the Phase 4 module entitlement in the commercial gate (usable subscription + tenant capability row + RBAC still required; plans without catalog, expired subscriptions and suspended tenants are blocked; `legacyCommercialExempt` never becomes a bypass). Three tenant permissions are catalogue rows without automatic grants.
- [x] API `/api/v1/tenant/catalog/*` (settings, dashboard, items, variants/prices, images, publish/unpublish/archive, inventory selection, preview) and the unauthenticated `/api/v1/public/catalogs/:slug` storefront plus opaque public image route. Public visibility is re-evaluated per request and revoked on unpublish/suspension/expiry.
- [x] Frontend `/admin/catalogo` (permission + capability gated) and public `/catalogo/[tenantSlug]` (+ product detail) with tenant branding, search, categories, featured grid, variants, availability, contact, share and voluntary WhatsApp link.
- [x] Evidence: backend suite 2699 passed / 3 skipped / 0 failed; catalog unit 5/5; disposable-PostgreSQL catalog suite 11/11; full PostgreSQL regression 104/104 suites; 1218 passed, 1 skipped, 0 failed (exit 1 solo por logs de teardown de Prisma al cerrar la base desechable, sin fallos de prueba); frontend 720/720 with `test:structure` 4/4; typechecks, ESLint and builds OK; 109→110 upgrade on an isolated DB; idempotent demo seed. Full record: `docs/saas/PHASE_6_COMMERCIAL_CATALOG_ACCEPTANCE.md`.
- [ ] Browser visual smoke pending manual pass (no browser automation here). Local image storage is development-only (no replication/lifecycle); production migration to managed object storage is documented. No commit/push/deploy.

## Phase 7 update — Local Deployment & Functional Acceptance (2026-12-16)
- [x] Local SaaS stack verified on Node 24.24.0 + PostgreSQL 16: dedicated `nexo_saas_local` database, 111 migrations (last 110_commercial_catalog), idempotent demo seed (double run), API :8000, Next dev :3000 and production build :3100. `docker-compose.saas-local.yml` (no Pub/Sub, no ADC, persistent volumes) validated with `docker compose config`.
- [x] Local mail capture without a real provider: `MAIL_PROVIDER=fake` can persist each rendered message as a private JSON file (0600) and `backend/scripts/local/mailbox.mjs` lists/reads them and extracts the activation URL. The temporary password remains server-generated and hashed.
- [x] Functional HTTP acceptance: smoke 55/55 (public catalogue, auth, platform, inventory, catalog, isolation, reader denial, expired Beta, idempotency, negative stock, reversal, image revocation, availability derived from stock) and onboarding 31/31 (checkout idempotency/tampering, rejected and approved simulated payments, exactly-once provisioning, local invitation, activation, login, workspace context, active subscription, suspension/reactivation).
- [x] Real browser acceptance (isolated playwright-core + local Brave, desktop and mobile): 101/101 checks for landing, login, register, activation, public catalog, owner onboarding → workspace, inventory, catalog, subscription, tickets, citizens, `/platform/*` and mobile workspace; no horizontal overflow, console errors or failed requests.
- [x] Defects found and fixed: tenant API envelope unwrapping in the frontend; CORS missing `X-Tenant-ID`; public image CORP blocking cross-origin embeds; pending owner membership not activated on invitation acceptance; tenant owners denied `/admin`; single-tenant manual selection; owner welcome without workspace entry; legacy global calls (`/ai-agents`, `/admin/departments`, notification replay) from workspace hooks; own-account notification preferences behind the panel guard; unhandled rejection in the authorization invalidation poller when PostgreSQL restarts; missing panel titles; `/admin/indicadores` 404.
- [x] Persistence: tenants, catalog items/images, inventory movements and mail outbox unchanged after API and PostgreSQL container restarts; API recovered and stayed `ready 200`.
- [x] Regression: backend 2704 passed / 3 skipped / 0 failed; PostgreSQL 104/104 suites, 1218 passed / 1 skipped / 0 failed (exit 1 only from Prisma teardown logs); frontend 723 passed; structure 4/4; typechecks, backend lint (0 errors) and builds OK.
- [x] P1-01: module entitlements (`inventory`, `catalog`) now provision tenant capability rows in Phase 7.1.

## Phase 7.1 update — Subscription Entitlement Provisioning

- [x] Additive migration 111 records plan vs administrative capability source; a renewal or plan change preserves an explicit suspension.
- [x] Compatible replay recovers a rolled-back activation; PostgreSQL covers concurrent confirmation, real rollback, and isolation from an unrelated tenant.
- [x] Real-browser acceptance on a disposable database completed the purchase journey, verified the default Owner denial, loaded both modules after an explicit platform grant and repeated the checks after API/PostgreSQL restarts (13/13 + 4/4). Final regression: backend 2704, PostgreSQL 1238 (106 suites), frontend 723.
- [ ] Initial Owner role policy needs explicit approval. Manual MVP testing can use tenant-scoped grants by a platform administrator.
- [ ] Productive commercial authorization remains blocked.
- Evidence and verdicts: [`PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md`](../../docs/saas/PHASE_7.1_ENTITLEMENT_PROVISIONING_ACCEPTANCE.md).

## Phase 7.2 update — Local seeding

- [x] Single seed entrypoint with explicit profiles, official `prisma db seed` aliases, no silent scope fallback.
- [x] Authorized destination policy: non-production, literal loopback, dedicated marked database, explicit opt-ins and disabled provider gates.
- [x] Deterministic, idempotent demo/scenarios datasets; existing tenants, passwords and manual edits are preserved.
- [x] Read-only verifier and PostgreSQL tests for fresh migrations, replay, recovery, concurrency, isolation and external-effect absence.
- [x] Fixed the zustand selector update loop found by browser smoke in conversations and notifications.
- [ ] Template lookup against Meta is unavailable in the local environment.
- [ ] Productive commercial authorization remains blocked.
- Evidence: [`PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md`](../../docs/saas/PHASE_7.2_DATABASE_SEEDING_ACCEPTANCE.md).

## Phase 7.3 update — Local MVP stabilization

- [x] Fixed the PostgreSQL suite teardown: `billing` and `platform-admin` leaked Prisma pools; the forced disposable-database drop logged after Jest. Full suite now exits 0 (106/106 suites, 1238 passed, 1 skipped).
- [x] Re-verified seeders on a fresh dedicated database: 112 migrations, full seed, replay with `created=0`, verifier exit 0, preserved identities/passwords/manual edits, zero external effects.
- [x] Executed the repository Compose stack in an isolated project: build, PostgreSQL, migrations, seeding, verification, API/frontend, health, login, smoke 73/73, restart and persistence.
- [x] Added non-destructive root commands `pnpm saas:setup` (alias `dev:setup`), `saas:doctor`, `saas:start`, `saas:status`, `saas:stop`.
- [x] Initial Owner role policy approved and implemented (`tenant-owner-v1`): closed allowlist of existing tenant permissions shared by provisioning, company creation, owner activation and seeders; outbound send, campaign execution, AI, workflows, external tools and global administration excluded.
- [ ] Productive commercial authorization remains blocked.
- Evidence: [`PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md`](../../docs/saas/PHASE_7.3_LOCAL_MVP_STABILIZATION_ACCEPTANCE.md).
