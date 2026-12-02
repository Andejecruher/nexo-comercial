# Nexo Comercial — SaaS Phase 01
Objective: deliver the multi-tenant SaaS core and prove contacts and tags isolation. Branch: feature/multi-tenant-saas, based on main at 9ac8466; existing local changes preserved.
Delivery: local only, no commits authorized. Forecast: more than 400 authored lines across accepted stages; publish strategy deferred. Runners: Prisma 5.22, PostgreSQL 16, Jest, Vitest.

## Specs

### S1 — Preparation and baseline

> Ejecutar la línea base existente y comprobar:
>
> No modificar el historial ni iniciar cambios estructurales hasta comprender la línea base efectiva.

### S2 — SaaS core

> Implementar autenticación global y contexto empresarial explícito por solicitud.
>
> Aprovisionamiento transaccional de empresas.
>
> Las 48 diferencias identificadas entre Prisma y PostgreSQL deberán mantenerse documentadas.
>
> Separar el derecho contractual a utilizar un módulo de su disponibilidad técnica.
>
> La protección del último propietario debe resistir operaciones concurrentes.

### S3 — Database and tenant isolation

> Establecer el contexto de PostgreSQL utilizando set_config con alcance transaccional.
>
> No utilizar configuración persistente de sesión para identificar el tenant en conexiones reutilizadas.
>
> Ejecutar las pruebas con PostgreSQL real y credenciales equivalentes al rol runtime.
>
> No habilitar todavía WhatsApp multi-tenant en producción.
>
> Mantener bloqueados los puntos de entrada inseguros, incluyendo API, workers, webhooks y eventos en tiempo real.

### S4 — Branding

> Implementar tenant_branding conforme al diseño aprobado.
>
> La ruta pública de branding por slug solamente debe exponer campos públicos expresamente autorizados.

### S5 — Contacts and tags

> Implementar un primer flujo completo y verificable de contactos y etiquetas.
>
> Permitir que el mismo teléfono exista en diferentes tenants sin que sus registros se mezclen.
>
> Evitar que respuestas tardías de solicitudes del tenant anterior sobrescriban el estado del tenant actual.

### S6 — Validation and handoff

> Comparar resultados con la línea base de 207 pruebas backend y 73 frontend.
>
> Si alguna condición no se cumple, reportar la fase como incompleta.
>
> No realizar commits ni push sin autorización.
>
> Detener la ejecución al concluir la Fase 01.

## Tasks

- [x] T1 · S1 · inline baseline checks · SQL/Prisma 60/60, selected Jest 207/207 and Vitest 73/73, PostgreSQL 75/75 across two runs · no commit.
- [ ] T2 · S2 · implemented; build and SQL/HTTP checks passed; H1–H3 block close · no commit.
- [ ] T3 · S3 · runtime RLS and rollback checked; H2 and H4 remain open · no commit.
- [ ] T4 · S4 · asset, projection and frontend checks passed; medium cache caveat recorded · no commit.
- [ ] T5 · S5 · search, cursor, count and isolation checked; browser end-to-end not executed · no commit.
- [ ] T6 · S6 · blocked on authorized correction round · H1–H3 confirmed by both judges · no commit.

## Log

### L1 — Original request (verbatim)

# Nexo Comercial — Fase 01: Implementación del núcleo SaaS multi-tenant

## 1. Rol

Actúa como arquitecto de software senior y desarrollador especializado en PostgreSQL, Prisma, TypeScript, seguridad multi-tenant, sistemas SaaS, React y refactorización de aplicaciones existentes.

Trabaja directamente sobre el repositorio de Nexo Comercial.

## 2. Contexto

La Fase 00 ha sido completada y se encuentra aprobada como base de trabajo para implementar la Fase 01 bajo las condiciones establecidas en este documento.

Resultados reportados:

- Rama auditada: work.
- Commit auditado: 147edec.
- 32 documentos técnicos generados.
- 60 migraciones SQL activas.
- 58 modelos Prisma.
- 58 tablas de aplicación.
- 207 pruebas de backend superadas en 18 suites.
- 73 pruebas de frontend superadas en 6 suites.
- prisma validate superado.
- Pruebas de integración con PostgreSQL real pendientes.

Clasificación de tablas:

- GLOBAL: 3.
- IDENTITY: 4.
- TENANT: 33.
- TENANT_USER: 6.
- SYSTEM: 12.
- LEGACY: 0 activas.

Estos resultados deben verificarse contra el estado actual del repositorio cuando corresponda.

## 3. Fuentes de verdad

Leer AGENTS.md y las instrucciones particulares del repositorio.

Consultar los documentos generados dentro de docs/multi-tenant-refactor/.

Priorizar:

- README.md
- AUDIT_REPORT.md
- 00-architecture/ARCHITECTURE_DECISIONS.md
- 00-architecture/TARGET_ARCHITECTURE.md
- 01-database/TABLE_CLASSIFICATION.md
- 01-database/TARGET_DATABASE_SCHEMA.md
- 01-database/MIGRATION_STRATEGY.md
- 02-core/TENANT_CORE_DESIGN.md
- 02-core/IDENTITY_AND_RBAC.md
- 02-core/PLANS_AND_MODULES.md
- 03-branding/TENANT_BRANDING_DESIGN.md
- 04-whatsapp/PRESERVATION_MATRIX.md
- 04-whatsapp/CONCURRENCY_ANALYSIS.md
- 05-security/CROSS_TENANT_RISKS.md
- 05-security/RLS_POLICIES.md
- 06-testing/REGRESSION_BASELINE.md
- 07-implementation/PHASE_01_PLAN.md
- 07-implementation/PENDING_DECISIONS.md

Resolver los nombres y rutas reales si existen diferencias.

No repetir la auditoría completa de la Fase 00.

Identificar discrepancias entre la documentación, el esquema efectivo y el código.

## 4. Objetivo

Implementar el núcleo funcional multi-tenant de Nexo Comercial.

La Fase 01 debe entregar:

- Identidad global.
- Empresas independientes.
- Membresías empresariales.
- Autorización por tenant.
- Roles y permisos.
- Planes y módulos.
- Suscripciones.
- Branding empresarial.
- Aislamiento PostgreSQL.
- Selección de empresa en frontend.
- Un primer flujo vertical de contactos y etiquetas aislado.
- Pruebas de integración con PostgreSQL real.

No habilitar todavía WhatsApp multi-tenant en producción.

## 5. Decisiones arquitectónicas

Mantener las siguientes decisiones:

- Nueva base de datos sin necesidad de conservar registros históricos.
- PostgreSQL y Prisma.
- Base de datos y esquema compartidos.
- Monolito modular.
- Usuarios globales con múltiples membresías.
- Roles asignados a membresías empresariales.
- Aislamiento mediante tenant_id y claves compuestas.
- PostgreSQL RLS transaccional.
- Branding configurable por tenant.
- Módulos habilitados según plan.
- Múltiples líneas WhatsApp por tenant.
- Conversaciones aisladas por empresa y línea.
- Preservación de campañas WhatsApp.
- Retirada exclusivamente de funcionalidades electorales obsoletas.
- Sucursales y dominios personalizados en fases posteriores.

## 6. Resolución de decisiones pendientes

### D01 — Selección de empresa

Implementar autenticación global y contexto empresarial explícito por solicitud.

Utilizar X-Tenant-Id para seleccionar el tenant activo, salvo incompatibilidad técnica demostrable con la arquitectura actual.

El backend debe:

- Verificar la identidad autenticada.
- Validar el formato del identificador.
- Comprobar la existencia y estado del tenant.
- Verificar la membresía activa.
- Resolver roles y permisos efectivos.
- Establecer TenantContext.
- Validar la disponibilidad del módulo.

No confiar en la cabecera como mecanismo de autorización.

Permitir cambiar de empresa sin iniciar sesión nuevamente.

Evitar almacenar un tenant activo global en la sesión del servidor si ello provoca interferencias entre pestañas o solicitudes concurrentes.

Las rutas globales de autenticación no deberán exigir tenant.

### D02 — Planes y módulos

Implementar un catálogo configurable e idempotente.

Crear inicialmente los planes:

- starter
- business
- pro

Utilizar valores iniciales de desarrollo, no precios comerciales definitivos.

Starter:

- CRM.
- Branding básico.
- Ventas cuando estén disponibles.
- WhatsApp cuando esté habilitado de forma segura.
- Tickets.
- Una línea WhatsApp.
- Tres usuarios.
- Mil contactos.

Business:

- Funcionalidades de Starter.
- Campañas WhatsApp.
- Branding avanzado.
- Cinco líneas.
- Quince usuarios.
- Diez mil contactos.

Pro:

- Funcionalidades de Business.
- Agentes IA.
- Ocultamiento de marca Nexo.
- Veinte líneas.
- Cincuenta usuarios.
- Cincuenta mil contactos.
- Diez agentes IA.

Separar el derecho contractual a utilizar un módulo de su disponibilidad técnica.

Un módulo no debe habilitarse si su implementación multi-tenant todavía no ha sido validada.

No implementar todavía facturación ni pasarelas de pago.

### D03 — Privilegios PostgreSQL

Diseñar roles diferenciados equivalentes a:

- nexo_migrator
- nexo_runtime
- nexo_worker
- nexo_platform

Adaptar la nomenclatura si existe una convención equivalente.

El rol runtime:

- No debe ser superusuario.
- No debe ser propietario de las tablas protegidas.
- No debe tener BYPASSRLS.
- No debe poder deshabilitar políticas RLS.
- No debe obtener privilegios administrativos innecesarios.

Aplicar el principio de menor privilegio a workers y administración.

Diseñar mecanismos explícitos y limitados para resolver membresías, integraciones y recursos previos al establecimiento de TenantContext.

No resolver accesos administrativos mediante privilegios globales indiscriminados.

### D04 — Compatibilidad Citizen → Contact

Conservar inicialmente el modelo Citizen y la tabla citizens cuando ello reduzca el impacto sobre las funcionalidades existentes.

Incorporar el aislamiento empresarial necesario.

Permitir que los nuevos contratos y servicios comerciales utilicen nomenclatura Contact.

No realizar un renombrado masivo durante esta fase.

Documentar el plan definitivo de transformación hacia Contact.

Preservar todas las dependencias reutilizables de conversaciones, tickets, campañas, archivos y agentes IA.

## 7. Etapa 1.1 — Preparación y línea base

Revisar:

- Estado de Git.
- Cambios locales.
- Rama actual.
- Commit actual.
- Documentación generada.
- Dependencias instaladas.
- Configuración de pruebas.
- Migraciones activas.

No sobrescribir modificaciones del usuario.

Utilizar una rama de trabajo independiente si es necesario y puede hacerse sin perder cambios existentes.

Crear un entorno PostgreSQL 16 o una versión compatible con la configuración real del proyecto, completamente aislado y desechable.

Antes de ejecutar cualquier comando de migración:

- Verificar la identidad del servidor.
- Verificar el nombre de la base de datos.
- Verificar que no corresponde a producción.
- Evitar cargar credenciales productivas.
- Documentar cómo reproducir el entorno.

Ejecutar la línea base existente y comprobar:

- Aplicación correcta de las 60 migraciones.
- Correspondencia con Prisma.
- Objetos SQL especiales.
- Triggers.
- Índices parciales.
- Funciones.
- Restricciones.
- Pruebas de integración existentes.

No modificar el historial ni iniciar cambios estructurales hasta comprender la línea base efectiva.

Si alguna validación falla, registrar el fallo y determinar si es preexistente.

## 8. Etapa 1.2 — Núcleo SaaS

Implementar las entidades aprobadas en la documentación, adaptando nombres y relaciones a las convenciones reales.

### Identidad

- users
- refresh_sessions
- password_resets
- platform_admins o mecanismo equivalente

### Tenancy

- tenants
- tenant_settings
- tenant_memberships
- tenant_invitations
- tenant_branding

