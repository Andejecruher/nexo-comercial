# Nexo Comercial — Phase 03: Conversation & Message Isolation

Base: `saas-phase-02-validated` (`edaf649d`); intended branch: `feature/whatsapp-conversation-isolation`.
Delivery: local patch only (no commits or publication); forecast >400 authored lines; PostgreSQL, Jest and Vitest.

## Specs

### S1

> 3. Preparación del repositorio
>
> Verificar:
>
> - Instrucciones AGENTS.md.
> - Rama actual.
> - Estado de Git.
> - Checkpoint saas-phase-02-validated.
> - Correspondencia del checkpoint con el código efectivo de Fase 02.
> - Existencia de la rama feature/whatsapp-conversation-isolation.
> - Diez cambios locales preexistentes que deben preservarse.
>
> No iniciar modificaciones si el checkpoint no contiene la implementación validada de Fase 02.
>
> No utilizar la etiqueta antigua saas-phase-01-validated.
>
> Utilizar el checkpoint de Fase 02 como referencia principal del diff.
>
> No realizar commits ni push sin autorización.

> 4. Documentación de referencia
>
> Consultar prioritariamente:
>
> docs/multi-tenant-refactor/
>
> - README.md
> - AUDIT_REPORT.md
> - 04-whatsapp/CURRENT_ARCHITECTURE.md
> - 04-whatsapp/PRESERVATION_MATRIX.md
> - 04-whatsapp/TENANT_ISOLATION_DESIGN.md
> - 04-whatsapp/DATABASE_DESIGN.md
> - 04-whatsapp/EVENT_PROCESSING.md
> - 04-whatsapp/CONCURRENCY_ANALYSIS.md
> - 06-testing/WHATSAPP_REGRESSION_TESTS.md
> - 08-phase-01/PHASE_01_REPORT.md
> - 08-phase-01/SECURITY_REMEDIATION_REPORT.md
> - 09-phase-02/PHASE_02_REPORT.md
> - 09-phase-02/DATABASE_CHANGES.md
> - 09-phase-02/API_CONTRACTS.md
> - 09-phase-02/COMMUNICATION_LINE_ISOLATION.md
> - 09-phase-02/LINE_AUTHORIZATION.md
> - 09-phase-02/WEBHOOK_CONTEXT_RESOLUTION.md
> - 09-phase-02/SECURITY_VALIDATION.md
> - 09-phase-02/LEGACY_COMPATIBILITY.md
> - 09-phase-02/REMAINING_RISKS.md
>
> Resolver los nombres reales de archivos cuando existan diferencias.
>
> No repetir la auditoría general de Fase 00.

> 6. Etapa 3.1 — Inspección focalizada
>
> Inspeccionar los modelos, migraciones, funciones SQL, triggers, índices parciales, servicios, repositorios, rutas, DTO, componentes frontend y pruebas correspondientes a:
>
> - Conversation.
> - ConversationMeta.
> - Message.
> - MessageStatus.
> - ConversationRead.
> - Ticket.
> - TicketMessage.
> - Assignment.
> - Attachment.
> - Department.
> - ConversationBulkJob.
> - ConversationBulkItem.
> - Contact o Citizen, según el esquema efectivo.
> - CommunicationLine.
> - Membresías empresariales.
>
> Identificar dependencias de:
>
> - Inbox.
> - Outbox.
> - Batching.
> - Claims.
> - WebSocket.
> - Campañas.
> - Agentes IA.
> - Almacenamiento multimedia.
>
> Determinar las garantías reales del aislamiento por línea existente.
>
> Documentar:
>
> - Identidad lógica de conversaciones.
> - Conversaciones canónicas.
> - Historial.
> - Tickets activos.
> - Sincronización de metadatos.
> - FSM.
> - Handoff.
> - Bot kill-switch.
> - Optimistic locking.
> - Realtime version.
> - Bloqueos.
> - Leases.
> - Identificadores externos.
>
> Determinar cómo convergerán los modelos legacy y SaaS.
>
> No crear un segundo sistema completo de conversaciones independiente sin una justificación arquitectónica verificable.
>
> Preferir reutilizar reglas de dominio, servicios, contratos y mecanismos existentes cuando sea seguro.


### S2

> 7. Etapa 3.2 — Modelo de persistencia
>
> Implementar o adaptar las entidades necesarias para el dominio SaaS de conversaciones.
>
> Garantizar que cada conversación tenga:
>
> - Identificador estable.
> - tenant_id obligatorio.
> - Identificador de línea.
> - Identificador de contacto.
> - Canal.
> - Estado.
> - Información de canonicalización.
> - Estado de atención.
> - Información de asignación.
> - Timestamps.
> - Versionado cuando corresponda.
>
> Los nombres y tipos concretos deben seguir las convenciones y modelos efectivos del proyecto.
>
> Implementar claves foráñas compuestas que impidan relaciones entre tenants.
>
> Evaluar restricciones adicionales por conversación y línea donde la pertenencia al mismo tenant no sea suficiente.
>
> Un mensaje no puede vincularse a un ticket de otra conversación, aunque ambos pertenezcan al mismo tenant.
>
> No utilizar solamente validaciones de aplicación cuando PostgreSQL pueda garantizar la integridad de manera apropiada.
>
> Implementar RLS transaccional y los índices necesarios.
>
> No modificar las migraciones previamente validadas.

