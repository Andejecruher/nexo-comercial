# Nexo Comercial — Phase 04: WhatsApp Event Processing
Base: `saas-phase-03-validated` (`d0b88d1a`); branch: `feature/whatsapp-event-processing`.
Delivery: local patch only (no commits or push); forecast >2,000 authored lines; PostgreSQL, Jest, Vitest, Pub/Sub emulator, simulated Meta.

## Specs

### S1

> Contratos e inventario.
> Documentar cómo se propagará el contexto empresarial desde el ingreso hasta la persistencia y publicación final.
> Definir contratos explícitos que permitan integrar campañas y agentes IA posteriormente sin crear rutas paralelas inseguras.

### S2

> Webhooks e Inbox.
> Integrar el resolver seguro desarrollado en Fase 02 dentro de un flujo controlado de pruebas.
> Implementar persistencia durable de eventos antes de confirmar su aceptación cuando corresponda al contrato del proveedor.
> Garantizar que un fallo de publicación posterior no pierda eventos previamente aceptados.

### S3

> Batching y claims.
> tenantId + communicationLineId + normalizedPhone.
> La identidad lógica de un claim deberá contemplar también batchGeneration.
> Un worker que haya perdido su lease no debe poder confirmar modificaciones tardías sobre un trabajo reclamado por otro worker.

### S4

> Orquestación de conversaciones.
> Integrar Inbox y batching con los contratos de persistencia implementados en Fase 03.
> Garantizar atomicidad en las operaciones que deban completarse conjuntamente.
> Preservar los triggers, restricciones y reglas de canonicalización.

### S5

> Outbox y despacho.
> Garantizar persistencia transaccional del mensaje y del trabajo de despacho cuando corresponda.
> Distinguir entre rechazo confirmado, error transitorio y resultado desconocido.
> No afirmar entrega exactamente una vez si el proveedor no ofrece esa garantía.

### S6

> Recibos y multimedia.
> Corregir la pérdida del identificador de línea durante el parseo de recibos detectada en la auditoría inicial.
> Integrar los contratos de adjuntos de Fase 03 con el procesamiento asíncrono de archivos.
> No descargar archivos reales desde Meta durante esta fase.

### S7

> Realtime y WebSocket.
> No emitir contenido privado de conversaciones a salas globales.
> Validar acceso empresarial y por línea.
> Definir y probar las garantías de invalidación de suscripciones ante cambios de autorización, logout y revocación de sesiones, incluyendo escenarios con múltiples instancias.

> ## 14. Etapa 4.7 — Realtime Outbox y WebSocket
>
> Eliminar en el perfil SaaS la dependencia de emisiones administrativas globales para transportar información de conversaciones.
>
> Preservar el comportamiento legacy.
>
> Diseñar eventos con contexto explícito:
>
> - Tenant.
> - Línea.
> - Conversación.
> - Tipo de evento.
> - Identificador.
> - Versión.
> - Payload mínimo necesario.
>
> Implementar salas o mecanismos equivalentes:
>
> tenant:{tenantId}
>
> tenant:{tenantId}:line:{lineId}
>
> tenant:{tenantId}:conversation:{conversationId}
>
> No considerar una sala como mecanismo suficiente de autorización.
>
> Validar membresía, permisos y acceso a línea antes de incorporar una conexión.
>
> Las emisiones con contenido privado de conversaciones deben dirigirse exclusivamente a destinatarios autorizados.
>
> No publicar mensajes privados en una sala empresarial general si no todos sus miembros están autorizados para consultarlos.
>
> Garantizar:
>
> - Autenticación de conexión.
> - Selección segura de tenant.
> - Autorización de suscripción.
> - Cambio de empresa.
> - Cambio de línea.
> - Reconexión.
> - Revocación de membresías.
> - Revocación de permisos.
> - Revocación de acceso a líneas.
> - Expiración de sesión.
> - Logout.
> - Invalidación de suscripciones.
> - Ausencia de restauración por respuestas tardías.
>
> Definir el mecanismo y plazo efectivo de invalidación en conexiones distribuidas.
>
> Probar la revocación frente a emisiones concurrentes.
>
> No depender exclusivamente de verificaciones realizadas al establecer inicialmente la conexión.
>
> Integrar el transactional outbox de tiempo real para evitar publicaciones prematuras antes de confirmar una transacción.
>
> Preservar versionado y deduplicación.

### S8

> Atención humana y asignaciones.
> Reutilizar la bandeja de conversaciones implementada en Fase 03.
> Coordinar transaccionalmente las asignaciones con todas las operaciones capaces de revocar los permisos necesarios.
> Una asignación existente no otorga acceso independiente de la autorización vigente.

### S9

> Validación integral.
> Utilizar PostgreSQL real, Pub/Sub emulado, proveedor Meta simulado y pruebas deterministas de concurrencia cuando sea posible.
> Comparar con la línea base de Fase 03.
> Generar todos los entregables establecidos en el Prompt 04.
> No realizar commits ni push.
> Preservar byte por byte los diez cambios locales.
> No iniciar la Fase 05 sin autorización explícita.

The full exact matrix, deliverable filenames, constraints and superseding authorization are recorded in L1; the newer authorization wins if there is a conflict.

## Tasks

- [x] T1 · S1 · Contratos e inventario. · inline; read-only explorer for architecture map · inventory and line authority contract verified; commit not authorized.
- [x] T2 · S2 · Webhooks e Inbox. · inline; independent verification for risk 1/2/4 when integrated · RED/GREEN in unit and real role-based Inbox tests; commit not authorized.
- [ ] T3 · S3 · Batching y claims. · inline; isolation and fencing passed, timing parity unresolved; commit not authorized.
- [x] T4 · S4 · Orquestación de conversaciones. · inline; independent verification for risk 1/2/4 when integrated · RED/GREEN (expired claim, atomic history/ticket/realtime changes); commit not authorized.
- [ ] T5 · S5 · Outbox y despacho. · inline; JD-01 fixed and verified; distinct retry-exhaustion classification stays open; commit not authorized.
- [x] T6 · S6 · Recibos y multimedia. · delegated writer; independent verification for risk 1/2/4 · unit and PostgreSQL verification passed; commit not authorized.
- [ ] T7 · S7 · Realtime y WebSocket. · delegated writer; two-instance authorization passed; full line-list invalidation unmet; commit not authorized.
- [ ] T8 · S8 · Atención humana y asignaciones. · inline; assignment race RED/GREEN; new/unselected conversation refresh unmet; commit not authorized.
- [ ] T9 · S9 · Validación integral. · inline plus independent verification · JD-01 correction verified; remaining Phase 04 acceptance gaps, Phase 05 NO-GO; commit not authorized.