### RBAC

- roles
- permissions
- role_permissions
- tenant_member_roles

### Comercialización

- modules
- plans
- plan_modules
- plan_limits
- subscriptions

### Auditoría

Implementar la separación necesaria entre operaciones de plataforma y operaciones empresariales.

Para cada modelo incorporar:

- Tipos de datos coherentes con el proyecto.
- UUID cuando corresponda.
- Timestamps.
- Índices.
- Claves primarias.
- Restricciones únicas.
- Claves foráneas compuestas.
- Estados explícitos.
- Políticas de eliminación justificadas.

Conservar la funcionalidad reutilizable de autenticación.

Evitar eliminar campos o relaciones únicamente para conseguir que Prisma compile.

Implementar:

- Aprovisionamiento transaccional de empresas.
- Creación de configuración predeterminada.
- Membresía del propietario.
- Roles predeterminados.
- Asignación de suscripción.
- Branding predeterminado.
- Registro de auditoría.
- Protección del último propietario activo.

La protección del último propietario debe resistir operaciones concurrentes.

Separar los permisos administrativos de plataforma de los permisos de empresas.

## 9. Etapa 1.3 — Seguridad y aislamiento

Implementar TenantContext siguiendo la arquitectura documentada.

Contemplar:

- userId
- tenantId
- membershipId
- requestId
- Autorización efectiva.

Establecer el contexto de PostgreSQL utilizando set_config con alcance transaccional.

Asegurar que todas las consultas protegidas utilizan el cliente de transacción correspondiente.

No utilizar configuración persistente de sesión para identificar el tenant en conexiones reutilizadas.

Implementar políticas RLS con:

- USING.
- WITH CHECK.
- ENABLE ROW LEVEL SECURITY.
- FORCE ROW LEVEL SECURITY cuando corresponda.

El comportamiento sin contexto debe ser restrictivo por defecto.

Implementar pruebas que detecten:

- Lectura cruzada.
- Inserción cruzada.
- Actualización cruzada.
- Eliminación cruzada.
- Relaciones cruzadas.
- Consultas sin contexto.
- Reutilización de conexiones.
- Solicitudes concurrentes.
- Escalada de privilegios.
- Revocación de membresías.
- Tenant suspendido.
- Módulo no contratado.
- Módulo contratado pero técnicamente no disponible.

No utilizar solamente mocks para demostrar RLS.

Ejecutar las pruebas con PostgreSQL real y credenciales equivalentes al rol runtime.

## 10. Etapa 1.4 — Branding empresarial

Implementar tenant_branding conforme al diseño aprobado.

Contemplar:

- Nombre de aplicación.
- Nombre abreviado.
- Logotipos.
- Favicon.
- Colores corporativos.
- Tipografía autorizada.
- Tema predeterminado.
- Fondo de autenticación.
- Información de soporte.
- Ocultamiento de marca según plan.
- Versionado.
- Valores predeterminados.

Implementar TenantBrandingProvider o equivalente.

Reutilizar la arquitectura visual existente.

Aplicar los tokens de diseño mediante variables CSS o el mecanismo de temas existente.

Garantizar:

- Actualización al cambiar de empresa.
- Caché separada.
- Validación de colores.
- Contraste accesible.
- Validación de archivos.
- Prevención de inyección CSS y JavaScript.
- Almacenamiento por tenant.
- Autorización de cambios.
- Auditoría.
- Fallback a la identidad de Nexo Comercial.

La ruta pública de branding por slug solamente debe exponer campos públicos expresamente autorizados.

No exponer información privada, configuración interna, credenciales o miembros de la empresa.

No implementar dominios personalizados.

## 11. Etapa 1.5 — Primer flujo vertical

Implementar un primer flujo completo y verificable de contactos y etiquetas.

Aislar las entidades correspondientes por tenant.

Evaluar y ajustar:

- Citizen.
- Tag.
- CitizenTag.
- Repositorios.
- Servicios.
- Controladores.
- Permisos.
- Consultas.
- Componentes frontend.
- Caché.
- Exportaciones relacionadas, si forman parte del flujo.

Permitir que el mismo teléfono exista en diferentes tenants sin que sus registros se mezclen.

Conservar el comportamiento de normalización y unicidad dentro de cada empresa según las reglas existentes.

Implementar claves compuestas entre contactos, etiquetas y asignaciones.

Incorporar selección de empresa en el frontend.

Garantizar que el cambio de tenant:

- Actualiza TenantContext.
- Cancela o invalida consultas anteriores.
- Separa caché.
- Limpia información empresarial anterior.
- Actualiza branding.
- Valida módulos.
- Actualiza navegación autorizada.

Evitar que respuestas tardías de solicitudes del tenant anterior sobrescriban el estado del tenant actual.

Este flujo será la primera demostración funcional de la arquitectura multi-tenant.

## 12. Preservación y bloqueo preventivo de WhatsApp

WhatsApp todavía no se considera multi-tenant seguro.

Hallazgos confirmados durante la Fase 00:

- El orquestador separa turnos por línea.
- BatchWindow utiliza el teléfono como alcance compartido.
- BatchWindowClaim comparte el teléfono y la generación.
- Algunos reintentos comparten el alcance telefónico.
- Los recibos de chat pierden el identificador de línea durante el parseo.
- Algunas emisiones WebSocket tienen alcance administrativo demasiado amplio.

Durante esta fase:

- No reescribir WhatsApp.
- No eliminar campañas.
- No eliminar ConversationMeta.
- No modificar arbitrariamente la canonicalización.
- No eliminar triggers.
- No alterar FSM, leases, locks o versionado sin necesidad demostrada.
- No introducir cambios innecesarios en handoff.
- No modificar arbitrariamente el comportamiento de tickets.
- No enviar mensajes reales.
- No ejecutar campañas reales.

Implementar un mecanismo de disponibilidad técnica que impida a tenants nuevos acceder a módulos de comunicación que todavía no cuentan con aislamiento validado.

