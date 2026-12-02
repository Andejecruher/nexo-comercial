# Nexo Comercial — WhatsApp Foundation (Fase 02)
Rama: `feature/whatsapp-multi-tenant`; base: `saas-phase-01-validated-v2` (`2fc52dd`). Entrega local, sin commits ni publicación.
Entrega: ask-on-risk; estimación >400 líneas propias; Jest, Vitest, PostgreSQL 16 desechable.

## Specs

### S1 — Análisis focalizado

Inspeccionar la implementación actual de:

- CommunicationLine.
- Servicios y repositorios de líneas.
- Configuración de Meta.
- Resolución de credenciales.
- Gestión de aplicaciones Meta.
- Gestión de WABA.
- Webhooks.
- Validación de firmas.
- Envío de mensajes.
- Descarga multimedia.
- Plantillas.
- Campañas.
- Agentes IA.
- Dependencias de Conversation y ConversationMeta.
- Configuración frontend de líneas.
- Workers.
- Perfiles de ejecución.
- Seeders.
- Pruebas.

Identificar las dependencias reales y los contratos que deben preservarse.

Determinar cómo se relacionan las tablas legacy con las 24 tablas incorporadas por el núcleo SaaS.

Evaluar si corresponde extender CommunicationLine, utilizar una entidad SaaS equivalente o establecer una estrategia de compatibilidad explícita.

Evitar duplicar servicios y estructuras sin justificación.

Documentar las decisiones antes de modificar los modelos.

### S2 — Propiedad y migraciones

Diseñar e implementar el aislamiento de líneas por tenant.

Cada línea debe:

- Pertenecer a una empresa inequívoca.
- Conservar un identificador estable.
- Identificar su canal.
- Identificar su proveedor.
- Mantener nombre visible.
- Mantener estado.
- Identificar la integración correspondiente.
- Identificar su WABA.
- Identificar el phone_number_id.
- Mantener configuración operativa.
- Contemplar línea predeterminada.
- Preservar compatibilidad con agentes IA cuando corresponda.

Garantizar:

- Múltiples líneas por tenant.
- Unicidad adecuada de identificadores externos.
- Prevención de asignación simultánea de una misma línea de Meta a empresas diferentes.
- Una sola línea predeterminada activa por tenant y canal, si esta regla corresponde al comportamiento existente.
- Relaciones empresariales protegidas mediante claves compuestas.
- RLS.
- Índices orientados a consultas reales.
- Políticas de eliminación y desactivación explícitas.

No permitir que una línea con dependencias operativas cambie arbitrariamente de tenant.

No realizar eliminaciones en cascada que puedan destruir conversaciones, mensajes o campañas.

Evaluar la creación de:

- whatsapp_business_accounts
- whatsapp_integrations
- communication_line_members

Crear estas entidades únicamente si aportan responsabilidades independientes y verificables.

Crear únicamente las migraciones SaaS necesarias.

No modificar las 60 migraciones legacy.

Preservar las cinco migraciones SaaS verificadas.

Documentar:

- Tablas nuevas.
- Tablas modificadas.
- Campos.
- Relaciones.
- Restricciones.
- Índices.
- Políticas RLS.
- Privilegios.
- Compatibilidad.
- Estrategia de aprovisionamiento.

Validar todas las migraciones desde una base vacía y aislada.

No aplicar migraciones sobre ambientes productivos o compartidos.

### S3 — Credenciales

Auditar cómo se almacenan y utilizan actualmente:

- WhatsApp access tokens.
- App secrets.
- App IDs.
- WABA IDs.
- Phone number IDs.
- Verify tokens.
- Metadatos de integración.

Diseñar una separación adecuada entre configuración pública y secretos.

Reutilizar el sistema de gestión de secretos existente si proporciona garantías suficientes.

Garantizar que:

- Los secretos no aparecen en respuestas HTTP.
- Los secretos no aparecen en logs.
- Los secretos no se almacenan en texto plano sin protección justificada.
- Los secretos no se exponen al frontend.
- La aplicación solamente obtiene las credenciales necesarias.
- Una empresa no puede consultar o modificar credenciales ajenas.
- Las credenciales pueden rotarse.
- Las operaciones administrativas quedan auditadas.
- Las claves de cifrado no se almacenan junto con los secretos cifrados sin una separación adecuada.