> 8. Etapa 3.3 — Conversaciones canónicas y metadatos
>
> Preservar las reglas actuales de canonicalización.
>
> Inspeccionar communicationLineId en Conversation y ConversationMeta, sus triggers y mecanismos de sincronización.
>
> Determinar la fuente de verdad efectiva antes de modificar relaciones.
>
> Evaluar el alcance de canonicalización:
>
> tenant_id + communication_line_id + contact_id + channel.
>
> No imponer esta combinación sin comprobar las reglas existentes de historial y unicidad.
>
> Garantizar:
>
> - Un contacto puede conversar con múltiples líneas.
> - Las conversaciones de líneas diferentes son independientes.
> - El mismo teléfono puede existir en distintos tenants.
> - La creación concurrente no produce conversaciones canónicas duplicadas.
> - Las conversaciones históricas se conservan.
> - La línea de una conversación no puede modificarse arbitrariamente.
> - ConversationMeta conserva consistencia con su conversación.
> - Los estados y versiones no se mezclan.
>
> Preservar la FSM, locks, leases, handoff y control del bot.
>
> Las funcionalidades operativas que todavía dependan de infraestructura no migrada deberán permanecer bloqueadas para SaaS.
>
> No eliminar mecanismos existentes para simplificar el nuevo esquema.

> 15. Migraciones
>
> Crear únicamente migraciones SaaS nuevas necesarias para esta fase.
>
> No modificar:
>
> - Las 60 migraciones legacy.
> - Las cinco migraciones de Fase 01.
> - Las migraciones validadas de Fase 02.
>
> Preservar triggers, funciones SQL, índices parciales y restricciones existentes.
>
> Documentar cualquier adaptación.
>
> Verificar las migraciones desde una base vacía.
>
> Comprobar el esquema efectivo mediante el catálogo de PostgreSQL.
>
> No ejecutar migraciones en producción.


### S3

> 9. Etapa 3.4 — Mensajes y estados
>
> Implementar la persistencia aislada de mensajes.
>
> Garantizar:
>
> - Pertenencia a tenant y conversación.
> - Integridad con línea cuando corresponda.
> - Dirección entrante o saliente.
> - Tipo de mensaje.
> - Contenido.
> - Identificador externo.
> - Idempotencia.
> - Estados.
> - Timestamps.
> - Ordenamiento estable.
> - Relaciones seguras con tickets y adjuntos.
>
> Conservar los formatos y comportamientos reutilizables.
>
> Evaluar la unicidad de identificadores externos conforme al proveedor y la implementación existente.
>
> No asumir que un identificador externo basta para autorizar acceso.
>
> Diseñar consultas de estados que permitan identificar inequívocamente el mensaje y su contexto de línea.
>
> El procesamiento real de recibos y su integración con webhooks quedan reservados para Fase 04.
>
> No montar el resolver de webhooks.
>
> No conectar la persistencia con workers operativos de WhatsApp.

> 10. Etapa 3.5 — Tickets, asignaciones y lectura
>
> Implementar el aislamiento de:
>
> - Ticket.
> - TicketMessage.
> - Assignment.
> - ConversationRead.
>
> Preservar las reglas existentes de:
>
> - Ticket activo único.
> - Apertura y cierre.
> - Historial.
> - Asignación.
> - Transferencia.
> - Prioridad.
> - Estados.
> - Lectura y mensajes no leídos.
>
> Validar que los usuarios asignados pertenezcan al tenant correspondiente y dispongan de autorización sobre la línea cuando sea requerida.
>
> Evaluar el aislamiento mínimo de departamentos necesario para conservar integridad.
>
> No migrar innecesariamente módulos completos de departamentos o calendarios.
>
> Si un flujo depende de entidades todavía no migradas, documentar la dependencia y bloquear de forma verificable la operación afectada.
>
> Garantizar que el estado de lectura de una membresía no se comparta indebidamente con otra.

> 11. Etapa 3.6 — Adjuntos
>
> Diseñar e implementar el aislamiento de metadatos de archivos asociados a conversaciones y mensajes.
>
> Garantizar:
>
> - Propiedad empresarial.
> - Pertenencia a conversación y línea.
> - Autorización de lectura.
> - Integridad de relaciones.
> - Identificadores de almacenamiento independientes.
> - Ausencia de acceso cruzado.
> - Protección de URLs y credenciales.
>
> Utilizar el mecanismo de almacenamiento existente cuando pueda reutilizarse de manera segura.
>
> Evaluar namespaces equivalentes a:
>
> tenants/{tenantId}/communications/{lineId}/{conversationId}/attachments/
>
> No asumir que una ruta de almacenamiento constituye por sí sola una autorización.
>
> No conectar todavía la descarga operativa desde Meta ni los workers de procesamiento multimedia.
>
> Utilizar fixtures, mocks o almacenamiento aislado para pruebas.
>
> Conservar los adjuntos legacy.


### S4

> 12. Etapa 3.7 — Repositorios, servicios y contratos
>
> Implementar operaciones seguras del dominio SaaS.
>
> Evaluar contratos para:
>
> - Listado de conversaciones.
> - Detalle de conversación.
> - Historial paginado de mensajes.
> - Consulta de metadatos.
> - Consulta de tickets.
> - Consulta de asignaciones.
> - Estado de lectura.
> - Consulta autorizada de adjuntos.
> - Filtros.
> - Búsqueda.
> - Conteos.
>
> La persistencia de mensajes para pruebas o servicios internos no debe convertirse en una ruta pública de envío que permita eludir los bloqueos operativos.
>
> No habilitar endpoints de mutación que puedan desencadenar:
>
> - Envíos reales.
> - Procesamiento IA.
> - Handoff operativo no migrado.
> - Campañas.
> - Workers.
> - Eventos WebSocket inseguros.
>
> Reutilizar la arquitectura existente de autorización, TenantContext y transacciones Prisma.
>
> No utilizar el cliente global para operaciones que requieran contexto RLS.
>
> Verificar todos los accesos directos por identificador.