Este bloqueo debe aplicarse en backend y no solamente ocultando elementos del frontend.

Considerar también webhooks, workers, eventos de tiempo real y operaciones asíncronas.

Mantener un entorno o flujo de regresión aislado donde pueda verificarse el comportamiento original de WhatsApp mediante mocks y pruebas existentes.

Documentar cualquier modificación de compatibilidad imprescindible para que los módulos existentes sigan compilando.

No declarar completada la migración de WhatsApp.

## 13. Migraciones

Utilizar la estrategia de nueva línea base aprobada en la documentación.

Conservar las 60 migraciones actuales recuperables mediante Git.

Si se genera una nueva línea base:

- Preservar extensiones.
- Preservar funciones necesarias.
- Preservar triggers vigentes.
- Preservar índices parciales.
- Preservar restricciones no representadas por Prisma.
- Comparar el esquema efectivo.
- Documentar diferencias intencionales.
- Verificar que una base vacía puede aprovisionarse correctamente.

Agrupar los cambios por dependencias y dominios.

No eliminar migraciones para resolver errores sin analizar previamente sus responsabilidades.

No aplicar la nueva línea base sobre bases de datos existentes.

No utilizar migrate reset o db push contra entornos compartidos o productivos.

## 14. Seeders

Implementar seeders idempotentes para:

- Catálogo de módulos.
- Catálogo de permisos.
- Planes.
- Límites.
- Roles de plataforma cuando corresponda.

Implementar datos de desarrollo para:

- Tenant A.
- Tenant B.
- Usuario propietario de A.
- Usuario propietario de B.
- Usuario con membresías en A y B.
- Usuario restringido.
- Contactos con el mismo teléfono en A y B.
- Etiquetas equivalentes en ambas empresas.
- Branding diferente para cada empresa.

No incluir credenciales reales.

No activar integraciones reales de WhatsApp mediante los seeders.

## 15. Convenciones técnicas

Respetar las convenciones de arquitectura, tipos y nomenclatura existentes.

Para código JavaScript y TypeScript:

- Utilizar undefined para valores no definidos.
- No introducir null para inicializar, retornar o validar valores no definidos.
- Adaptar explícitamente la representación nullable de PostgreSQL y Prisma en las fronteras de persistencia.
- Evitar any injustificado.
- Mantener tipado estricto.
- Evitar duplicar servicios.
- Validar entradas.
- No registrar secretos.

No modificar dependencias sin necesidad técnica justificada.

## 16. Estrategia de validación

Ejecutar, según la configuración real del proyecto:

- prisma validate.
- Generación del cliente Prisma.
- Validación TypeScript.
- Linter.
- Compilación de backend.
- Compilación de frontend.
- Pruebas unitarias.
- Pruebas de integración.
- Pruebas de regresión de WhatsApp.
- Pruebas de aislamiento PostgreSQL.
- Pruebas de RLS.
- Pruebas de concurrencia.
- Pruebas del primer flujo vertical.

Comparar resultados con la línea base de 207 pruebas backend y 73 frontend.

No modificar pruebas para ocultar regresiones.

Documentar cambios legítimos de contratos y actualizar pruebas cuando corresponda.

Si una prueba no puede ejecutarse, registrar el bloqueo exacto.

## 17. Ejecución incremental

Ejecutar las etapas en orden:

1.1 Preparación y línea base.

1.2 Núcleo SaaS.

1.3 Seguridad y aislamiento.

1.4 Branding.

1.5 Primer flujo vertical.

1.6 Validación final.

Al finalizar cada etapa:

- Ejecutar las validaciones correspondientes.
- Revisar el diff.
- Actualizar el registro de implementación.
- Documentar decisiones nuevas.
- Identificar riesgos pendientes.

Continuar automáticamente con la siguiente etapa si se cumplen los criterios de aceptación y no existen bloqueos críticos.

Detener únicamente la etapa afectada si existe:

- Riesgo de pérdida de datos.
- Incumplimiento del aislamiento.
- Regresión crítica.
- Contradicción arquitectónica.
- Necesidad de modificar WhatsApp fuera del alcance aprobado.
- Acceso obligatorio a sistemas productivos.
- Imposibilidad de validar un requisito crítico.

No resolver bloqueos críticos desactivando restricciones de seguridad.

## 18. Entregables

Crear dentro de docs/multi-tenant-refactor/08-phase-01/:

- IMPLEMENTATION_LOG.md
- DATABASE_CHANGES.md
- TENANT_CORE_IMPLEMENTATION.md
- RLS_IMPLEMENTATION.md
- POSTGRESQL_PRIVILEGES.md
- BRANDING_IMPLEMENTATION.md
- CONTACTS_VERTICAL_SLICE.md
- API_CONTRACTS.md
- WHATSAPP_COMPATIBILITY.md
- TEST_RESULTS.md
- SECURITY_VALIDATION.md
- MIGRATION_VALIDATION.md
- REMAINING_RISKS.md
- PHASE_01_REPORT.md

Evitar duplicar documentación previa.

Actualizar ROADMAP.md y PENDING_DECISIONS.md para reflejar los resultados efectivos.

Cada documento deberá incluir referencias a archivos y cambios verificables.

## 19. Criterios de aceptación

La Fase 01 solamente se considerará completada cuando:

- La nueva base pueda aprovisionarse reproduciblemente.
- Prisma valide correctamente.
- Dos empresas puedan operar de forma independiente.
- Un usuario pueda pertenecer a ambas.
- Los roles no puedan cruzar empresas.
- PostgreSQL rechace relaciones empresariales inválidas.
- RLS funcione con credenciales runtime.
- No exista contaminación del pool de conexiones.
- Cada empresa tenga branding independiente.
- Los contactos y etiquetas estén aislados.
- El mismo teléfono pueda existir en dos empresas.
- Los planes y módulos sean configurables.
- Los módulos todavía inseguros permanezcan bloqueados.
- Las regresiones existentes hayan sido evaluadas.
- Las pruebas críticas de aislamiento hayan sido ejecutadas.