## Log

### L1 — Definitive authorization (verbatim)

# Nexo Comercial — Autorización definitiva de Fase 04

## 1. Autorización explícita

Se aprueba el checkpoint de la Fase 03 y se autoriza iniciar inmediatamente la implementación de la Fase 04 — WhatsApp Event Processing Multi-Tenant.

Ejecutar el Prompt 04 previamente definido, aplicando las siguientes condiciones actualizadas.

No repetir la creación del checkpoint ni solicitar una nueva autorización para iniciar la fase.

## 2. Referencias Git verificadas

- Rama: feature/whatsapp-event-processing.
- Commit base: d0b88d1a5324d8649e0323596a8d0d0ca7d0be0b.
- Etiqueta: saas-phase-03-validated.
- Archivos registrados en Fase 03: 30.
- Cambios locales ajenos preservados: 10.

Verificar las referencias antes de comenzar.

Utilizar como base de comparación:

git diff saas-phase-03-validated

Distinguir los cambios propios de Fase 04 de los diez cambios locales preexistentes.

No modificar, eliminar ni incorporar estos últimos.

## 3. Línea base oficial

El contenido exacto del checkpoint superó:

- 1732 pruebas backend.
- 665 pruebas frontend.
- Cuatro controles estructurales.
- 75 pruebas PostgreSQL legacy.
- 30 pruebas HTTP SaaS.
- Cero omisiones reportadas.
- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- RLS.
- Tipado.
- Lint.
- Builds de backend y frontend.

No se generó recibo de revisión nativa.

Utilizar esta línea base para evaluar las regresiones de Fase 04.

## 4. Documentación prioritaria

Consultar:

- docs/multi-tenant-refactor/10-phase-03/PHASE_03_REPORT.md
- docs/multi-tenant-refactor/10-phase-03/PHASE_04_DEPENDENCIES.md
- docs/multi-tenant-refactor/10-phase-03/API_CONTRACTS.md
- docs/multi-tenant-refactor/04-whatsapp/PRESERVATION_MATRIX.md
- docs/multi-tenant-refactor/04-whatsapp/CONCURRENCY_ANALYSIS.md

Contrastar los contratos documentados con la implementación efectiva.

No repetir la auditoría general.

## 5. Prioridades de ejecución

Implementar incrementalmente las nueve etapas autorizadas:

1. Contratos e inventario.
2. Webhooks e Inbox.
3. Batching y claims.
4. Orquestación de conversaciones.
5. Outbox y despacho.
6. Recibos y multimedia.
7. Realtime y WebSocket.
8. Atención humana y asignaciones.
9. Validación integral.

Prestar especial atención a:

- Aislamiento de batching por tenant, línea y teléfono.
- Claims y generaciones independientes.
- Fencing tokens y protección contra workers con leases expirados.
- Idempotencia de efectos persistentes.
- Recuperación de eventos tras fallos parciales.
- Resultados ambiguos del proveedor.
- Identificación de línea en recibos.
- Autorización vigente de suscripciones WebSocket.
- Revocación concurrente de permisos y asignaciones.
- Aislamiento de archivos multimedia.
- Protección de credenciales.
- Desactivación segura de líneas.
- Preservación del comportamiento legacy.

## 6. Garantías adicionales

### Procesamiento asíncrono

Los mensajes de Pub/Sub no deben considerarse una fuente confiable de autorización empresarial.

Resolver el contexto desde registros persistidos y verificar su consistencia antes de procesar cada trabajo.

Un worker que haya perdido su lease no debe poder confirmar modificaciones tardías sobre un trabajo reclamado por otro worker.

### Asignaciones

Resolver obligatoriamente la condición de carrera identificada durante Fase 03.

Coordinar transaccionalmente las asignaciones con todas las operaciones capaces de revocar los permisos necesarios.

Una asignación existente no otorga acceso independiente de la autorización vigente.

### WebSocket

No emitir contenido privado de conversaciones a salas globales.

Validar acceso empresarial y por línea.

Definir y probar las garantías de invalidación de suscripciones ante cambios de autorización, logout y revocación de sesiones, incluyendo escenarios con múltiples instancias.

### Despacho

No asumir que todos los fallos del proveedor permiten un reintento seguro.

Distinguir entre rechazo confirmado, error transitorio y resultado desconocido.

No afirmar entrega exactamente una vez si el proveedor no ofrece esa garantía.

### Líneas desactivadas

Preservar las decisiones de Fases 02 y 03:

- Conservar identificadores externos.
- Conservar el historial.
- Bloquear la consulta del historial mientras estén desactivadas.
- Impedir nuevas operaciones no autorizadas.
- Definir el tratamiento de trabajos pendientes.
- Impedir la reasignación accidental a otro tenant.

## 7. Restricciones

- No acceder a producción.
- No utilizar credenciales reales de Meta.
- No enviar mensajes reales.
- No descargar multimedia real.
- No habilitar campañas SaaS.
- No habilitar agentes IA SaaS.
- No modificar las migraciones previamente validadas.
- No debilitar RLS ni la autorización empresarial.
- No modificar funcionalmente el perfil legacy fuera de compatibilidad justificada.
- No realizar commits ni push.
- Preservar byte por byte los diez cambios locales.
- No intentar eludir restricciones de Daybreak.
- No declarar revisiones o escaneos inexistentes.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

Mantener deshabilitado por defecto cualquier tráfico real de WhatsApp SaaS.

## 8. Autonomía

Continuar automáticamente entre las etapas aprobadas.