> 14. Seguridad
>
> Preservar:
>
> - H1 contenido.
> - H2 corregido.
> - H3 corregido.
> - H4 corregido.
> - RLS.
> - Aislamiento del pool.
> - Autorización empresarial.
> - Autorización por línea.
> - Límites del plan.
> - Protección de credenciales.
> - Inmutabilidad de propiedad empresarial.
> - Branding.
> - Contactos aislados.
>
> Evaluar especialmente:
>
> - IDOR.
> - Relaciones cruzadas.
> - Filtraciones por conteos.
> - Filtraciones por búsqueda.
> - Filtros manipulados.
> - Consultas sin contexto.
> - Asignaciones indebidas.
> - Acceso a líneas desactivadas.
> - Acceso a adjuntos.
> - Respuestas tardías.
> - Inconsistencias entre permisos de tenant y línea.
> - Rutas alternativas hacia funcionalidades bloqueadas.
>
> La desactivación de una línea no debe liberar su identificador externo ni eliminar automáticamente el historial.
>
> Definir de forma explícita si su historial sigue disponible en modo consulta y bajo qué permisos.


### S5

> 13. Etapa 3.8 — Integración frontend
>
> Reutilizar los componentes de conversaciones y mensajes existentes cuando resulte seguro.
>
> Adaptar:
>
> - Selector de empresa.
> - Selector de línea.
> - Bandeja de conversaciones.
> - Historial de mensajes.
> - Filtros.
> - Búsqueda.
> - Paginación.
> - Conteos.
> - Información de contacto.
> - Tickets.
> - Estado de lectura.
> - Adjuntos autorizados.
>
> Mantener branding empresarial.
>
> Separar las claves de caché por tenant y línea.
>
> Cancelar o ignorar respuestas tardías provenientes de otro contexto.
>
> Comprobar que cambiar de empresa o línea no muestre temporalmente información anterior.
>
> La interfaz debe distinguir claramente las funcionalidades disponibles de las todavía bloqueadas.
>
> No habilitar la composición y envío operativo de mensajes.
>
> Si se utiliza una bandeja de consulta durante esta fase, no presentarla como una integración WhatsApp completamente operativa.
>
> No rediseñar toda la aplicación.


### S6

> 16. Matriz obligatoria de pruebas
>
> Crear un escenario con:
>
> - Tenant A y Tenant B.
> - Dos líneas por tenant.
> - Un mismo teléfono en ambos tenants.
> - Conversaciones independientes en las cuatro líneas.
> - Mensajes con contenidos diferenciados.
> - Tickets independientes.
> - Usuarios exclusivos de cada empresa.
> - Usuario con múltiples membresías.
> - Usuario autorizado solamente para una línea.
> - Línea desactivada.
>
> Verificar como mínimo:
>
> 1. Aislamiento de conversaciones entre tenants.
> 2. Aislamiento de conversaciones entre líneas.
> 3. Aislamiento de mensajes.
> 4. Búsqueda y filtros.
> 5. Paginación y conteos.
> 6. Acceso directo mediante identificadores ajenos.
> 7. Creación de conversación con contacto de otro tenant.
> 8. Creación de conversación con línea de otro tenant.
> 9. Asociación de mensaje a conversación incorrecta.
> 10. Asociación de mensaje a ticket de otra conversación del mismo tenant.
> 11. Asociación de metadatos a línea incorrecta.
> 12. Canonicalización concurrente.
> 13. Ticket activo concurrente.
> 14. Integridad de versiones y metadatos.
> 15. Asignación de usuarios ajenos.
> 16. Lecturas aisladas por membresía.
> 17. Adjuntos cruzados.
> 18. Acceso con permisos restringidos por línea.
> 19. Línea desactivada.
> 20. Ausencia de contexto tenant.
> 21. RLS utilizando el rol runtime.
> 22. Aislamiento del pool.
> 23. Cambio de tenant en frontend.
> 24. Cambio de línea en frontend.
> 25. Respuestas tardías.
> 26. Ausencia de envío operativo.
> 27. Ausencia de recepción operativa.
> 28. Ausencia de activación de workers no migrados.
> 29. Conservación de regresiones legacy.
> 30. Conservación de H1, H2, H3 y H4.
>
> Utilizar PostgreSQL real para integridad, RLS y concurrencia.
>
> Utilizar pruebas deterministas cuando sea posible.
>
> No utilizar servicios reales de Meta.

> 17. Validación completa
>
> Ejecutar:
>
> - Prisma validate.
> - Generación de ambos clientes Prisma.
> - Migraciones legacy y SaaS desde cero.
> - Tipado backend y frontend.
> - Lint backend y frontend.
> - Ambos builds.
> - Pruebas completas backend.
> - Pruebas completas frontend.
> - Controles estructurales.
> - Pruebas PostgreSQL legacy.
> - Pub/Sub emulado.
> - Pruebas HTTP SaaS.
> - Pruebas de concurrencia.
> - Pruebas de conversaciones y mensajes.
> - Pruebas de seguridad.
> - RLS con rol runtime.
> - Aislamiento del pool.
> - Regresiones de autenticación.
> - Regresiones de WhatsApp Foundation.
> - Regresiones de WhatsApp legacy.
>
> Comparar contra la línea base de Fase 02.
>
> Justificar pruebas omitidas, modificadas o no ejecutadas.
>
> No ocultar fallos mediante incremento arbitrario de timeouts.

> 18. Revisión independiente
>
> Realizar una revisión adversarial de solo lectura.
>
> Inspeccionar especialmente:
>
> - Claves compuestas incompletas.
> - Referencias cruzadas dentro del mismo tenant.
> - Conversaciones con línea incorrecta.
> - Tickets vinculados a mensajes incorrectos.
> - Autorización por línea.
> - Fugas indirectas de información.
> - Condiciones de carrera.
> - Rutas alternativas hacia mensajería bloqueada.
> - Exposición de archivos.
> - Regresiones del perfil legacy.
>
> Resolver los hallazgos HIGH y CRITICAL pertenecientes al alcance habilitado.
>
> No intentar eludir restricciones de Daybreak.
>
> Si un agente revisor específico no está disponible, utilizar otro modelo disponible o documentar la limitación.