No utilizar la ausencia de errores de compilación como evidencia suficiente de seguridad.

## 20. Restricciones finales

- No acceder a producción.
- No ejecutar migraciones sobre bases compartidas.
- No eliminar funcionalidades de WhatsApp.
- No eliminar campañas.
- No enviar mensajes reales.
- No ejecutar campañas reales.
- No exponer secretos.
- No implementar sucursales.
- No integrar pasarelas de pago.
- No implementar nuevos módulos de ventas.
- No iniciar la Fase 02.
- No realizar commits ni push sin autorización.

## 21. Instrucción de ejecución

La implementación de la Fase 01 queda autorizada dentro del alcance y las condiciones descritas.

No te limites a elaborar otro plan.

Implementa los cambios incrementalmente, realiza las validaciones necesarias y genera los entregables.

Al finalizar, presenta:

1. Resumen ejecutivo.
2. Estado inicial y final del repositorio.
3. Tablas creadas.
4. Tablas modificadas.
5. Migraciones creadas o reorganizadas.
6. Servicios implementados.
7. Endpoints implementados.
8. Componentes frontend modificados.
9. Resultado del aislamiento empresarial.
10. Resultado de RLS con PostgreSQL real.
11. Resultado de pruebas de concurrencia.
12. Resultado del branding.
13. Estado del flujo de contactos y etiquetas.
14. Compatibilidad de WhatsApp.
15. Comparación de pruebas antes y después.
16. Riesgos pendientes.
17. Bloqueos.
18. Documentos generados.
19. Recomendación para la siguiente fase.

Detener la ejecución al concluir la Fase 01.


### L2 — 2026-12-01

The source at `9ac8466` matches the audited tracked backend/frontend and lockfile at `147edec`. PostgreSQL 16.16 applied the 60 migrations, directly and through Prisma. Prisma 5.22 validated and generated the client. The database-to-datamodel diff showed only 48 known defaults (42 UUID and six timestamps); no suggested changes were applied. Existing selected regression suites: backend 207/207 and frontend 73/73. PostgreSQL: 74 passed across 12 suites; one emulator-only case has a separate isolated run in progress. No source, migration, or user edits were changed. The read-only mapping trigger fired for the security-critical SaaS stage; the runtime rejected the required explorer model before launch.

### L3 — 2026-12-01

The realtime case omitted by the general PostgreSQL run passed against the local Pub/Sub emulator in a separate run. The emulator data directory must exist, and this case needs migrations applied to its starting database. Both checks were met without changing application code, tests, or database history. T1 closed. See `docs/multi-tenant-refactor/08-phase-01/` for the validation and the exact T2 blocker.

### L4 — 2026-12-01 · Continuation authorization (verbatim)

# Autorización de continuidad — Fase 01 de Nexo Comercial

## 1. Aprobación de la Etapa 1.1

Se aprueba la Etapa 1.1 con base en los resultados reportados:

- PostgreSQL 16.16 validado.
- 60 migraciones aplicadas correctamente.
- 58 tablas verificadas.
- Prisma validate superado.
- Cliente Prisma generado.
- 207 pruebas de backend superadas.
- 73 pruebas de frontend superadas.
- 75 casos de PostgreSQL superados.
- Caso Pub/Sub validado mediante emulador local.
- Cambios locales preservados.
- Sin acceso a producción.

La línea base de regresión queda establecida.

## 2. Autorización de sustitución del modelo

Se autoriza explícitamente utilizar gpt-6.1-sol en sustitución de gpt-6.1-luna para el agente explorador de solo lectura.

Mantener las restricciones de acceso y responsabilidad del explorador.

Utilizar razonamiento High si está disponible.

Esta autorización no modifica las decisiones arquitectónicas ni amplía los permisos del subagente.

Si el modelo alternativo tampoco está disponible, utilizar el agente principal para realizar el relevamiento, sin bloquear innecesariamente la implementación por la ausencia de un modelo específico.

Registrar la sustitución en IMPLEMENTATION_LOG.md.

## 3. Continuidad de la implementación

Continuar desde la Etapa 1.2 del plan aprobado.

No repetir la auditoría ni las validaciones de la Etapa 1.1, excepto cuando sean necesarias para comprobar los cambios nuevos.

Mantener como fuente de verdad:

- Los 32 documentos de la Fase 00.
- El plan aprobado de la Fase 01.
- IMPLEMENTATION_LOG.md.
- El esquema Prisma efectivo.
- Las migraciones SQL.
- El código existente.
- Las pruebas de regresión.

## 4. Etapa 1.2 — Núcleo SaaS

Implementar incrementalmente:

- Tenants.
- Configuración empresarial.
- Membresías.
- Identidades globales.
- Roles por tenant.
- Permisos.
- Asignaciones de roles a membresías.
- Invitaciones empresariales.
- Branding.
- Catálogo de módulos.
- Planes.
- Límites.
- Suscripciones.
- Auditoría.
- Aprovisionamiento transaccional de empresas.

Preservar las funcionalidades existentes y evitar cambios innecesarios en módulos fuera del alcance.

## 5. Estrategia de Git

El repositorio se encuentra actualmente en main, commit 9ac8466.

Antes de modificar código:

- Revisar el estado actual de Git.
- Preservar todos los cambios locales del usuario.
- Crear una rama feature/multi-tenant-saas si puede hacerse sin perder modificaciones.
- Mantener el historial anterior recuperable.
- No realizar commits ni push sin autorización.
- No utilizar git reset, git clean ni operaciones destructivas.

Si la rama propuesta ya existe, inspeccionarla antes de utilizarla.

## 6. Diferencias de defaults SQL

Las 48 diferencias identificadas entre Prisma y PostgreSQL deberán mantenerse documentadas.

No aplicar automáticamente modificaciones para eliminar estas diferencias.

Evaluar cada diferencia cuando afecte directamente a los modelos modificados y preservar los defaults SQL existentes que sean intencionales.

Evitar introducir cambios ajenos al propósito de esta fase.

## 7. Seguridad obligatoria