Utilizar agentes exploradores y revisores independientes cuando estén disponibles.

No detenerse por decisiones operativas menores ni por indisponibilidad de un identificador específico de modelo.

Ante hallazgos de seguridad dentro del alcance, corregirlos y volver a verificarlos.

Detenerse únicamente ante bloqueos críticos, incompatibilidades arquitectónicas sustanciales, riesgos no resolubles dentro del alcance u operaciones destructivas no autorizadas.

## 9. Entrega

Generar todos los entregables establecidos en el Prompt 04.

Actualizar especialmente:

docs/multi-tenant-refactor/11-phase-04/PHASE_04_REPORT.md

El informe deberá incluir:

- Arquitectura implementada.
- Tablas y migraciones.
- Garantías de aislamiento.
- Pruebas de concurrencia.
- Pruebas extremo a extremo.
- Recuperación ante fallos.
- Seguridad de workers.
- Seguridad WebSocket.
- Revocación de permisos.
- Regresiones legacy.
- Resultados comparados con el checkpoint.
- Hallazgos y riesgos residuales.
- Disponibilidad operativa mediante simulaciones.
- Dependencias de campañas y agentes IA.
- Estrategia de activación controlada.
- Estado de Git.
- Recomendación GO o NO-GO para Fase 05.

## Instrucción final

El checkpoint está completado y la implementación queda explícitamente autorizada.

Iniciar ahora la Fase 04.

Inspeccionar, implementar, probar, revisar y documentar.

No limitarse a elaborar otro plan.

Detenerse al concluir la Fase 04.

No iniciar la Fase 05 sin autorización explícita.

### Referenced Prompt 04 (verbatim)

# Nexo Comercial — Fase 04: WhatsApp Event Processing Multi-Tenant

## 1. Rol

Actúa como arquitecto de software senior y desarrollador especializado en:

- PostgreSQL y Prisma.
- TypeScript y Node.js.
- WhatsApp Business Cloud API.
- Sistemas orientados a eventos.
- Procesamiento asíncrono.
- Concurrencia.
- Idempotencia.
- Inbox y transactional outbox.
- Google Cloud Pub/Sub.
- WebSocket.
- Seguridad multi-tenant.
- Refactorización de sistemas existentes.

Trabaja directamente sobre Nexo Comercial.

La prioridad es preservar el comportamiento y las garantías de WhatsApp mientras se incorpora aislamiento empresarial extremo a extremo.

## 2. Contexto aprobado

Las fases 00, 01, 02 y 03 cuentan con GO técnico.

La Fase 03 incorporó diez tablas SaaS con RLS forzada y claves compuestas.

Se encuentran implementados:

- Identidad global.
- Tenants y membresías.
- RBAC.
- Branding.
- Planes y límites.
- Contactos y etiquetas.
- Integraciones WhatsApp.
- Cuentas WABA.
- Múltiples líneas por tenant.
- Credenciales cifradas.
- Conversaciones aisladas.
- Mensajes aislados.
- Tickets aislados.
- Metadatos.
- Asignaciones.
- Estados de lectura.
- Metadatos de adjuntos.
- Bandeja empresarial de consulta.

Resultados de Fase 03:

- 1732 pruebas backend superadas.
- 665 pruebas frontend superadas.
- Cuatro controles estructurales.
- 75 pruebas PostgreSQL legacy con Pub/Sub emulado.
- 30 pruebas HTTP SaaS.
- Prisma satisfactorio.
- Migraciones desde cero satisfactorias.
- Upgrade poblado satisfactorio.
- Tipado, lint y builds satisfactorios.
- Revisión independiente sin hallazgos HIGH o CRITICAL en el alcance habilitado.

El resolver de webhooks continúa sin montar.

No existen actualmente envíos, recepción, descarga multimedia ni workers SaaS activos.

Meta real no se ha validado.

Daybreak no se ha ejecutado por restricciones de acceso.

La revisión nativa anterior no generó recibo por las restricciones de escritura del directorio Git.

## 3. Preparación del repositorio

Verificar:

- AGENTS.md.
- Rama activa.
- Estado de Git.
- Checkpoint saas-phase-03-validated.
- SHA efectivo del checkpoint.
- Rama feature/whatsapp-event-processing.
- Diez cambios locales preexistentes.

No comenzar la implementación si el checkpoint no contiene el código validado de Fase 03.

Preservar las migraciones legacy y SaaS previamente validadas.

No sobrescribir ni incorporar modificaciones locales ajenas al alcance.

No realizar commits ni push.

## 4. Documentación obligatoria

Consultar:

docs/multi-tenant-refactor/

- README.md
- AUDIT_REPORT.md
- 04-whatsapp/CURRENT_ARCHITECTURE.md
- 04-whatsapp/PRESERVATION_MATRIX.md
- 04-whatsapp/TENANT_ISOLATION_DESIGN.md
- 04-whatsapp/EVENT_PROCESSING.md
- 04-whatsapp/WEBHOOK_ROUTING.md
- 04-whatsapp/CONCURRENCY_ANALYSIS.md
- 05-security/CROSS_TENANT_RISKS.md
- 06-testing/WHATSAPP_REGRESSION_TESTS.md
- 08-phase-01/PHASE_01_REPORT.md
- 08-phase-01/SECURITY_REMEDIATION_REPORT.md
- 09-phase-02/PHASE_02_REPORT.md
- 09-phase-02/WEBHOOK_CONTEXT_RESOLUTION.md
- 09-phase-02/CREDENTIALS_SECURITY.md
- 10-phase-03/PHASE_03_REPORT.md
- 10-phase-03/PHASE_04_DEPENDENCIES.md
- 10-phase-03/API_CONTRACTS.md
- 10-phase-03/CANONICALIZATION_AND_METADATA.md
- 10-phase-03/MESSAGE_ISOLATION.md
- 10-phase-03/TICKET_AND_ASSIGNMENT_ISOLATION.md
- 10-phase-03/ATTACHMENT_SECURITY.md
- 10-phase-03/SECURITY_VALIDATION.md