### S7

> 19. Entregables
>
> Crear dentro de:
>
> docs/multi-tenant-refactor/10-phase-03/
>
> - IMPLEMENTATION_LOG.md
> - CONVERSATION_ISOLATION_DESIGN.md
> - DATABASE_CHANGES.md
> - CANONICALIZATION_AND_METADATA.md
> - MESSAGE_ISOLATION.md
> - TICKET_AND_ASSIGNMENT_ISOLATION.md
> - ATTACHMENT_SECURITY.md
> - LINE_ACCESS_CONTROL.md
> - API_CONTRACTS.md
> - FRONTEND_IMPLEMENTATION.md
> - MIGRATION_VALIDATION.md
> - TEST_RESULTS.md
> - SECURITY_VALIDATION.md
> - LEGACY_COMPATIBILITY.md
> - PHASE_04_DEPENDENCIES.md
> - REMAINING_RISKS.md
> - PHASE_03_REPORT.md
>
> Actualizar el roadmap.
>
> Registrar referencias verificables a archivos, funciones, migraciones y pruebas.
>
> Documentar los contratos de integración que deberán consumir Inbox, Outbox, Batching, Claims, recibos y WebSocket durante Fase 04.

> 20. Criterios de aceptación
>
> La Fase 03 podrá recomendar GO para Fase 04 cuando:
>
> - Las conversaciones estén aisladas por tenant y línea.
> - Los mensajes pertenezcan inequívocamente a sus conversaciones.
> - Los tickets conserven integridad.
> - Las asignaciones respeten membresías y permisos.
> - Los adjuntos estén aislados.
> - La canonicalización preserve sus garantías.
> - Los metadatos permanezcan consistentes.
> - Las reglas existentes de concurrencia se preserven.
> - RLS se verifique con el rol runtime.
> - El pool no filtre contexto.
> - Los contratos de consulta sean seguros.
> - El frontend no mezcle información empresarial.
> - Las regresiones legacy sean satisfactorias.
> - No existan hallazgos HIGH o CRITICAL pendientes en el alcance habilitado.
> - El resolver de webhooks permanezca sin montar.
> - La mensajería SaaS operativa permanezca bloqueada.

> 21. Restricciones
>
> - No iniciar Fase 04.
> - No habilitar recepción ni envío real de WhatsApp SaaS.
> - No migrar campañas.
> - No migrar procesamiento IA.
> - No conectar workers operativos.
> - No montar WebSocket de mensajería SaaS.
> - No modificar batching ni claims fuera de compatibilidad justificada.
> - No eliminar ConversationMeta.
> - No alterar arbitrariamente la FSM.
> - No modificar migraciones validadas.
> - No acceder a producción.
> - No exponer credenciales.
> - No realizar commits ni push.
> - Preservar los diez cambios locales.
> - Utilizar undefined para valores no definidos en JavaScript y TypeScript.

> 22. Instrucción final
>
> Ejecutar incrementalmente las etapas 3.1 a 3.8.
>
> No limitarse a elaborar otro plan.
>
> Implementar, probar, revisar y documentar.
>
> Continuar automáticamente entre etapas cuando los cambios estén dentro del alcance aprobado.
>
> Detenerse ante bloqueos críticos, cambios arquitectónicos sustanciales o incompatibilidades que comprometan las garantías existentes de WhatsApp.
>
> Presentar al finalizar:
>
> 1. Estado de Fase 03.
> 2. Modelo efectivo de conversaciones.
> 3. Estrategia de compatibilidad legacy y SaaS.
> 4. Tablas y migraciones.
> 5. Garantías de aislamiento.
> 6. Canonicalización y metadatos.
> 7. Mensajes.
> 8. Tickets y asignaciones.
> 9. Adjuntos.
> 10. Contratos API.
> 11. Frontend.
> 12. Pruebas.
> 13. Revisión de seguridad.
> 14. Funcionalidades bloqueadas.
> 15. Dependencias para Fase 04.
> 16. Riesgos residuales.
> 17. Estado Git.
> 18. Recomendación GO o NO-GO.
>
> Detenerse después de completar Fase 03.
>
> No iniciar Fase 04 sin autorización explícita.

## Tasks

- [x] T1 · S1 · delegated read-only mapping and inline Git verification · no commit.
- [x] T2 · S2–S3 · inline: additive scoped database model and persistence tests · risk 2 (DB authorization); risk 4 (canonical/ticket concurrency) · no commit.
- [x] T3 · S4 · inline: GET-only authorization and query contracts · risk 2 (line ACL) · no commit.
- [x] T4 · S5 · inline: branded, scope-resetting read-only frontend · risk 2 (data isolation) · no commit.
- [x] T5 · S6 · independent verifier and local regression runs · no commit.
- [x] T6 · S7 · inline: evidence, roadmap, Phase 04 handoff and GO/NO-GO · no commit.

## Log

### L1 — Original request

# Nexo Comercial — Fase 03: Conversation & Message Isolation

## 1. Rol

Actúa como arquitecto de software senior y desarrollador especializado en PostgreSQL, Prisma, TypeScript, seguridad multi-tenant, sistemas de mensajería, concurrencia, WhatsApp Business Cloud API y refactorización de aplicaciones existentes.

Trabaja directamente sobre el repositorio Nexo Comercial.

## 2. Contexto

Las fases 00, 01 y 02 cuentan con GO técnico.

La Fase 02 implementó:

- Integraciones empresariales WhatsApp.
- Cuentas WABA por tenant.
- Múltiples líneas por tenant.
- Cuotas.
- Permisos.
- Rotación de credenciales cifradas.
- Resolución segura de contexto de webhooks mediante simulaciones.

El resolver de webhooks permanece sin montar.

La mensajería operativa SaaS permanece bloqueada.

La infraestructura legacy conserva su comportamiento según las pruebas ejecutadas.