No introducir infraestructura externa nueva si existe una solución local segura y suficiente.

No utilizar credenciales reales en pruebas.

### S4 — Autorización y cuotas

Integrar las líneas con el núcleo SaaS existente.

Validar:

- Identidad global.
- Empresa activa.
- Membresía.
- Roles.
- Permisos.
- Suscripción.
- Módulo contratado.
- Disponibilidad técnica.
- Límites del plan.

Evaluar la necesidad de permisos específicos por línea.

Reutilizar mecanismos existentes de departamentos y asignaciones cuando sean adecuados.

Si es necesario, implementar communication_line_members o su equivalente.

Garantizar que las operaciones de administración, consulta y acceso operativo tengan permisos diferenciados.

Implementar los límites configurables de líneas por tenant.

Las creaciones concurrentes no deben permitir exceder el límite contratado.

No resolver la autorización exclusivamente mediante filtros frontend.

### S5 — Resolución de webhooks

Implementar o preparar un resolver explícito de contexto de WhatsApp.

Debe poder determinar:

- Identidad de la integración.
- Aplicación Meta correspondiente.
- WABA.
- Línea receptora.
- Tenant propietario.
- Estado de integración.
- Disponibilidad operativa.

La información del payload solo puede utilizarse inicialmente como candidato no confiable para localizar la configuración necesaria para verificar la firma.

Validar la firma sobre el cuerpo original de la petición antes de ejecutar operaciones empresariales.

No confiar en identificadores de tenant enviados por el webhook.

Contemplar:

- Eventos con múltiples entradas.
- Eventos de distintas líneas.
- Estados de mensajes.
- Eventos de plantillas.
- Integraciones desconocidas.
- Líneas desactivadas.
- Firmas inválidas.
- WABA incorrecta.
- Asociaciones inconsistentes.
- Eventos ambiguos.

Diseñar un mecanismo de búsqueda preliminar con privilegios mínimos.

El resolver no debe necesitar acceso global a conversaciones, contactos, mensajes o campañas.

No exponer secretos durante el proceso de resolución.

Definir un contrato equivalente a WhatsAppTenantContext, adaptado al TenantContext y a la arquitectura existente.

Durante esta fase utilizar mocks o fixtures.

No conectar el resolver nuevo con la persistencia real de conversaciones SaaS hasta que las fases correspondientes estén aprobadas.

### S6 — Administración frontend

Implementar una sección empresarial para configurar WhatsApp.

Permitir, según autorización:

- Consultar líneas.
- Registrar líneas.
- Editar nombre y configuración autorizada.
- Configurar integración.
- Visualizar estado.
- Activar o desactivar configuración.
- Establecer línea predeterminada.
- Consultar límites del plan.
- Administrar accesos por línea cuando corresponda.
- Rotar credenciales sin volver a exponerlas.

Diferenciar:

- Integración configurada.
- Integración validada.
- Línea activa.
- Disponibilidad técnica del procesamiento SaaS.

Una integración configurada no debe aparecer como completamente operativa si el procesamiento de mensajes todavía está bloqueado.

Preservar el branding empresarial.

Reutilizar componentes y patrones visuales existentes.

No rediseñar toda la bandeja de conversaciones.

### S7 — Regresión, seguridad y entrega

No modificar funcionalmente fuera de necesidades justificadas de compatibilidad:

- ConversationMeta.
- Canonicalización de conversaciones.
- Historial por línea.
- Triggers.
- Ticket activo.
- FSM.
- Locks.
- Leases.
- Optimistic locking.
- Handoff.
- Control del bot.
- Idempotencia.
- Reintentos.
- Campañas.
- Plantillas.
- Procesamiento IA.

Los siguientes riesgos quedan reservados para las fases correspondientes:

- Batching compartido por teléfono.
- Claims compartidos.
- Reintentos sin alcance completo.
- Recibos que pierden la línea.
- Emisiones WebSocket demasiado amplias.
- Aislamiento completo de conversaciones.
- Aislamiento de mensajes.
- Aislamiento de tickets.
- Aislamiento de memoria y ejecuciones IA.

No habilitar estas operaciones en el perfil SaaS durante esta fase.

No declarar finalizada la migración multi-tenant de WhatsApp.

Preservar todas las garantías verificadas del núcleo SaaS:

- H1 contenido.
- H2 corregido.
- H3 corregido.
- H4 corregido.
- RLS.
- Aislamiento del pool.
- Autenticación global.
- Autorización por membresía.
- Protección del último propietario.
- Branding independiente.
- Contactos y etiquetas aislados.
- Restricciones de planes y módulos.

No modificar la autenticación salvo incompatibilidad técnica demostrada.

No implementar todavía el verificador independiente del correo.

Mantener deshabilitada el alta pública insegura.

Crear pruebas con al menos:

- Dos tenants.
- Dos líneas por tenant.
- Diferentes cuentas WABA.
- Varias líneas dentro de una misma WABA.
- Un usuario con membresías en ambos tenants.
- Usuarios con acceso restringido.

Verificar:

1. Consulta de líneas aislada por tenant.
2. Creación de líneas.
3. Modificación de líneas.
4. Desactivación de líneas.
5. Rechazo de referencias cruzadas.
6. Identificadores externos duplicados.
7. Asignación de una misma línea a dos tenants.
8. Configuración de línea predeterminada.
9. Creación concurrente de líneas.
10. Límites del plan.
11. Acceso por membresía.
12. Acceso por línea, cuando corresponda.
13. Protección de credenciales.
14. Ausencia de secretos en respuestas.
15. Resolución correcta de webhooks simulados.
16. Rechazo de firmas inválidas.
17. Resolución de eventos con varias líneas.
18. Integraciones desactivadas.
19. WABA incorrecta.
20. Ausencia de contexto tenant.
21. RLS con rol runtime.
22. Aislamiento del pool.
23. Cambio de empresa en frontend.
24. Respuestas tardías del tenant anterior.
25. Bloqueo del procesamiento SaaS no migrado.
26. Conservación de regresiones legacy.

Utilizar PostgreSQL real para comprobar restricciones, concurrencia y RLS.

Utilizar mocks de Meta.

No enviar mensajes reales.

Ejecutar:

- Prisma validate.
- Generación de clientes Prisma.
- Migraciones legacy y SaaS desde cero.
- Tipado backend y frontend.
- Lint backend y frontend.
- Ambos builds.
- Pruebas unitarias.
- Pruebas frontend.
- Pruebas PostgreSQL legacy.
- Pruebas HTTP SaaS.
- Pruebas específicas de WhatsApp Foundation.
- Pruebas de seguridad.
- Pruebas de concurrencia.
- Regresiones de H1, H2, H3 y H4.
- Regresiones WhatsApp legacy.
- Pub/Sub mediante emulador cuando corresponda.

Comparar resultados con la línea base de Fase 01.

Justificar cualquier prueba modificada, omitida o no ejecutada.

No afirmar que la integración real con Meta está validada si solamente se utilizaron mocks.

Realizar una revisión de seguridad del diff.

Inspeccionar especialmente:

- Acceso cruzado a líneas.
- Exposición de secretos.
- Manipulación de identificadores externos.
- Resolución incorrecta de tenant.
- Omisión de validación de firmas.
- Escalada de privilegios.
- Condiciones de carrera en límites.
- Cambio indebido de propietario.
- Rutas alternativas hacia WhatsApp no migrado.
- Regresiones del perfil legacy.

Utilizar un agente independiente de solo lectura si está disponible.

No exigir un identificador específico de modelo que pueda bloquear el trabajo.

No intentar eludir restricciones de acceso de Daybreak.

Registrar cualquier limitación de cobertura.

Crear documentación dentro de:

docs/multi-tenant-refactor/09-phase-02/