Resolver los nombres efectivos cuando existan diferencias.

Utilizar los contratos documentados de Fase 03 como punto de partida obligatorio.

No repetir la auditoría completa de Fase 00.

## 5. Objetivo

Implementar la infraestructura operativa de mensajería humana de WhatsApp con aislamiento por tenant y línea.

La fase debe entregar:

- Recepción segura de webhooks.
- Resolución de tenant y línea.
- Inbox durable.
- Deduplicación.
- Batching aislado.
- Claims y leases aislados.
- Procesamiento concurrente.
- Orquestación de conversaciones.
- Persistencia de mensajes.
- Outbox.
- Envío mediante adaptador de proveedor.
- Estados de entrega.
- Procesamiento multimedia.
- Eventos en tiempo real.
- WebSocket autorizado.
- Bandeja de atención humana.
- Asignaciones operativas seguras.
- Pruebas extremo a extremo.

La implementación deberá funcionar con proveedores simulados en entornos aislados.

No habilitar tráfico real con Meta ni desplegar en producción.

## 6. Principios de preservación

No reconstruir WhatsApp desde cero.

Preservar y reutilizar cuando sea seguro:

- Conversaciones canónicas.
- Historial por línea.
- UUID de conversaciones.
- Tickets activos únicos.
- ConversationMeta.
- FSM.
- Optimistic locking.
- Locks y leases.
- Versionado.
- Handoff.
- Bot kill-switch.
- Idempotencia.
- Reintentos.
- Ordenamiento.
- Procesamiento por lotes.
- Transactional outbox.
- Contratos de eventos.
- Infraestructura Pub/Sub.
- Componentes frontend.
- Mecanismos de almacenamiento.

Si existen estructuras SaaS y legacy separadas, documentar la estrategia de reutilización y convergencia.

No duplicar innecesariamente motores de procesamiento ni reglas de dominio.

No introducir regresiones en el perfil legacy.

## 7. Etapa 4.1 — Contratos e inventario

Inspeccionar los modelos, servicios, repositorios, workers, consumidores, productores y pruebas de:

- InboxEvent.
- BatchWindow.
- BatchWindowClaim.
- OutboxEvent.
- RealtimeOutboxEvent.
- WebhookEventLog.
- MessageStatus.
- Attachment.
- Conversation.
- ConversationMeta.
- Ticket.
- Assignment.
- CommunicationLine.
- Pub/Sub.
- WebSocket.

Identificar todas las operaciones que actualmente utilizan únicamente el teléfono para:

- Agrupación.
- Búsqueda.
- Deduplicación.
- Reintentos.
- Bloqueos.
- Claims.
- Generaciones.
- Despacho.

Documentar cómo se propagará el contexto empresarial desde el ingreso hasta la persistencia y publicación final.

Definir contratos explícitos que permitan integrar campañas y agentes IA posteriormente sin crear rutas paralelas inseguras.

## 8. Etapa 4.2 — Webhooks e Inbox

Integrar el resolver seguro desarrollado en Fase 02 dentro de un flujo controlado de pruebas.

Garantizar:

- Validación de firma sobre el cuerpo original.
- Identificación inequívoca de la aplicación Meta.
- Resolución de WABA.
- Resolución de línea.
- Resolución del tenant propietario.
- Estado de integración.
- Estado de línea.
- Disponibilidad técnica.
- Validación de consistencia entre identificadores.
- Rechazo de asociaciones ambiguas.

No confiar en tenant_id recibido desde el proveedor.

No seleccionar credenciales de manera arbitraria ante eventos ambiguos.

Procesar correctamente payloads con múltiples entradas y líneas.

Validar la autenticidad antes de realizar operaciones empresariales.

Separar los eventos por contexto autorizado.

Implementar persistencia durable de eventos antes de confirmar su aceptación cuando corresponda al contrato del proveedor.

Garantizar que un fallo de publicación posterior no pierda eventos previamente aceptados.

Mantener deduplicación y recuperación después de interrupciones.

No registrar payloads sensibles o secretos indiscriminadamente.

El montaje del resolver deberá estar condicionado por disponibilidad técnica y configuración segura.

Mantener deshabilitado el ingreso real de Meta en configuraciones predeterminadas.

## 9. Etapa 4.3 — Batching y Claims

Corregir el alcance compartido por teléfono identificado en Fase 00.

La identidad lógica de una ventana de procesamiento debe contemplar:

tenantId + communicationLineId + normalizedPhone.

La identidad lógica de un claim deberá contemplar también batchGeneration.

Adaptar las estructuras reales sin perder garantías existentes.

Preservar:

- Duración de ventanas.
- Ordenamiento de mensajes.
- Generaciones.
- Drain boundaries.
- Claim tokens.
- Leases.
- Renovación de leases.
- Recuperación de claims abandonados.
- Reintentos.
- Backoff.
- Límites de concurrencia.
- Deduplicación.

Garantizar que un mismo teléfono pueda participar simultáneamente en distintas líneas de distintos tenants.

No permitir que un worker procese eventos de otro alcance.

Evitar starvation, deadlocks y procesamiento duplicado.

Los workers deben recuperar contexto desde información persistida y confiable.

No confiar únicamente en tenantId incluido en un mensaje de Pub/Sub.

Validar la pertenencia del trabajo al tenant, línea y recurso correspondiente.

Probar expiración de leases, recuperación tras caída de workers y procesamiento concurrente mediante PostgreSQL real.

## 10. Etapa 4.4 — Conversation Orchestration

Integrar Inbox y batching con los contratos de persistencia implementados en Fase 03.

El procesamiento debe:

1. Resolver el contacto dentro del tenant.
2. Resolver la línea autorizada.
3. Obtener o crear la conversación canónica correspondiente.
4. Preservar el UUID al reabrir cuando así lo establezca el comportamiento existente.
5. Mantener el historial independiente.
6. Resolver el ticket correspondiente.
7. Persistir los mensajes.
8. Actualizar metadatos y versiones.
9. Generar eventos posteriores de forma durable.

Garantizar atomicidad en las operaciones que deban completarse conjuntamente.

