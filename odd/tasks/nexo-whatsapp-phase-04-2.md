# Phase 04.2 — Simulation checkpoint and controlled pilot preparation
Base: `saas-phase-03-validated` at `d0b88d1a5324d8649e0323596a8d0d0ca7d0be0b`. One explicitly authorized checkpoint; no publication.
Delivery: isolated Git-archive validation with local PostgreSQL 16/Pub/Sub and existing API/frontend images; pilot design only.

## Specs

- S1: “Identificar exclusivamente las modificaciones de Fase 04.” “Preservar byte por byte los diez cambios locales preexistentes.” “feat(whatsapp): complete isolated event processing and simulation validation” “saas-phase-04-simulation-validated” “feature/whatsapp-controlled-pilot”.
- S2: “Evaluación de los tres avisos de disponibilidad” and “Corregir aquellos que impidan realizar un piloto seguro dentro del alcance previamente aprobado.”
- S3: “Verificar los requisitos vigentes de Meta mediante documentación oficial.” “No solicitar ni almacenar credenciales reales dentro de documentos, prompts, archivos versionados o logs.”
- S4: “Validación de los controles de activación”, “Observabilidad”, “Validación de seguridad”, “Matriz de pruebas reales propuesta” and “Detenerse antes de utilizar Meta real.”

## Tasks

- [x] T1 · S1 · Inline: manifest, reviewed staged diff, exact commit validation, annotated tag and local branch.
- [x] T2 · S2/S4 · Delegated: risk assessment, activation and security gates, operational rollback and monitoring.
- [x] T3 · S3/S4 · Delegated: Meta environment, 24 procedures, plan and readiness; verify against official sources.
- [x] T4 · S1–S4 · Inline: checkpoint cross-reference and final decision, on-disk package, no activation.

## Log

### L1 — Authorization (verbatim)

# Nexo Comercial — Fase 04.2: Checkpoint y preparación del piloto controlado

## 1. Autorización

Se aprueba el cierre técnico de Fase 04 exclusivamente en simulación.

Se autoriza crear un checkpoint Git local y preparar un entorno de validación controlada de WhatsApp con Meta.

Se mantiene NO-GO para producción y Fase 05.

Esta autorización no permite todavía enviar mensajes reales ni activar webhooks externos.

## 2. Línea base

- 1757 pruebas backend superadas.
- 669 pruebas frontend superadas.
- 63 pruebas SaaS con PostgreSQL real.
- 75 pruebas PostgreSQL legacy.
- Cuatro controles estructurales.
- Sin omisiones.
- 14 advertencias backend heredadas.
- Prisma satisfactorio.
- Migraciones desde cero satisfactorias.
- Upgrades poblados satisfactorios.
- RLS verificada.
- H1–H4 preservados.
- Tipado, lint y builds satisfactorios.
- Dos revisiones independientes sin hallazgos HIGH o CRITICAL.
- Tres avisos de disponibilidad documentados.
- Recibo nativo no generado.
- Meta real no validado.
- Diez cambios locales preservados.

## 3. Documentación obligatoria

Consultar prioritariamente:

- docs/multi-tenant-refactor/11-phase-04/PHASE_04_REPORT.md
- docs/multi-tenant-refactor/11-phase-04/STABILIZATION_MATRIX.md
- docs/multi-tenant-refactor/11-phase-04/REMAINING_RISKS.md
- docs/multi-tenant-refactor/11-phase-04/SECURITY_VALIDATION.md
- docs/multi-tenant-refactor/11-phase-04/CONTROLLED_ACTIVATION_PLAN.md
- docs/multi-tenant-refactor/11-phase-04/OUTBOX_AND_DISPATCH.md
- docs/multi-tenant-refactor/11-phase-04/PHASE_05_DEPENDENCIES.md

Resolver los nombres efectivos de archivos cuando existan diferencias.

## 4. Checkpoint Git

Verificar la rama:

feature/whatsapp-event-processing

Utilizar como base:

saas-phase-03-validated

Commit base:

d0b88d1a5324d8649e0323596a8d0d0ca7d0be0b

Identificar exclusivamente las modificaciones de Fase 04.

Preservar byte por byte los diez cambios locales preexistentes.

Excluir secretos, credenciales, entornos privados y artefactos temporales.

Revisar el diff preparado antes del commit.