- IMPLEMENTATION_LOG.md
- WHATSAPP_FOUNDATION_DESIGN.md
- DATABASE_CHANGES.md
- WABA_AND_INTEGRATIONS.md
- COMMUNICATION_LINE_ISOLATION.md
- CREDENTIALS_SECURITY.md
- LINE_AUTHORIZATION.md
- WEBHOOK_CONTEXT_RESOLUTION.md
- FRONTEND_IMPLEMENTATION.md
- API_CONTRACTS.md
- MIGRATION_VALIDATION.md
- TEST_RESULTS.md
- SECURITY_VALIDATION.md
- LEGACY_COMPATIBILITY.md
- REMAINING_RISKS.md
- PHASE_02_REPORT.md

Actualizar el roadmap general.

Evitar duplicar documentos existentes.

Referenciar archivos, funciones, migraciones y pruebas reales.

La Fase 02 podrá recomendar GO para la Fase 03 cuando:

- Cada línea tenga propiedad empresarial inequívoca.
- Cada tenant pueda administrar múltiples líneas.
- Las restricciones impidan relaciones cruzadas.
- Las credenciales estén protegidas.
- La autorización empresarial funcione.
- Los límites del plan se respeten.
- El resolver identifique correctamente tenant y línea.
- Las firmas se validen correctamente en pruebas.
- RLS y el aislamiento del pool estén verificados.
- Los perfiles existentes mantengan sus garantías.
- Las regresiones sean satisfactorias.
- No existan hallazgos HIGH o CRITICAL sin resolver dentro del alcance habilitado.
- El procesamiento SaaS de conversaciones y mensajes continúe bloqueado hasta completar las siguientes fases.

- No iniciar la Fase 03.
- No reescribir WhatsApp.
- No eliminar campañas.
- No eliminar ConversationMeta.
- No modificar batching fuera del alcance aprobado.
- No modificar la FSM.
- No alterar los mecanismos de concurrencia sin justificación.
- No habilitar procesamiento SaaS real de conversaciones.
- No enviar mensajes reales.
- No ejecutar campañas reales.
- No acceder a producción.
- No exponer credenciales.
- No modificar las migraciones legacy.
- No realizar commits ni push sin autorización.
- No sobrescribir cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

La autorización posterior prevalece: preservar exactamente los diez cambios locales, incluido `ROADMAP.md`. La actualización de roadmap se entrega como suplemento separado. No commits.

## Tasks

- [x] T1 · S1 · Análisis focalizado · exploración delegada · diseño previo a cambios verificado
- [x] T2 · S2 · Propiedad y migraciones · unidad backend delegada · PG16 vacío y upgrade exacto aprobados
- [x] T3 · S3 · Credenciales · unidad backend delegada · HTTP y unitarias aprobadas
- [x] T4 · S4 · Autorización y cuotas · unidad backend delegada · dos tenants, RLS, cuota concurrente y control de contrato aprobados
- [x] T5 · S5 · Resolución de webhooks · unidad resolver delegada · 17 unitarias aprobadas, sin ingreso operativo
- [x] T6 · S6 · Administración frontend · inline · 2 pruebas focalizadas, 663 + 4, lint, tipado y build final aprobados
- [x] T7 · S7 · Regresión, seguridad y entrega · suites delegadas y verificación independiente · informe, inventario y controles de cierre aprobados; sin commit

## Log

### L1 · Autorización definitiva (texto íntegro)

# Autorización definitiva — Inicio de la Fase 02

## 1. Checkpoint aprobado

El checkpoint de la Fase 01 ha sido creado, reproducido y validado correctamente.

La Fase 02 queda autorizada dentro del alcance establecido en el prompt WhatsApp Foundation Multi-Tenant.

Referencias oficiales:

- Rama activa: feature/whatsapp-multi-tenant.
- Rama del núcleo SaaS: feature/multi-tenant-saas.
- Commit base: 2fc52dd3e364b2f7d26591bcb6423a6f7b9afaab.
- Etiqueta oficial: saas-phase-01-validated-v2.
- Commit de main: 9ac8466.