Resultados de cierre de Fase 02:

- 1730 pruebas backend superadas.
- Dos omisiones preexistentes.
- 663 pruebas frontend superadas.
- Cuatro controles estructurales.
- 75 pruebas PostgreSQL legacy.
- 22 pruebas HTTP SaaS.
- Migraciones, tipado, lint y builds satisfactorios.
- Revisión independiente sin hallazgos HIGH o CRITICAL pendientes dentro del alcance habilitado.
- Meta real no validado.
- Daybreak no ejecutado.

## 3. Preparación del repositorio

Verificar:

- Instrucciones AGENTS.md.
- Rama actual.
- Estado de Git.
- Checkpoint saas-phase-02-validated.
- Correspondencia del checkpoint con el código efectivo de Fase 02.
- Existencia de la rama feature/whatsapp-conversation-isolation.
- Diez cambios locales preexistentes que deben preservarse.

No iniciar modificaciones si el checkpoint no contiene la implementación validada de Fase 02.

No utilizar la etiqueta antigua saas-phase-01-validated.

Utilizar el checkpoint de Fase 02 como referencia principal del diff.

No realizar commits ni push sin autorización.

## 4. Documentación de referencia

Consultar prioritariamente:

docs/multi-tenant-refactor/

- README.md
- AUDIT_REPORT.md
- 04-whatsapp/CURRENT_ARCHITECTURE.md
- 04-whatsapp/PRESERVATION_MATRIX.md
- 04-whatsapp/TENANT_ISOLATION_DESIGN.md
- 04-whatsapp/DATABASE_DESIGN.md
- 04-whatsapp/EVENT_PROCESSING.md
- 04-whatsapp/CONCURRENCY_ANALYSIS.md
- 06-testing/WHATSAPP_REGRESSION_TESTS.md
- 08-phase-01/PHASE_01_REPORT.md
- 08-phase-01/SECURITY_REMEDIATION_REPORT.md
- 09-phase-02/PHASE_02_REPORT.md
- 09-phase-02/DATABASE_CHANGES.md
- 09-phase-02/API_CONTRACTS.md
- 09-phase-02/COMMUNICATION_LINE_ISOLATION.md
- 09-phase-02/LINE_AUTHORIZATION.md
- 09-phase-02/WEBHOOK_CONTEXT_RESOLUTION.md
- 09-phase-02/SECURITY_VALIDATION.md
- 09-phase-02/LEGACY_COMPATIBILITY.md
- 09-phase-02/REMAINING_RISKS.md

Resolver los nombres reales de archivos cuando existan diferencias.

No repetir la auditoría general de Fase 00.

## 5. Objetivo

Implementar el aislamiento empresarial y por línea del dominio de conversaciones, mensajes, tickets y entidades relacionadas.

Preservar el comportamiento funcional existente de WhatsApp.

La jerarquía objetivo será:

Tenant → CommunicationLine → Conversation → Message.

El contacto deberá pertenecer al mismo tenant que la conversación.

La Fase 03 debe proporcionar persistencia segura, contratos de aplicación, autorización y una interfaz de consulta compatible con la arquitectura existente.

No habilitar todavía mensajería real SaaS.

## 6. Etapa 3.1 — Inspección focalizada

Inspeccionar los modelos, migraciones, funciones SQL, triggers, índices parciales, servicios, repositorios, rutas, DTO, componentes frontend y pruebas correspondientes a:

- Conversation.
- ConversationMeta.
- Message.
- MessageStatus.
- ConversationRead.
- Ticket.
- TicketMessage.
- Assignment.
- Attachment.
- Department.
- ConversationBulkJob.
- ConversationBulkItem.
- Contact o Citizen, según el esquema efectivo.
- CommunicationLine.
- Membresías empresariales.

Identificar dependencias de:

- Inbox.
- Outbox.
- Batching.
- Claims.
- WebSocket.
- Campañas.
- Agentes IA.
- Almacenamiento multimedia.

Determinar las garantías reales del aislamiento por línea existente.

Documentar:

- Identidad lógica de conversaciones.
- Conversaciones canónicas.
- Historial.
- Tickets activos.
- Sincronización de metadatos.
- FSM.
- Handoff.
- Bot kill-switch.
- Optimistic locking.
- Realtime version.
- Bloqueos.
- Leases.
- Identificadores externos.

Determinar cómo convergerán los modelos legacy y SaaS.

No crear un segundo sistema completo de conversaciones independiente sin una justificación arquitectónica verificable.

Preferir reutilizar reglas de dominio, servicios, contratos y mecanismos existentes cuando sea seguro.

## 7. Etapa 3.2 — Modelo de persistencia

Implementar o adaptar las entidades necesarias para el dominio SaaS de conversaciones.

Garantizar que cada conversación tenga:

- Identificador estable.
- tenant_id obligatorio.
- Identificador de línea.
- Identificador de contacto.
- Canal.
- Estado.
- Información de canonicalización.
- Estado de atención.
- Información de asignación.
- Timestamps.
- Versionado cuando corresponda.

Los nombres y tipos concretos deben seguir las convenciones y modelos efectivos del proyecto.

Implementar claves foráñas compuestas que impidan relaciones entre tenants.

Evaluar restricciones adicionales por conversación y línea donde la pertenencia al mismo tenant no sea suficiente.

Un mensaje no puede vincularse a un ticket de otra conversación, aunque ambos pertenezcan al mismo tenant.

No utilizar solamente validaciones de aplicación cuando PostgreSQL pueda garantizar la integridad de manera apropiada.

Implementar RLS transaccional y los índices necesarios.

No modificar las migraciones previamente validadas.

## 8. Etapa 3.3 — Conversaciones canónicas y metadatos

Preservar las reglas actuales de canonicalización.

Inspeccionar communicationLineId en Conversation y ConversationMeta, sus triggers y mecanismos de sincronización.