La implementación deberá incorporar:

- Claves foráneas compuestas.
- Restricciones de unicidad por tenant.
- Roles y permisos empresariales.
- RLS transaccional.
- Credenciales diferenciadas.
- Protección del último propietario.
- Aislamiento del pool de conexiones.
- Comportamiento restrictivo sin contexto tenant.

No considerar suficiente la ejecución de las pruebas históricas para demostrar aislamiento multi-tenant.

Crear y ejecutar nuevas pruebas con PostgreSQL real.

## 8. Preservación de WhatsApp

WhatsApp continúa siendo un módulo crítico.

Conservar:

- Líneas de comunicación.
- Conversaciones canónicas.
- Historial por línea.
- Mensajes.
- Tickets.
- ConversationMeta.
- FSM.
- Locks y leases.
- Handoff.
- Control del bot.
- Campañas.
- Plantillas.
- Idempotencia.
- Reintentos.
- Workers.

No habilitar WhatsApp para múltiples empresas hasta resolver y validar los riesgos documentados de batching, recibos, WebSocket y contexto empresarial.

Mantener bloqueados los puntos de entrada inseguros, incluyendo API, workers, webhooks y eventos en tiempo real.

No introducir cambios funcionales innecesarios para conseguir que el esquema compile.

## 9. Continuidad de las etapas

Continuar en orden:

- 1.2 — Núcleo SaaS.
- 1.3 — Seguridad y aislamiento.
- 1.4 — Branding empresarial.
- 1.5 — Contactos y etiquetas.
- 1.6 — Validación final.

Al finalizar cada etapa:

1. Revisar los cambios realizados.
2. Ejecutar las pruebas correspondientes.
3. Actualizar IMPLEMENTATION_LOG.md.
4. Registrar decisiones y riesgos.
5. Comprobar los criterios de aceptación.
6. Continuar automáticamente si no existen bloqueos críticos.

No solicitar nuevas autorizaciones por sustituciones de modelos exploradores, decisiones operativas menores o ajustes de implementación que no modifiquen la arquitectura aprobada.

Solicitar aprobación únicamente cuando exista una decisión arquitectónica nueva, un riesgo crítico, una regresión grave o una ampliación del alcance.

## 10. Instrucción final

Queda autorizada la continuación de la Fase 01 desde la Etapa 1.2.

Implementar, validar y documentar.

No generar otra auditoría general ni detenerse después de presentar un nuevo plan.

Mantener todas las restricciones de seguridad, preservación funcional y alcance del prompt original.

Detenerse al concluir la Fase 01 o al identificar un bloqueo crítico que no pueda resolverse dentro de las decisiones aprobadas.

### L5 — 2026-12-01 · Finalization authorization (verbatim)

# Nexo Comercial — Finalización y auditoría de seguridad de la Fase 01

## 1. Contexto

El núcleo SaaS multi-tenant se encuentra implementado en la rama feature/multi-tenant-saas.

Resultados reportados:

- Cuatro migraciones nuevas aplicadas correctamente desde cero.
- Siete pruebas HTTP con PostgreSQL real superadas.
- Aislamiento de contactos y etiquetas entre empresas verificado.
- Protección del último propietario ante revocaciones simultáneas verificada.
- Selector de empresa implementado.
- Branding empresarial implementado.
- Flujo de contactos implementado.
- Tres nuevas pruebas frontend superadas.
- Tipado y lint de frontend superados.
- Un error de tipado pendiente en backend.
- Un error de lint pendiente en backend.
- Builds, regresiones y revisión de seguridad pendientes.
- WhatsApp permanece fuera del perfil SaaS.
- No se han realizado commits ni push.

Continuar desde el estado actual. No repetir la implementación del núcleo ni iniciar una nueva auditoría general.

## 2. Objetivo

Completar, verificar y endurecer la Fase 01 hasta obtener una versión técnicamente estable, reproducible y segura que permita comenzar posteriormente la migración de WhatsApp.

No implementar todavía la Fase 02.

## 3. Corrección de errores pendientes

Identificar y corregir:

- El error de tipado del backend.
- El error de lint del backend.
- Cualquier error adicional detectado durante la validación.

Las correcciones deben abordar la causa raíz.

No utilizar:

- any injustificado.
- @ts-ignore.
- @ts-nocheck.
- Desactivación arbitraria de reglas ESLint.
- Conversión insegura de tipos.
- Eliminación de pruebas para conseguir resultados satisfactorios.
- Supresión de errores mediante configuraciones permisivas.

Mantener las convenciones existentes y utilizar undefined para representar valores no definidos en JavaScript y TypeScript.

## 4. Revisión de las migraciones

Inspeccionar las cuatro migraciones nuevas y sus efectos sobre las 60 migraciones anteriores.

Verificar:

- Aplicación desde una base completamente vacía.
- Correspondencia entre Prisma y PostgreSQL.
- Integridad de claves foráneas.
- Restricciones compuestas.
- Índices.
- Restricciones únicas por tenant.
- Políticas RLS.
- Funciones PostgreSQL.
- Triggers existentes.
- Índices parciales.
- Defaults SQL.
- Privilegios.
- Orden de dependencias.
- Reproducibilidad.

No corregir automáticamente las 48 diferencias históricas de defaults SQL si no afectan al alcance de esta fase.

Generar un inventario final de tablas creadas, modificadas y eliminadas.

Confirmar que las funcionalidades y estructuras reutilizables de WhatsApp permanecen presentes.

## 5. Auditoría de seguridad multi-tenant

Realizar una revisión adversarial de la implementación.

Asumir que un usuario autenticado puede manipular identificadores, parámetros HTTP, payloads, cabeceras y solicitudes concurrentes.

### 5.1. Autenticación y contexto empresarial

Verificar:

- Autenticación global.
- Validación de X-Tenant-Id o mecanismo equivalente.
- Rechazo de identificadores inválidos.
- Ausencia de confianza directa en el frontend.
- Membresías activas.
- Usuarios desactivados.
- Tenants suspendidos.
- Revocación de membresías.
- Cambio concurrente de empresa.
- Usuarios pertenecientes a varias empresas.
- Separación entre administración global y empresarial.