No utilizar saas-phase-01-validated como referencia de la implementación, puesto que identifica el estado anterior de Fase 00.

## 2. Línea base verificada

El contenido exacto del checkpoint fue validado en un entorno aislado.

Resultados:

- 59 archivos registrados.
- 10 cambios locales excluidos y preservados byte por byte.
- 60 migraciones legacy intactas.
- Cinco migraciones SaaS aplicadas desde cero.
- Ambos esquemas Prisma validados.
- Ambos clientes Prisma generados.
- 1711 pruebas backend superadas.
- Dos omisiones preexistentes.
- 661 pruebas frontend superadas.
- Cuatro controles estructurales frontend superados.
- 75 pruebas PostgreSQL legacy superadas.
- 20 pruebas HTTP SaaS superadas.
- RLS con rol runtime verificado.
- Aislamiento del pool verificado.
- Tipado, lint y builds satisfactorios.

Se reportaron timeouts en las pruebas frontend de Eventos durante una primera ejecución.

La repetición completa con dos workers fue satisfactoria, sin modificar código, pruebas ni timeouts.

Registrar esta condición como posible inestabilidad preexistente de pruebas. No ocultar futuras regresiones aumentando arbitrariamente los tiempos de espera.

## 3. Protección de cambios locales

Existen diez cambios locales ajenos al checkpoint que deben preservarse:

- Registro de skills.
- Plantillas de entorno.
- Seeder de IA.
- Compose de QA.
- Compose de producción.
- Dos notas desactualizadas.
- next-env.d.ts.
- Cualquier otro archivo identificado en el inventario exacto de cambios excluidos.

Consultar el estado de Git y el informe del checkpoint para determinar las rutas precisas.

No sobrescribir, revertir, eliminar ni incorporar estos cambios sin autorización.

Si afectan a una validación, utilizar un entorno aislado que reproduzca el checkpoint y los cambios propios de esta fase.

## 4. Prioridad arquitectónica

La prioridad de la Fase 02 es incorporar propiedad empresarial, seguridad y administración multilínea a WhatsApp.

Preservar la arquitectura de comunicación existente.

Antes de modificar modelos o servicios, determinar si el perfil SaaS y el perfil legacy deben compartir entidades, utilizar adaptadores o mantener estructuras temporalmente separadas.

Justificar cualquier duplicación y documentar su estrategia de convergencia.

No crear un segundo sistema completo de WhatsApp independiente del existente.

## 5. Alcance autorizado

Ejecutar las etapas aprobadas:

- 2.1 — Análisis focalizado de integración.
- 2.2 — Modelo de propiedad empresarial.
- 2.3 — Credenciales e integraciones.
- 2.4 — Autorización y límites por línea.
- 2.5 — Resolución segura del contexto de webhooks.
- 2.6 — Administración frontend.
- 2.7 — Validación y seguridad.

Garantizar que cada tenant pueda tener múltiples líneas y que cada línea tenga un propietario inequívoco.

La identificación de líneas mediante phone_number_id debe impedir asociaciones ambiguas entre tenants.

Preservar la compatibilidad de las cuentas WABA y aplicaciones Meta con múltiples líneas.

## 6. Restricciones críticas

No habilitar todavía:

- Recepción operativa de mensajes SaaS.
- Envío operativo de mensajes SaaS.
- Conversaciones SaaS.
- Batching SaaS.
- Workers de mensajería SaaS.
- WebSocket de conversaciones SaaS.
- Campañas SaaS.
- Agentes IA sobre conversaciones SaaS.

La administración de integraciones y líneas puede estar disponible de forma separada y segura.

La disponibilidad administrativa no implica disponibilidad operativa.

No alterar los mecanismos existentes de aislamiento por línea, FSM, canonicalización, tickets, handoff, idempotencia, locks o reintentos fuera del alcance aprobado.

No modificar las 60 migraciones legacy ni las cinco migraciones SaaS previamente validadas.

No iniciar la Fase 03.

## 7. Seguridad heredada

Preservar todas las garantías de Fase 01:

- H1 contenido.
- H2 corregido.
- H3 corregido.
- H4 corregido.
- RLS.
- Autorización empresarial.
- Aislamiento del pool.
- Branding.
- Contactos y etiquetas.
- Protección del último propietario.
- Planes y límites.

Mantener deshabilitado el alta global insegura.

No intentar eludir la denegación de acceso de Daybreak.

## 8. Validación del diff

Utilizar como referencia:

git diff saas-phase-01-validated-v2

Distinguir siempre:

- Cambios registrados en la Fase 01.
- Diez cambios locales preexistentes.
- Nuevos cambios de la Fase 02.

Mantener un inventario explícito de los archivos modificados durante esta fase.

Ejecutar las validaciones incrementales correspondientes y una regresión completa antes de recomendar GO.

## 9. Autonomía

La implementación queda autorizada.

Continuar automáticamente entre las etapas 2.1 a 2.7 cuando se cumplan los criterios de aceptación.

No detenerse por decisiones operativas menores ni por indisponibilidad de un modelo explorador específico.

Solicitar aprobación solamente ante:

- Una modificación arquitectónica sustancial.
- Una regresión crítica.
- Un riesgo de seguridad alto o crítico.
- Una incompatibilidad que impida preservar WhatsApp.
- Una ampliación del alcance.
- Una operación destructiva.

No realizar commits ni push.

No acceder a producción.

## 10. Instrucción final

Iniciar ahora la Fase 02 — WhatsApp Foundation.

Inspeccionar, implementar, probar y documentar.

No limitarse a generar otro plan de trabajo.

Al finalizar, generar PHASE_02_REPORT.md y presentar una recomendación GO o NO-GO para la Fase 03.

Detenerse antes de iniciar la Fase 03.

### L2 · Evidencia de inicio y 2.1 completada

HEAD y ambos nombres de rama corresponden al commit validado. El índice estaba vacío y se registró SHA-256 de los diez archivos excluidos. Se recuperó el prompt original nombrado en L1. Análisis independiente y diseño documentados en docs/multi-tenant-refactor/09-phase-02/WHATSAPP_FOUNDATION_DESIGN.md.

### L3 · Entrega 2.2–2.6, comprobaciones focalizadas

RED base HTTP 404 y frontend sin solicitud; incremento inicial HTTP verde sobre checkpoint poblado, 16 pruebas del resolver y dos frontend aprobadas. RED adicional: contrato raíz retirado devolvía 200; el resolver rechazaba un ID permitido por el modelo. Corregidos con verificación final pendiente. T7: no usar productor Meta, no iniciar Fase 03 y mantener index Git intacto.

### L4 · Reanudación

Retoma la tarea donde fue interrumpida

Git, la etiqueta y los diez hashes originales coinciden. La sesión anterior dejó el backend, PostgreSQL y migraciones aprobados; el lint frontend era el único fallo. Se reconstruyó sólo el entorno frontend, conservando los bytes del checkout, y pasaron lint y 2 pruebas focalizados.

### L5 · Regresión funcional completa

La segunda ejecución aislada del frontend terminó con exit 0, 663 pruebas Vitest en 108 archivos, 4 controles estructurales, lint, tipado y build; backend, 75 PostgreSQL legacy con emulador, 22 HTTP SaaS, SQL, migraciones y guardas aprobados en la ejecución previa. El candidato backend final vuelve a tener las mismas 14 advertencias de lint de la línea base; el JavaScript de los dos módulos con anotaciones de tipos es idéntico al probado. La verificación independiente fue iniciada después de las comprobaciones funcionales.

### L6 · Cierre

Verificación independiente: S1–S6 conformes, con S5 limitado al puerto de fixtures; ningún HIGH ni CRITICAL en el alcance habilitado. El pendiente de S7 era el informe, ahora entregado en docs/multi-tenant-refactor/09-phase-02/PHASE_02_REPORT.md. Daybreak no ejecutado. Revisión adicional por recibos no iniciada: preflight rechazado en el entorno de sólo lectura y no se alteró el índice. GO técnico sólo para iniciar Fase 03 con autorización explícita; no se inició.