No permitir que una conversación se vincule a otra línea por error de procesamiento.

Preservar los triggers, restricciones y reglas de canonicalización.

Mantener el comportamiento legacy.

No activar agentes IA SaaS durante esta fase.

Los mensajes recibidos deberán quedar disponibles para atención humana en el entorno de pruebas autorizado.

No invocar proveedores de IA.

No modificar arbitrariamente los defaults de botEnabled, attendanceMode o FSM sin analizar sus consecuencias.

Definir cómo se bloquea el procesamiento automático no disponible sin perder mensajes.

## 11. Etapa 4.5 — Outbox y envío

Implementar o adaptar la infraestructura de despacho de mensajes SaaS.

Toda solicitud de envío debe validar:

- Identidad autenticada.
- Tenant.
- Membresía activa.
- Permisos efectivos.
- Acceso a la línea.
- Estado de la línea.
- Estado de integración.
- Conversación.
- Ticket cuando corresponda.
- Disponibilidad operativa.
- Restricciones del proveedor.

Preservar el vínculo entre mensaje, conversación, línea y credenciales utilizadas.

Nunca resolver la línea de envío únicamente por el teléfono del destinatario.

Garantizar persistencia transaccional del mensaje y del trabajo de despacho cuando corresponda.

Implementar:

- Idempotencia de solicitudes.
- Estados de despacho.
- Claims de workers.
- Reintentos.
- Backoff.
- Recuperación de trabajos.
- Errores permanentes.
- Errores transitorios.
- Cancelación o bloqueo de envíos pendientes cuando corresponda.
- Auditoría.

Diseñar explícitamente el manejo de resultados ambiguos del proveedor.

Por ejemplo, si el proveedor acepta un mensaje pero la conexión falla antes de recibir la confirmación, no asumir automáticamente que puede reenviarse sin riesgo de duplicación.

No afirmar entrega exactamente una vez si el proveedor y la infraestructura no ofrecen esa garantía extremo a extremo.

Documentar las garantías reales, las estrategias de reconciliación y los límites de reintentos.

Verificar las reglas vigentes de ventanas de atención y plantillas mediante documentación oficial cuando sean necesarias.

No modificar el módulo de campañas.

No habilitar credenciales reales de Meta.

Utilizar un adaptador simulado.

## 12. Etapa 4.6 — Recibos y estados

Corregir la pérdida del identificador de línea durante el parseo de recibos detectada en la auditoría inicial.

Preservar el contexto:

- Tenant.
- Integración.
- WABA.
- Línea.
- Identificador externo del mensaje.
- Estado.
- Timestamp.
- Identificador de evento cuando exista.

Garantizar que los recibos actualicen exclusivamente el mensaje correspondiente.

Contemplar:

- Estados duplicados.
- Estados fuera de orden.
- Eventos tardíos.
- Mensajes desconocidos.
- Líneas incorrectas.
- Integraciones incorrectas.
- Identificadores externos ambiguos.
- Estados de error.
- Reintentos.

No permitir regresiones incorrectas de estado.

Preservar el comportamiento de los estados existentes.

Los recibos de campañas deberán continuar separados o bloqueados para SaaS hasta la fase correspondiente.

## 13. Procesamiento multimedia

Integrar los contratos de adjuntos de Fase 03 con el procesamiento asíncrono de archivos.

Garantizar:

- Resolución de credenciales de la línea correcta.
- Pertenencia empresarial del adjunto.
- Pertenencia a conversación y mensaje.
- Namespace de almacenamiento.
- Validación de MIME.
- Límites de tamaño.
- Verificación de integridad cuando corresponda.
- Reintentos.
- Procesamiento idempotente.
- Estados de disponibilidad.
- URLs autorizadas.
- Acceso restringido.
- Ausencia de secretos en respuestas o logs.

No utilizar URLs arbitrarias proporcionadas por eventos sin validación.

Prevenir solicitudes a destinos no autorizados y exposición de credenciales.

Utilizar almacenamiento aislado o simulado.

No descargar archivos reales desde Meta durante esta fase.

## 14. Etapa 4.7 — Realtime Outbox y WebSocket

Eliminar en el perfil SaaS la dependencia de emisiones administrativas globales para transportar información de conversaciones.

Preservar el comportamiento legacy.

Diseñar eventos con contexto explícito:

- Tenant.
- Línea.
- Conversación.
- Tipo de evento.
- Identificador.
- Versión.
- Payload mínimo necesario.

Implementar salas o mecanismos equivalentes:

tenant:{tenantId}

tenant:{tenantId}:line:{lineId}

tenant:{tenantId}:conversation:{conversationId}

No considerar una sala como mecanismo suficiente de autorización.

Validar membresía, permisos y acceso a línea antes de incorporar una conexión.

Las emisiones con contenido privado de conversaciones deben dirigirse exclusivamente a destinatarios autorizados.

No publicar mensajes privados en una sala empresarial general si no todos sus miembros están autorizados para consultarlos.

Garantizar:

- Autenticación de conexión.
- Selección segura de tenant.
- Autorización de suscripción.
- Cambio de empresa.
- Cambio de línea.
- Reconexión.
- Revocación de membresías.
- Revocación de permisos.
- Revocación de acceso a líneas.
- Expiración de sesión.
- Logout.
- Invalidación de suscripciones.
- Ausencia de restauración por respuestas tardías.

Definir el mecanismo y plazo efectivo de invalidación en conexiones distribuidas.

Probar la revocación frente a emisiones concurrentes.

No depender exclusivamente de verificaciones realizadas al establecer inicialmente la conexión.

Integrar el transactional outbox de tiempo real para evitar publicaciones prematuras antes de confirmar una transacción.

Preservar versionado y deduplicación.

## 15. Etapa 4.8 — Asignaciones operativas

Resolver el riesgo identificado durante Fase 03:

Una asignación puede competir con la revocación de permisos del destinatario.

Implementar coordinación transaccional entre:

- Creación de asignaciones.
- Transferencias.
- Revocación de membresías.
- Suspensión de miembros.
- Revocación de roles.
- Modificación de permisos.
- Revocación de acceso a líneas.