Determinar la fuente de verdad efectiva antes de modificar relaciones.

Evaluar el alcance de canonicalización:

tenant_id + communication_line_id + contact_id + channel.

No imponer esta combinación sin comprobar las reglas existentes de historial y unicidad.

Garantizar:

- Un contacto puede conversar con múltiples líneas.
- Las conversaciones de líneas diferentes son independientes.
- El mismo teléfono puede existir en distintos tenants.
- La creación concurrente no produce conversaciones canónicas duplicadas.
- Las conversaciones históricas se conservan.
- La línea de una conversación no puede modificarse arbitrariamente.
- ConversationMeta conserva consistencia con su conversación.
- Los estados y versiones no se mezclan.

Preservar la FSM, locks, leases, handoff y control del bot.

Las funcionalidades operativas que todavía dependan de infraestructura no migrada deberán permanecer bloqueadas para SaaS.

No eliminar mecanismos existentes para simplificar el nuevo esquema.

## 9. Etapa 3.4 — Mensajes y estados

Implementar la persistencia aislada de mensajes.

Garantizar:

- Pertenencia a tenant y conversación.
- Integridad con línea cuando corresponda.
- Dirección entrante o saliente.
- Tipo de mensaje.
- Contenido.
- Identificador externo.
- Idempotencia.
- Estados.
- Timestamps.
- Ordenamiento estable.
- Relaciones seguras con tickets y adjuntos.

Conservar los formatos y comportamientos reutilizables.

Evaluar la unicidad de identificadores externos conforme al proveedor y la implementación existente.

No asumir que un identificador externo basta para autorizar acceso.

Diseñar consultas de estados que permitan identificar inequívocamente el mensaje y su contexto de línea.

El procesamiento real de recibos y su integración con webhooks quedan reservados para Fase 04.

No montar el resolver de webhooks.

No conectar la persistencia con workers operativos de WhatsApp.

## 10. Etapa 3.5 — Tickets, asignaciones y lectura

Implementar el aislamiento de:

- Ticket.
- TicketMessage.
- Assignment.
- ConversationRead.

Preservar las reglas existentes de:

- Ticket activo único.
- Apertura y cierre.
- Historial.
- Asignación.
- Transferencia.
- Prioridad.
- Estados.
- Lectura y mensajes no leídos.

Validar que los usuarios asignados pertenezcan al tenant correspondiente y dispongan de autorización sobre la línea cuando sea requerida.

Evaluar el aislamiento mínimo de departamentos necesario para conservar integridad.

No migrar innecesariamente módulos completos de departamentos o calendarios.

Si un flujo depende de entidades todavía no migradas, documentar la dependencia y bloquear de forma verificable la operación afectada.

Garantizar que el estado de lectura de una membresía no se comparta indebidamente con otra.

## 11. Etapa 3.6 — Adjuntos

Diseñar e implementar el aislamiento de metadatos de archivos asociados a conversaciones y mensajes.

Garantizar:

- Propiedad empresarial.
- Pertenencia a conversación y línea.
- Autorización de lectura.
- Integridad de relaciones.
- Identificadores de almacenamiento independientes.
- Ausencia de acceso cruzado.
- Protección de URLs y credenciales.

Utilizar el mecanismo de almacenamiento existente cuando pueda reutilizarse de manera segura.

Evaluar namespaces equivalentes a:

tenants/{tenantId}/communications/{lineId}/{conversationId}/attachments/

No asumir que una ruta de almacenamiento constituye por sí sola una autorización.

No conectar todavía la descarga operativa desde Meta ni los workers de procesamiento multimedia.

Utilizar fixtures, mocks o almacenamiento aislado para pruebas.

Conservar los adjuntos legacy.

## 12. Etapa 3.7 — Repositorios, servicios y contratos

Implementar operaciones seguras del dominio SaaS.

Evaluar contratos para:

- Listado de conversaciones.
- Detalle de conversación.
- Historial paginado de mensajes.
- Consulta de metadatos.
- Consulta de tickets.
- Consulta de asignaciones.
- Estado de lectura.
- Consulta autorizada de adjuntos.
- Filtros.
- Búsqueda.
- Conteos.

La persistencia de mensajes para pruebas o servicios internos no debe convertirse en una ruta pública de envío que permita eludir los bloqueos operativos.

No habilitar endpoints de mutación que puedan desencadenar:

- Envíos reales.
- Procesamiento IA.
- Handoff operativo no migrado.
- Campañas.
- Workers.
- Eventos WebSocket inseguros.

Reutilizar la arquitectura existente de autorización, TenantContext y transacciones Prisma.

No utilizar el cliente global para operaciones que requieran contexto RLS.

Verificar todos los accesos directos por identificador.

## 13. Etapa 3.8 — Integración frontend

Reutilizar los componentes de conversaciones y mensajes existentes cuando resulte seguro.

Adaptar:

- Selector de empresa.
- Selector de línea.
- Bandeja de conversaciones.
- Historial de mensajes.
- Filtros.
- Búsqueda.
- Paginación.
- Conteos.
- Información de contacto.
- Tickets.
- Estado de lectura.
- Adjuntos autorizados.

Mantener branding empresarial.

Separar las claves de caché por tenant y línea.

Cancelar o ignorar respuestas tardías provenientes de otro contexto.

Comprobar que cambiar de empresa o línea no muestre temporalmente información anterior.

La interfaz debe distinguir claramente las funcionalidades disponibles de las todavía bloqueadas.

No habilitar la composición y envío operativo de mensajes.

Si se utiliza una bandeja de consulta durante esta fase, no presentarla como una integración WhatsApp completamente operativa.

No rediseñar toda la aplicación.

## 14. Seguridad

Preservar:

- H1 contenido.
- H2 corregido.
- H3 corregido.
- H4 corregido.
- RLS.
- Aislamiento del pool.
- Autorización empresarial.
- Autorización por línea.
- Límites del plan.
- Protección de credenciales.
- Inmutabilidad de propiedad empresarial.
- Branding.
- Contactos aislados.

Evaluar especialmente:

- IDOR.
- Relaciones cruzadas.
- Filtraciones por conteos.
- Filtraciones por búsqueda.
- Filtros manipulados.
- Consultas sin contexto.
- Asignaciones indebidas.
- Acceso a líneas desactivadas.
- Acceso a adjuntos.
- Respuestas tardías.
- Inconsistencias entre permisos de tenant y línea.
- Rutas alternativas hacia funcionalidades bloqueadas.

La desactivación de una línea no debe liberar su identificador externo ni eliminar automáticamente el historial.

Definir de forma explícita si su historial sigue disponible en modo consulta y bajo qué permisos.

## 15. Migraciones

Crear únicamente migraciones SaaS nuevas necesarias para esta fase.

No modificar:

- Las 60 migraciones legacy.
- Las cinco migraciones de Fase 01.
- Las migraciones validadas de Fase 02.

Preservar triggers, funciones SQL, índices parciales y restricciones existentes.

Documentar cualquier adaptación.

Verificar las migraciones desde una base vacía.

Comprobar el esquema efectivo mediante el catálogo de PostgreSQL.

No ejecutar migraciones en producción.

## 16. Matriz obligatoria de pruebas

Crear un escenario con:

- Tenant A y Tenant B.
- Dos líneas por tenant.
- Un mismo teléfono en ambos tenants.
- Conversaciones independientes en las cuatro líneas.
- Mensajes con contenidos diferenciados.
- Tickets independientes.
- Usuarios exclusivos de cada empresa.
- Usuario con múltiples membresías.
- Usuario autorizado solamente para una línea.
- Línea desactivada.

Verificar como mínimo:

1. Aislamiento de conversaciones entre tenants.
2. Aislamiento de conversaciones entre líneas.
3. Aislamiento de mensajes.
4. Búsqueda y filtros.
5. Paginación y conteos.
6. Acceso directo mediante identificadores ajenos.
7. Creación de conversación con contacto de otro tenant.
8. Creación de conversación con línea de otro tenant.
9. Asociación de mensaje a conversación incorrecta.
10. Asociación de mensaje a ticket de otra conversación del mismo tenant.
11. Asociación de metadatos a línea incorrecta.
12. Canonicalización concurrente.
13. Ticket activo concurrente.
14. Integridad de versiones y metadatos.
15. Asignación de usuarios ajenos.
16. Lecturas aisladas por membresía.
17. Adjuntos cruzados.
18. Acceso con permisos restringidos por línea.
19. Línea desactivada.
20. Ausencia de contexto tenant.
21. RLS utilizando el rol runtime.
22. Aislamiento del pool.
23. Cambio de tenant en frontend.
24. Cambio de línea en frontend.
25. Respuestas tardías.
26. Ausencia de envío operativo.
27. Ausencia de recepción operativa.
28. Ausencia de activación de workers no migrados.
29. Conservación de regresiones legacy.
30. Conservación de H1, H2, H3 y H4.

Utilizar PostgreSQL real para integridad, RLS y concurrencia.

Utilizar pruebas deterministas cuando sea posible.

No utilizar servicios reales de Meta.

## 17. Validación completa

Ejecutar:

- Prisma validate.
- Generación de ambos clientes Prisma.
- Migraciones legacy y SaaS desde cero.
- Tipado backend y frontend.
- Lint backend y frontend.
- Ambos builds.
- Pruebas completas backend.
- Pruebas completas frontend.
- Controles estructurales.
- Pruebas PostgreSQL legacy.
- Pub/Sub emulado.
- Pruebas HTTP SaaS.
- Pruebas de concurrencia.
- Pruebas de conversaciones y mensajes.
- Pruebas de seguridad.
- RLS con rol runtime.
- Aislamiento del pool.
- Regresiones de autenticación.
- Regresiones de WhatsApp Foundation.
- Regresiones de WhatsApp legacy.

Comparar contra la línea base de Fase 02.

Justificar pruebas omitidas, modificadas o no ejecutadas.

No ocultar fallos mediante incremento arbitrario de timeouts.

## 18. Revisión independiente

Realizar una revisión adversarial de solo lectura.

Inspeccionar especialmente:

- Claves compuestas incompletas.
- Referencias cruzadas dentro del mismo tenant.
- Conversaciones con línea incorrecta.
- Tickets vinculados a mensajes incorrectos.
- Autorización por línea.
- Fugas indirectas de información.
- Condiciones de carrera.
- Rutas alternativas hacia mensajería bloqueada.
- Exposición de archivos.
- Regresiones del perfil legacy.

Resolver los hallazgos HIGH y CRITICAL pertenecientes al alcance habilitado.

No intentar eludir restricciones de Daybreak.

Si un agente revisor específico no está disponible, utilizar otro modelo disponible o documentar la limitación.

## 19. Entregables

Crear dentro de:

docs/multi-tenant-refactor/10-phase-03/

- IMPLEMENTATION_LOG.md
- CONVERSATION_ISOLATION_DESIGN.md
- DATABASE_CHANGES.md
- CANONICALIZATION_AND_METADATA.md
- MESSAGE_ISOLATION.md
- TICKET_AND_ASSIGNMENT_ISOLATION.md
- ATTACHMENT_SECURITY.md
- LINE_ACCESS_CONTROL.md
- API_CONTRACTS.md
- FRONTEND_IMPLEMENTATION.md
- MIGRATION_VALIDATION.md
- TEST_RESULTS.md
- SECURITY_VALIDATION.md
- LEGACY_COMPATIBILITY.md
- PHASE_04_DEPENDENCIES.md
- REMAINING_RISKS.md
- PHASE_03_REPORT.md

Actualizar el roadmap.