Comprobar que los permisos se resuelven para la membresía correcta.

### 5.2. PostgreSQL RLS

Verificar utilizando PostgreSQL real:

- ENABLE ROW LEVEL SECURITY.
- FORCE ROW LEVEL SECURITY donde corresponda.
- Políticas USING.
- Políticas WITH CHECK.
- Ausencia de contexto tenant.
- Contexto vacío o inválido.
- Lectura cruzada.
- Inserción cruzada.
- Actualización cruzada.
- Eliminación cruzada.
- Relaciones cruzadas.
- Operaciones SQL directas.
- Consultas Prisma.
- Reutilización de conexiones.
- Rollback de transacciones.
- Excepciones durante operaciones.
- Solicitudes concurrentes.

Las pruebas deberán utilizar las credenciales reales o equivalentes del rol runtime.

Verificar que el runtime:

- No es superusuario.
- No tiene BYPASSRLS.
- No es propietario de las tablas protegidas.
- No puede desactivar las políticas.
- No puede asumir roles privilegiados.
- No posee privilegios innecesarios.

Revisar especialmente cualquier función SECURITY DEFINER, incluyendo sus permisos EXECUTE y search_path.

No considerar RLS como sustituto de la autenticación y autorización de aplicación.

### 5.3. Escalada de privilegios

Comprobar que un miembro no puede:

- Asignarse un rol superior sin autorización.
- Modificar sus propios permisos indebidamente.
- Asignar roles de otra empresa.
- Administrar miembros de otra empresa.
- Aprovisionar tenants sin autorización.
- Modificar suscripciones sin autorización.
- Habilitar módulos no contratados.
- Obtener permisos administrativos globales.
- Revocar al último propietario activo.

Revisar las condiciones de concurrencia en operaciones críticas.

### 5.4. Invitaciones empresariales

Verificar, cuando estén implementadas:

- Expiración.
- Revocación.
- Reutilización del token.
- Consumo concurrente del token.
- Correspondencia del correo electrónico.
- Almacenamiento seguro del hash.
- Pertenencia del rol al tenant.
- Prevención de creación de membresías duplicadas.

## 6. Auditoría de contactos y etiquetas

Verificar el flujo completo mediante API, servicios, repositorios y frontend.

Casos obligatorios:

- Dos empresas con el mismo número telefónico.
- Dos empresas con etiquetas del mismo nombre.
- Consulta de un contacto de otro tenant mediante su ID.
- Modificación de un contacto ajeno.
- Eliminación de un contacto ajeno.
- Asignación de una etiqueta de otro tenant.
- Búsquedas y filtros.
- Paginación.
- Conteos.
- Operaciones masivas, si están habilitadas.
- Importaciones y exportaciones, si están habilitadas.

Comprobar que no existan filtraciones indirectas mediante conteos, mensajes de error, metadatos o resultados de búsqueda.

## 7. Auditoría de branding empresarial

Verificar:

- Lectura y modificación autorizada.
- Separación del branding por tenant.
- Restricciones según plan.
- Valores predeterminados.
- Validación de colores.
- Validación de tipografías.
- Prevención de inyección CSS y JavaScript.
- Validación de archivos.
- Aislamiento de almacenamiento.
- Autorización de recursos privados.
- Invalidación de caché.
- Actualización de favicon y título.
- Actualización del tema.
- Cambio concurrente de empresa.
- Respuestas HTTP tardías.
- Acceso público mediante slug, si está implementado.

Comprobar que el endpoint público de branding solamente devuelve campos expresamente autorizados.

Si algún recurso de branding no está implementado, documentarlo como pendiente en lugar de declararlo completado.

## 8. Planes y disponibilidad de módulos

Verificar que exista una separación efectiva entre:

- Funcionalidad contratada.
- Permisos de usuario.
- Disponibilidad técnica del módulo.
- Límites del plan.

Un módulo contratado pero todavía no migrado debe permanecer inaccesible desde el perfil SaaS.

Comprobar que la protección se aplica en backend y no solamente en la navegación del frontend.

Para los límites implementados, revisar posibles condiciones de carrera que permitan excederlos mediante solicitudes simultáneas.

## 9. Preservación y bloqueo de WhatsApp

WhatsApp debe permanecer fuera del perfil SaaS durante esta fase.

Inspeccionar todos los puntos de entrada relevantes:

- Rutas HTTP.
- Webhooks.
- Workers.
- Inbox.
- Outbox.
- Batching.
- Claims.
- Reintentos.
- WebSocket.
- Campañas.
- Plantillas.
- Agentes IA.
- Archivos multimedia.
- Tickets.
- Operaciones masivas.

Verificar que no existan rutas alternativas capaces de acceder a recursos de WhatsApp desde tenants SaaS no habilitados.

Preservar los mecanismos actuales:

- Aislamiento de conversaciones por línea.
- Canonicalización.
- ConversationMeta.
- Triggers.
- Tickets activos.
- FSM.
- Versionado.
- Locks y leases.
- Handoff.
- Control del bot.
- Idempotencia.
- Reintentos.
- Campañas.

No solucionar regresiones reescribiendo WhatsApp ni eliminando funcionalidades.

Si una corrección requiere modificar sustancialmente la arquitectura de comunicación, documentar el bloqueo y trasladarlo a la fase correspondiente.

No enviar mensajes reales ni ejecutar campañas reales.

## 10. Validación completa

Ejecutar los comandos reales definidos por el repositorio para:

- prisma validate.
- Generación del cliente Prisma.
- Tipado backend.
- Tipado frontend.
- Lint backend.
- Lint frontend.
- Build backend.
- Build frontend.
- Pruebas unitarias backend.
- Pruebas frontend.
- Pruebas de integración PostgreSQL.
- Pruebas HTTP multi-tenant.
- Pruebas de seguridad.
- Pruebas de concurrencia.
- Pruebas de regresión WhatsApp.
- Pruebas Pub/Sub mediante emulador local.