Identificar los puntos reales capaces de modificar la autorización.

No asumir que una validación adicional sin coordinación elimina una condición TOCTOU.

Reutilizar las garantías de concurrencia desarrolladas para las invitaciones de Fase 01 cuando sean aplicables.

Documentar el punto de serialización.

Verificar que:

- Una revocación confirmada antes del punto de serialización impida la asignación.
- Una asignación existente no conceda acceso después de perder permisos.
- Los mensajes pendientes respeten la política de autorización definida para su despacho.
- Los usuarios revocados no puedan enviar ni recibir información por WebSocket.
- Los historiales de asignación se preserven correctamente.

Utilizar PostgreSQL real y concurrencia controlada.

## 16. Frontend de atención humana

Reutilizar la bandeja de conversaciones implementada en Fase 03.

Integrar:

- Recepción de eventos.
- Actualización de conversaciones.
- Actualización de mensajes.
- Conteos.
- Estado de lectura.
- Tickets.
- Asignaciones.
- Composición de mensajes.
- Estados de despacho.
- Estados de entrega.
- Adjuntos autorizados.
- Errores de envío.

Preservar:

- Selector de empresa.
- Selector de línea.
- Branding.
- Permisos.
- Caché aislada.
- Identidad de sesión.
- Protección ante respuestas tardías.

Garantizar que un cambio de empresa o línea no provoque envíos utilizando el contexto anterior.

Deshabilitar las acciones operativas cuando el módulo, la línea o el entorno no estén habilitados.

La interfaz debe distinguir claramente entre:

- Línea configurada.
- Línea autorizada.
- Modo de simulación.
- Disponibilidad operativa.
- Fallo de integración.

No presentar mensajes simulados como enviados realmente a Meta.

No activar funcionalidades de campañas o IA.

## 17. Disponibilidad técnica y activación

Diseñar controles separados para:

- Administración de integraciones.
- Consulta de conversaciones.
- Recepción.
- Envío.
- Workers.
- Multimedia.
- Tiempo real.
- Campañas.
- Agentes IA.

No utilizar únicamente isActive de la línea como autorización para iniciar mensajería.

Los mecanismos operativos deben permanecer deshabilitados por defecto fuera de los entornos explícitamente autorizados.

Contemplar controles independientes para la operación global y la habilitación por tenant o integración.

Preservar los límites y permisos del plan.

Preparar una estrategia de activación gradual que permita:

- Habilitación controlada.
- Desactivación inmediata de nuevos trabajos.
- Tratamiento seguro de trabajos pendientes.
- Monitoreo.
- Recuperación.
- Rollback operativo.

No ejecutar una activación real durante esta fase.

## 18. Seguridad heredada

Preservar:

- H1 contenido.
- H2 corregido.
- H3 corregido.
- H4 corregido.
- RLS.
- Aislamiento del pool.
- Identidad global.
- RBAC.
- Membresías.
- Branding.
- Contactos.
- Cuotas.
- Credenciales cifradas.
- Propiedad inequívoca de WABA y líneas.
- Autorización del historial.
- Integridad de conversaciones y mensajes.

No modificar la arquitectura de autenticación sin necesidad demostrada.

Mantener deshabilitado el registro global inseguro.

No intentar eludir las restricciones de Daybreak.

## 19. Migraciones

Crear únicamente migraciones SaaS incrementales necesarias.

No modificar las 60 migraciones legacy ni las migraciones SaaS previamente validadas.

Evaluar las entidades requeridas para:

- Inbox.
- Batch windows.
- Batch claims.
- Outbox.
- Realtime outbox.
- Webhook logs.
- Procesamiento multimedia.

No duplicar estructuras innecesariamente.

Incorporar claves foráneas compuestas, RLS, índices y restricciones según corresponda.

Verificar:

- Instalación desde cero.
- Upgrade desde Fase 03 con datos.
- Integridad de datos existentes.
- Índices.
- Triggers.
- Funciones.
- Privilegios.
- RLS forzada.
- Comportamiento restrictivo sin contexto.

No realizar operaciones destructivas ni acceder a producción.

## 20. Matriz obligatoria de pruebas

Crear escenarios con dos tenants, dos líneas por tenant y el mismo teléfono de contacto en las cuatro líneas.

Verificar:

1. Webhook válido.
2. Webhook con firma inválida.
3. Webhook de integración desconocida.
4. Webhook con múltiples líneas.
5. Identificación correcta del tenant.
6. Identificación correcta de WABA.
7. Eventos duplicados.
8. Persistencia durable antes de confirmar recepción.
9. Fallo después de persistir un evento.
10. Ventanas de batching independientes.
11. Claims independientes.
12. Generaciones independientes.
13. Concurrencia sobre el mismo teléfono.
14. Expiración de leases.
15. Recuperación tras caída de worker.
16. Reintentos independientes.
17. Ordenamiento de mensajes.
18. Canonicalización concurrente.
19. Tickets activos únicos.
20. Integridad de metadatos.
21. Envíos por la línea correcta.
22. Idempotencia de solicitudes de envío.
23. Fallos transitorios del proveedor.
24. Fallos permanentes del proveedor.
25. Resultados ambiguos del proveedor.
26. Recibos duplicados.
27. Recibos fuera de orden.
28. Recibos de otra línea.
29. Recibos de otro tenant.
30. Adjuntos con credenciales correctas.
31. Adjuntos de otro tenant.
32. Acceso no autorizado a archivos.
33. Suscripciones WebSocket.
34. Publicaciones restringidas por línea.
35. Cambio de tenant.
36. Cambio de línea.
37. Reconexión.
38. Revocación de acceso durante una suscripción.
39. Logout con conexiones activas.
40. Revocación concurrente con asignaciones.
41. Revocación concurrente con solicitudes de envío.
42. Desactivación de líneas.
43. Trabajos pendientes de líneas desactivadas.
44. Ausencia de contexto empresarial.
45. RLS con rol runtime.
46. Aislamiento del pool.
47. Ausencia de ejecución real de campañas.
48. Ausencia de ejecución de agentes IA.
49. Conservación de H1, H2, H3 y H4.
50. Conservación de las regresiones legacy.