Crear un commit local con el mensaje:

feat(whatsapp): complete isolated event processing and simulation validation

Validar el contenido exacto del commit mediante un entorno aislado.

Crear una etiqueta anotada:

saas-phase-04-simulation-validated

Crear una rama local:

feature/whatsapp-controlled-pilot

No mover etiquetas anteriores.

No modificar main.

No realizar push.

## 5. Evaluación de los tres avisos de disponibilidad

Recuperar los tres avisos documentados en el informe de Fase 04.

Para cada aviso identificar:

- Identificador.
- Descripción.
- Causa raíz.
- Componente afectado.
- Impacto.
- Probabilidad.
- Condiciones de reproducción.
- Capacidad de recuperación.
- Mitigación existente.
- Riesgo de pérdida de datos.
- Riesgo de duplicación.
- Riesgo de acceso cruzado.
- Impacto sobre campañas.
- Impacto sobre un piloto controlado.

Clasificar cada aviso como:

- Bloqueante para el piloto.
- Bloqueante para Fase 05.
- Bloqueante para producción.
- Riesgo residual aceptable bajo condiciones documentadas.

No asumir que los tres avisos son menores sin analizar su contenido.

Corregir aquellos que impidan realizar un piloto seguro dentro del alcance previamente aprobado.

## 6. Preparación del entorno de prueba

Diseñar un entorno independiente del productivo para validar WhatsApp Cloud API.

Contemplar:

- Aplicación Meta de prueba.
- Cuenta WABA de prueba.
- Número de prueba o línea dedicada.
- Tenant exclusivo de pruebas.
- Contactos de prueba autorizados.
- Credenciales independientes.
- PostgreSQL aislado.
- Pub/Sub aislado.
- Almacenamiento multimedia aislado.
- Webhook de pruebas.
- HTTPS.
- Observabilidad.
- Límites de envío.
- Kill-switch.

Verificar los requisitos vigentes de Meta mediante documentación oficial.

No solicitar ni almacenar credenciales reales dentro de documentos, prompts, archivos versionados o logs.

Preparar instrucciones seguras para que el usuario configure posteriormente los secretos necesarios.

No crear recursos externos ni generar costos sin autorización.

## 7. Validación de los controles de activación

Comprobar que la arquitectura permite distinguir:

- Simulación.
- Piloto controlado.
- Producción.

La activación del piloto debe requerir configuración explícita.

El modo predeterminado debe continuar bloqueando el tráfico real.

Diseñar una lista permitida de destinatarios para las pruebas.

Impedir envíos a destinatarios no autorizados.

Definir límites estrictos de volumen.

Garantizar que campañas y agentes IA permanezcan deshabilitados durante el piloto.

Verificar que desactivar el entorno, tenant, integración o línea impida iniciar nuevos despachos.

Documentar qué ocurre con trabajos pendientes y despachos que ya pudieron alcanzar al proveedor.

## 8. Matriz de pruebas reales propuesta

Preparar los procedimientos, sin ejecutarlos todavía, para validar:

1. Verificación del webhook.
2. Validación de firma.
3. Resolución de aplicación, WABA y línea.
4. Recepción de mensaje de texto.
5. Persistencia durable.
6. Canonicalización.
7. Aparición del mensaje en bandeja.
8. Respuesta humana.
9. Confirmación de aceptación por Meta.
10. Recibos de entrega.
11. Recibos de lectura.
12. Eventos duplicados.
13. Eventos tardíos.
14. Reapertura de conversaciones.
15. Mensajes no leídos.
16. Recepción multimedia.
17. Descarga multimedia autorizada.
18. Aislamiento de líneas.
19. Rechazo de destinatarios no autorizados.
20. Desactivación de una línea.
21. Rotación de credenciales.
22. Recuperación tras interrupciones.
23. Resultados ambiguos del proveedor.
24. Kill-switch.

Distinguir las pruebas que pueden realizarse con una sola línea de aquellas que requieren múltiples líneas o cuentas WABA.

No provocar fallos artificiales sobre servicios productivos.

No realizar envíos masivos.

## 9. Observabilidad

Preparar métricas para:

- Webhooks aceptados y rechazados.
- Eventos pendientes.
- Latencia de Inbox.
- Ventanas de batching.
- Claims activos y expirados.
- Reintentos.
- Despachos aceptados.
- Despachos rechazados.
- Despachos unknown.
- Recibos pendientes.
- Tiempo de procesamiento.
- Errores de autenticación del proveedor.
- Saturación del pool.
- Estado de workers.
- Recuperación mediante polling.

No incluir información personal ni secretos innecesarios en las métricas.

Definir condiciones de suspensión inmediata del piloto.

## 10. Validación de seguridad

Preservar:

- RLS.
- Aislamiento del pool.
- H1–H4.
- Autorización por tenant y línea.
- Credenciales cifradas.
- Revocación de permisos.
- Protección de adjuntos.
- Seguridad WebSocket.
- Idempotencia.
- Fencing tokens.
- Recuperación sin reenvío inseguro.

Revisar específicamente la transición entre proveedor simulado y proveedor real.

No permitir que un cambio de configuración eluda los controles de autorización o disponibilidad.

No intentar eludir restricciones de Daybreak.

No declarar realizado un escaneo o recibo inexistente.

## 11. Entregables

Crear dentro de:

docs/multi-tenant-refactor/11-phase-04/pilot/

- CONTROLLED_PILOT_PLAN.md
- META_TEST_ENVIRONMENT.md
- PILOT_SECURITY_REQUIREMENTS.md
- AVAILABILITY_RISK_ASSESSMENT.md
- LIVE_TEST_MATRIX.md
- OBSERVABILITY_AND_KILL_SWITCH.md
- PILOT_ROLLBACK_PLAN.md
- PILOT_READINESS_REPORT.md

Actualizar PHASE_04_REPORT.md con la referencia del checkpoint y la distinción entre validación simulada y validación real.

## 12. Restricciones

- No iniciar Fase 05.
- No activar campañas.
- No activar agentes IA.
- No utilizar credenciales productivas.
- No enviar mensajes reales.
- No activar webhooks externos.
- No acceder a producción.
- No crear recursos externos con costos.
- No realizar push.
- No modificar migraciones validadas.
- No sobrescribir cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 13. Entrega final

Presentar:

1. SHA del checkpoint.
2. Etiqueta y rama.
3. Validación del commit exacto.
4. Estado de los tres avisos de disponibilidad.
5. Requisitos del entorno Meta.
6. Credenciales que deberá configurar el usuario, sin incluir sus valores.
7. Plan de pruebas.
8. Límites del piloto.
9. Controles de activación.
10. Observabilidad.
11. Procedimiento de suspensión y recuperación.
12. Riesgos pendientes.
13. Recomendación GO o NO-GO para ejecutar el piloto real.

Ejecutar el checkpoint y preparar el entorno y la documentación dentro del alcance autorizado.

Detenerse antes de utilizar Meta real.

Solicitar autorización explícita para la ejecución del piloto.

### L2 — Checkpoint execution

- 67 allowlisted Phase 04 paths; all 10 unrelated files excluded and SHA-256 rechecked. Verified staged source/test/migration digest matches previously judged `27f78e83850a59a43c091429be2ce3568c0e29b226cb3e8bc0436ee05f972409`. Created local checkpoint `e384978f0589886242c41dd7125abdb87db09de8`; tag withheld until isolated Git archive validation finishes.

### L3 — Delivery

- Exact commit validated in isolated Git archives: 1,757 backend, 669 frontend, 4 structural, 75 legacy PostgreSQL, 63 SaaS PostgreSQL/HTTP. Both Prisma validations, generations, fresh migrations (60 legacy + 17 SaaS), Phase 03 seeded upgrade with no drift, typing, lints and builds passed. Backend has 14 inherited warnings.
- Local annotated tag and pilot branch target that commit; no changes to main or existing tags. Ten excluded SHA-256 hashes and all migrations matched. Only one authorized commit. Pilot documentation and updated report remain local and uncommitted on the pilot branch.
- Eight requested documents and 24 proposed cases checked structurally. Verified public official Meta requirements without authenticating or operating on Meta. Pilot remains NO-GO: AV-03 needs a bounded durable ingress in the as-yet unimplemented real isolated composition. AV-01/02 are conditional supervised residuals; allowlist, quotas, monitoring and kill-switch are unimplemented for real traffic. No external resources, receipts or activation. Separate explicit authorization required after readiness proof.