Comparar los resultados con la línea base:

- 207 pruebas backend.
- 73 pruebas frontend.
- 75 casos PostgreSQL.

Distinguir entre:

- Pruebas anteriores conservadas.
- Pruebas anteriores modificadas.
- Pruebas nuevas.
- Pruebas eliminadas, si existen, con justificación.
- Pruebas fallidas.
- Pruebas no ejecutadas.
- Pruebas omitidas.

No declarar una prueba superada si no existe evidencia de ejecución.

Si se detecta una vulnerabilidad o regresión dentro del alcance aprobado, corregirla y volver a ejecutar las pruebas correspondientes.

## 11. Revisión del código

Revisar el diff completo de feature/multi-tenant-saas respecto a su base.

Identificar:

- Cambios ajenos al alcance.
- Código duplicado.
- Consultas sin contexto tenant.
- Uso incorrecto del cliente Prisma global.
- Errores en transacciones.
- Configuración insegura.
- Secretos expuestos.
- Logs con datos sensibles.
- Endpoints sin autorización.
- Relaciones incompletas.
- Índices ausentes.
- Código muerto.
- Regresiones potenciales.

Clasificar los hallazgos como CRITICAL, HIGH, MEDIUM o LOW.

Resolver los hallazgos críticos y altos que pertenezcan al alcance de la Fase 01.

## 12. Entregables

Actualizar los documentos existentes de:

docs/multi-tenant-refactor/08-phase-01/

Generar o completar:

- IMPLEMENTATION_LOG.md
- DATABASE_CHANGES.md
- TENANT_CORE_IMPLEMENTATION.md
- RLS_IMPLEMENTATION.md
- POSTGRESQL_PRIVILEGES.md
- BRANDING_IMPLEMENTATION.md
- CONTACTS_VERTICAL_SLICE.md
- API_CONTRACTS.md
- WHATSAPP_COMPATIBILITY.md
- TEST_RESULTS.md
- SECURITY_VALIDATION.md
- MIGRATION_VALIDATION.md
- REMAINING_RISKS.md
- PHASE_01_REPORT.md

Actualizar ROADMAP.md y PENDING_DECISIONS.md.

Incluir referencias verificables a archivos, migraciones, funciones, pruebas y resultados.

## 13. Criterios de cierre

La Fase 01 solamente podrá declararse completada cuando:

- No existan errores de tipado.
- No existan errores de lint atribuibles a la fase.
- Ambos builds sean satisfactorios.
- Las migraciones sean reproducibles.
- Las regresiones críticas estén resueltas.
- Las pruebas reales de aislamiento sean satisfactorias.
- RLS se haya verificado utilizando el rol runtime.
- El aislamiento del pool se haya verificado.
- El branding empresarial funcione correctamente.
- Contactos y etiquetas estén aislados.
- WhatsApp permanezca bloqueado para el perfil SaaS.
- No existan vulnerabilidades críticas o altas sin resolver dentro del alcance implementado.
- Los riesgos pendientes estén documentados.

Si alguna condición no se cumple, reportar la fase como incompleta.

## 14. Restricciones

- No iniciar la Fase 02.
- No acceder a producción.
- No utilizar bases de datos compartidas.
- No realizar envíos reales de WhatsApp.
- No ejecutar campañas reales.
- No eliminar funcionalidades existentes.
- No modificar archivos ajenos al alcance sin justificación.
- No realizar commits.
- No realizar push.
- No sobrescribir cambios locales del usuario.

## 15. Informe final

Presentar:

1. Estado final de la Fase 01.
2. Errores corregidos.
3. Tablas y modelos creados.
4. Tablas y modelos modificados.
5. Migraciones finales.
6. Resultado de builds.
7. Comparación de pruebas antes y después.
8. Resultado de auditoría RLS.
9. Resultado de aislamiento del pool.
10. Resultado de pruebas de seguridad.
11. Hallazgos corregidos por severidad.
12. Hallazgos pendientes.
13. Estado del branding.
14. Estado del CRM inicial.
15. Estado de preservación de WhatsApp.
16. Documentación generada.
17. Estado de Git.
18. Recomendación técnica GO o NO-GO para iniciar la Fase 02.

Ejecutar las correcciones y validaciones. No limitarse a generar recomendaciones.

Detener la ejecución al concluir esta revisión, sin iniciar la migración de WhatsApp.


### L6 — 2026-12-01 · Final candidate and security gate

Resolved Express return-type TS2742 and require-await at the branding preflight. Observed search/count RED, then the isolated suite passed with 11 SaaS cases. Both builds, both typechecks, lint without errors, 1,711 backend unit tests (two skipped), 644 Vitest tests, and 75 legacy PostgreSQL tests including Pub/Sub passed. The first frontend build fixture had an out-of-root symlink; repeating the same build in the image’s actual workspace resolved it without code changes. Four SaaS migrations applied with no representable Prisma drift; legacy 60 unchanged. Two blind judges inspected manifest 72680c2200e7bb74fd9a13fad9528106046ecc61c06eefd675120b1e34620361 and agreed on H1–H3; H4 is single-judge. No corrective round consumed; security ledger and 14 deliverables in docs/multi-tenant-refactor/08-phase-01/. No commits or push. NO-GO pending scoped correction approval and re-judgment.

### L7 — 2026-12-01 · Authorized security remediation

The user authorized one bounded remediation round for H1–H3 and a proof-driven investigation and fix of H4 if reproducible. Exact request and work units: [Phase 01 security remediation](nexo-phase-01-security-remediation.md). Restored the frozen original source snapshot byte-for-byte from the existing working changes and the prior tracker version; verified the original manifest SHA-256.

### L8 — 2026-12-02 · Remediation round complete, NO-GO

The linked security remediation work unit contains the exact evidence. H1 contained, H2 and H4 corrected, server H3 corrected; client logout recovery after first failure remains pending. Full isolated regression passed. No Phase 02, commits or push.