Utilizar PostgreSQL real, Pub/Sub emulado, proveedor Meta simulado y pruebas deterministas de concurrencia cuando sea posible.

No sustituir garantías transaccionales por mocks.

## 21. Validación completa

Ejecutar:

- Prisma validate.
- Generación de ambos clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- Tipado.
- Lint.
- Ambos builds.
- Pruebas completas de backend.
- Pruebas completas de frontend.
- Controles estructurales.
- Pruebas PostgreSQL legacy.
- Pruebas HTTP SaaS.
- Pub/Sub emulado.
- Pruebas específicas de concurrencia.
- Pruebas de workers.
- Pruebas de idempotencia.
- Pruebas de webhooks.
- Pruebas de WebSocket.
- Pruebas de multimedia.
- Pruebas extremo a extremo con Meta simulado.
- RLS con rol runtime.
- Aislamiento del pool.

Comparar con la línea base de Fase 03.

No ocultar regresiones mediante cambios arbitrarios de pruebas, configuración o timeouts.

## 22. Revisión adversarial

Realizar una revisión independiente de solo lectura sobre los cambios.

Buscar específicamente:

- Fugas entre tenants.
- Fugas entre líneas.
- Confused deputy en workers.
- Manipulación de contexto en eventos.
- Bypass de autorización.
- Fallos TOCTOU.
- Deadlocks.
- Claims duplicados.
- Reutilización de leases expirados.
- Pérdida de eventos.
- Duplicación de mensajes.
- Recibos asociados incorrectamente.
- Filtración de credenciales.
- SSRF en multimedia.
- Publicaciones WebSocket globales.
- Suscripciones que sobreviven a revocaciones.
- Rutas alternativas hacia campañas o IA.
- Regresiones legacy.

Resolver hallazgos HIGH y CRITICAL dentro del alcance habilitado.

No declarar realizado un escaneo ni generado un recibo si no existe evidencia.

No modificar permisos de herramientas para eludir restricciones de acceso.

## 23. Entregables

Crear dentro de:

docs/multi-tenant-refactor/11-phase-04/

- IMPLEMENTATION_LOG.md
- EVENT_PROCESSING_ARCHITECTURE.md
- DATABASE_CHANGES.md
- WEBHOOK_INGESTION.md
- INBOX_AND_DEDUPLICATION.md
- BATCHING_AND_CLAIMS.md
- CONVERSATION_ORCHESTRATION.md
- OUTBOX_AND_DISPATCH.md
- DELIVERY_RECEIPTS.md
- MEDIA_PROCESSING.md
- REALTIME_AND_WEBSOCKET.md
- ASSIGNMENT_CONCURRENCY.md
- FRONTEND_IMPLEMENTATION.md
- OPERATIONAL_FEATURE_GATES.md
- API_CONTRACTS.md
- MIGRATION_VALIDATION.md
- TEST_RESULTS.md
- SECURITY_VALIDATION.md
- LEGACY_COMPATIBILITY.md
- PHASE_05_DEPENDENCIES.md
- PHASE_06_DEPENDENCIES.md
- REMAINING_RISKS.md
- CONTROLLED_ACTIVATION_PLAN.md
- PHASE_04_REPORT.md

Referenciar archivos, funciones, migraciones y pruebas reales.

Documentar los contratos que deberán utilizar posteriormente campañas y agentes IA.

Actualizar el roadmap.

Evitar duplicar documentación innecesariamente.

## 24. Criterios de aceptación

La Fase 04 podrá recomendar GO técnico para Fase 05 cuando:

- Los eventos se procesen dentro del contexto correcto.
- El batching esté aislado por tenant y línea.
- Los claims y leases sean independientes.
- La deduplicación funcione.
- Los mensajes se persistan correctamente.
- Los tickets mantengan sus garantías.
- Los envíos simulados utilicen la línea correcta.
- Los recibos conserven el contexto.
- Los adjuntos estén aislados.
- WebSocket respete permisos vigentes.
- Las revocaciones de acceso sean efectivas.
- Las asignaciones sean seguras ante concurrencia.
- Las pruebas extremo a extremo sean satisfactorias.
- RLS y el pool permanezcan seguros.
- El perfil legacy conserve su comportamiento.
- No existan hallazgos HIGH o CRITICAL pendientes en el alcance habilitado.
- Campañas SaaS permanezcan bloqueadas.
- Agentes IA SaaS permanezcan bloqueados.
- El tráfico real de Meta permanezca deshabilitado.

Distinguir expresamente GO de desarrollo de GO de producción.

La validación mediante mocks no constituye certificación de la integración real con Meta.

## 25. Restricciones

- No iniciar Fase 05.
- No migrar campañas.
- No migrar agentes IA.
- No activar proveedores de IA.
- No enviar mensajes reales.
- No descargar archivos reales de Meta.
- No conectar credenciales productivas.
- No desplegar.
- No acceder a producción.
- No eliminar funcionalidades legacy.
- No debilitar RLS.
- No modificar migraciones validadas.
- No exponer secretos.
- No realizar commits ni push.
- Preservar los diez cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 26. Instrucción final

Implementar incrementalmente las etapas 4.1 a 4.9.

No limitarse a generar otro plan.

Inspeccionar, implementar, probar, revisar y documentar.

Continuar automáticamente entre etapas si los cambios permanecen dentro del alcance autorizado.

Detenerse si existe:

- Una incompatibilidad que comprometa las garantías de WhatsApp.
- Una vulnerabilidad HIGH o CRITICAL que no pueda resolverse dentro del alcance.
- Una modificación arquitectónica sustancial no aprobada.
- Una ampliación del alcance.
- Una necesidad de acceder a servicios productivos.
- Una operación destructiva.

Al finalizar, presentar:

1. Estado de Fase 04.
2. Arquitectura efectiva de procesamiento.
3. Tablas y migraciones.
4. Webhooks e Inbox.
5. Batching y claims.
6. Orquestación.
7. Outbox y despacho.
8. Recibos.
9. Multimedia.
10. WebSocket.
11. Asignaciones y revocaciones.
12. Frontend.
13. Controles de disponibilidad.
14. Resultados de pruebas.
15. Revisión de seguridad.
16. Regresiones legacy.
17. Riesgos residuales.
18. Dependencias de Fase 05 y Fase 06.
19. Estado de Git.
20. Recomendación GO o NO-GO.

Detenerse al concluir Fase 04.

No iniciar Fase 05 sin autorización explícita.

### L2 — Preflight

- Existing tag, target branch and HEAD resolve to the same 30-file checkpoint; the local branch switch was verified with SHA-256 for all ten unrelated files and an unchanged staging area.
- The existing implementation roadmap is one of the protected files. Preserve it byte for byte; add Phase 04 roadmap updates as a separate supplement in the authorized documentation directory.

- Read-only explorer confirmed boundaries; inventory is in the Phase 04 architecture document. Stage 4.2 ingress RED (missing adapter) and GREEN (20 signed ingress and resolver Jest tests, backend typecheck) ran in the cached no-network backend image. Inbox persistence is pending at this transition.

- Stage 4.2: added SQL migration 07; confirmed Inbox RED on missing relation/entrypoint and GREEN via two role-backed PostgreSQL checks.
- Stage 4.3: added SQL migration 08; confirmed RED on missing windows and GREEN via four-line independent claims, predecessor blocking, expiration and renewal-fencing. Both migrations upgraded a disposable cluster with Phase 03 migrations, catalogue, fixtures and received events.

- Stage 4.4 isolated reproduction found the CRM contact trigger required a real human actor. Migrator-only templates were not reused as runtime authority; a narrowly fenced Inbox-based contact creation preserves quotas and separately audits machine provenance. Exact migrations 00–09 and four targeted PostgreSQL tests passed after correction.
- Stage 4.5 database RED/GREEN covers fallback to unknown without resend, conflict on reuse of a key for a different body, and rejects a different line. HTTP and provider runner still need integration coverage.

### L3 — Resume and candidate verification

- Recreated the disposable PostgreSQL and Pub/Sub containers from the same cached images; tagged reference and branch stayed at d0b88d1a. Phase 04 changes are unstaged/untracked; all 10 unrelated paths kept their byte hashes through the resumed checks.
- Frontend 666 Vitest and 4 structural tests (zero skipped), typecheck, lint and build passed. An initial frontend repeat had one unrelated TeamView test failure; sequential repetitions passed with no test changes.
- Legacy 60 migrations and 75 real PostgreSQL tests with Pub/Sub passed. SaaS fresh deploy 14 migrations and populated upgrade 7+7 applied; frozen candidate typechecks and generation passed, and migrate diff was clean. Backend lint has the 14 baseline warnings and no errors.
- Full integration discovered an incompatible duplicate Google Auth type in the SDK and invalid Prisma inferred reverse-cardinality metadata. A loopback-only HTTP transport avoids ADC entirely; restored base Prisma relationships and validated only additive models without migration drift.
- Judgment Day immutable review target: f7934cb40e306012f30808b71bdb55ac69a51e50dd9951aa2e94cef3b8f2bdae. Two blind reviewers inspecting the simulation change.

### L4 — Final checks and review decision

- Passed: backend 1748, frontend 666, structures 4, PostgreSQL legacy 75, SaaS 46, no skips; typechecks, lint, builds, both Prisma validators/clients, zero-drift comparison and fresh/populated migrations. The final default-suite retry fixed only media SQL mock assertions. Verified branch and all ten protected hashes; no staging, commit or push.
- Both blind judges corroborated HIGH JD-01: one provider that doesn't settle prevents the entire worker loop, the reaper and shutdown from making progress. Two suspect HIGHs and five unique warnings were recorded separately. No corrections pre-authorized for this review round; wait for the confirmed scoped correction decision, then run regression and scoped re-judgment. No Daybreak or native receipt. NO-GO for Phase 05.

- Independent verifier corroborated protected files, no-context RLS and narrow scoped function grants; timing parity, distinct retry exhaustion, live line-list behavior and specific broker/revocation proofs remain open. Reports were updated after the review freeze; they do not change the operational source under review.

### L5 — Scoped round-one correction

User: “si adelante”

- Authorized in reply to limiting the provider wait, isolating workers and verifying JD-01. Apply only the confirmed finding through the dedicated Judgment Day fix actor; no unrelated dispositions or Phase 05 work.

### L6 — Resume and verify the authorized correction

User: “Retoma y termina la tarea desde donde quedo”

- Risk: item 4 (asynchronous scheduling and fenced finalization). Provider attempts time out at five seconds, are recorded as `unknown` once under the original token, and never resend on this outcome. Background stages run independently; the manual pass retains its ordered waits. Restoring the three pre-fix files and removing the new dispatch unit test rolls back this specific correction without reverting Phase 04 work.
- Round-one scoped delta manifest: f6f5abdecaf8324ddf37a5300d2afde52543824c90fdbacabe4c6ffd02c60f1a. Repeated the actual occupied-lease/timeout proof in fresh PostgreSQL: 46 SaaS passed. Independent read-only verification observed one attempt, lease released, no external ID and no `sent` receipt.
- Both judges observed bounded provider wait and background worker isolation. Recorded causality/severity disagreement about an unrelated stalled DB drain versus the earlier direct wait on an active database-owning promise; no second correction or change outside the authorized JD-01 record. Keep original suspect findings and outstanding phase-wide acceptance requirements open.

- Exact post-correction verification: 1,757 backend tests in 182 suites and 46 SaaS tests in seven suites, zero skips. Source and test TypeScript, lint (14 baseline warnings, zero errors), and build passed. Four-file source/test manifest dcd5f11055ce32a56181227107d87e50f57e0f0beefa8b8a143f22f1126e8c48 matched the worktree. The branch and tag still point to d0b88d1a; all ten protected path hashes are unchanged. No SQL changes, staging, commits, push, real Meta, or Phase 05. JD-01 is finished; Phase 04 remains open on the previously recorded separate conditions.