Registrar referencias verificables a archivos, funciones, migraciones y pruebas.

Documentar los contratos de integración que deberán consumir Inbox, Outbox, Batching, Claims, recibos y WebSocket durante Fase 04.

## 20. Criterios de aceptación

La Fase 03 podrá recomendar GO para Fase 04 cuando:

- Las conversaciones estén aisladas por tenant y línea.
- Los mensajes pertenezcan inequívocamente a sus conversaciones.
- Los tickets conserven integridad.
- Las asignaciones respeten membresías y permisos.
- Los adjuntos estén aislados.
- La canonicalización preserve sus garantías.
- Los metadatos permanezcan consistentes.
- Las reglas existentes de concurrencia se preserven.
- RLS se verifique con el rol runtime.
- El pool no filtre contexto.
- Los contratos de consulta sean seguros.
- El frontend no mezcle información empresarial.
- Las regresiones legacy sean satisfactorias.
- No existan hallazgos HIGH o CRITICAL pendientes en el alcance habilitado.
- El resolver de webhooks permanezca sin montar.
- La mensajería SaaS operativa permanezca bloqueada.

## 21. Restricciones

- No iniciar Fase 04.
- No habilitar recepción ni envío real de WhatsApp SaaS.
- No migrar campañas.
- No migrar procesamiento IA.
- No conectar workers operativos.
- No montar WebSocket de mensajería SaaS.
- No modificar batching ni claims fuera de compatibilidad justificada.
- No eliminar ConversationMeta.
- No alterar arbitrariamente la FSM.
- No modificar migraciones validadas.
- No acceder a producción.
- No exponer credenciales.
- No realizar commits ni push.
- Preservar los diez cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 22. Instrucción final

Ejecutar incrementalmente las etapas 3.1 a 3.8.

No limitarse a elaborar otro plan.

Implementar, probar, revisar y documentar.

Continuar automáticamente entre etapas cuando los cambios estén dentro del alcance aprobado.

Detenerse ante bloqueos críticos, cambios arquitectónicos sustanciales o incompatibilidades que comprometan las garantías existentes de WhatsApp.

Presentar al finalizar:

1. Estado de Fase 03.
2. Modelo efectivo de conversaciones.
3. Estrategia de compatibilidad legacy y SaaS.
4. Tablas y migraciones.
5. Garantías de aislamiento.
6. Canonicalización y metadatos.
7. Mensajes.
8. Tickets y asignaciones.
9. Adjuntos.
10. Contratos API.
11. Frontend.
12. Pruebas.
13. Revisión de seguridad.
14. Funcionalidades bloqueadas.
15. Dependencias para Fase 04.
16. Riesgos residuales.
17. Estado Git.
18. Recomendación GO o NO-GO.

Detenerse después de completar Fase 03.

No iniciar Fase 04 sin autorización explícita.

### L2 — Delegation approval and baseline

- User approved using `gpt-6.2-sol` with high reasoning where the assigned `gpt-6.1-luna` is unavailable.
- Tag, HEAD and intended branch have the same validated Phase 02 tree; ten pre-existing changes are protected by a digest manifest.
- The read-only explorer found no reason to change legacy SQL, services or workers. Phase 02 does not have a line ACL; administrative read permission cannot authorize message history. Add only SaaS persistence and query access under the existing execution profile. Keep disabled lines inaccessible while retaining stored history.

### L3 — Implementation and first proof

- Activated the existing Phase 03 branch at the same checkpoint with no commit. SHA-256 confirmed all ten protected paths.
- RED: two PostgreSQL/HTTP specifications failed on the checkpoint (no scoped tables, 404 instead of the new protected endpoint's 401). Two Vitest scenarios failed before integration (line selector and history absent).
- GREEN on disposable local PostgreSQL for the first seven focused checks. The read policy reuses the existing granted `saas.current_membership()`: `saas.context_uuid()` is intentionally not executable by runtime.
- Implemented the additive SQL model, Prisma declarations, consultation-only service and branded history panel. Final clean migrations, expanded proof, and independent review remain in progress.

### L4 — Focused validation and documentation

- Eight focused PostgreSQL/HTTP tests and two Vitest UI tests passed. The follow-up runtime-role test selects without explicit tenant or line predicates and sees only its granted line.
- Both schemas validated. Clean deployment applied 60 legacy migrations and seven SaaS migrations. The populated checkpoint upgrade applied only migration 06; Prisma found no schema diff, and the catalog showed 10 forced RLS tables, 18 compound foreign keys and three partial unique indexes.
- Added 17 phase deliverables and the current WhatsApp roadmap supplement. Structural readback checked 43 relative links; all resolved. The protected roadmap and the other nine preexisting paths still match their input digests.
- A read-only native review preflight could not freeze a target because Git metadata is read-only in the sandbox. No native START, consent, or receipt exists. The default workspace projection also includes protected paths, so it was not escalated. Independent read-only review remains required.

### L5 — Final proof and closure

- Full regression: 1,732 backend units (the two inherited emulator-gated tests were executed), 665 Vitest and 4 structural checks, 75 legacy PostgreSQL, 30 SaaS HTTP. No skips. Both types, builds, lint (14 inherited backend warnings), Prisma clients, migrations and catalog checks passed. A disposable platform credential was required for the complete SaaS suite; the corrected rerun passed all four files.
- The separate read-only verifier met S1–S6 and found no HIGH/CRITICAL in the enabled surface. S7's final report and tracker were then updated; the parent reran the protected-path fingerprints and diff check. No correction batch was required. Role-revocation fencing remains a prerequisite to operational assignment in Phase 04.
- Technical GO to start Phase 04 only when explicitly authorized. No operational WhatsApp, production, Meta, Daybreak, native receipt, commit, or push. Actual branch `feature/whatsapp-conversation-isolation`, HEAD unchanged at `edaf649d`.
