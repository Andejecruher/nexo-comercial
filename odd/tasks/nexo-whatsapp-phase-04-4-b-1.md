# Nexo Comercial — Phase 04.4-B.1
Base: `23747b93cedb18585495b20d84c5bacd2fe17c3d`; branch `feature/whatsapp-controlled-pilot`.
Dry acceptance only. No commits, push, external resources, provider access, or changes to validated migrations.

## Specs

- S1. “No repetir su implementación ni iniciar otro rediseño arquitectónico.” “No modificar migraciones 00–20 previamente verificadas.” “No modificar los archivos de despliegue productivo preexistentes.”
- S2. “Recuperar la matriz completa definida en el Prompt 04.4-B.” “No considerar un caso cubierto únicamente porque pertenece a una suite que pasó.” “Mantener separados los 24 casos que requieren Meta real.”
- S3. “Construir un escenario extremo a extremo en el cual exista una configuración válida de FSM que normalmente pueda generar una respuesta automática.” “Preservar el comportamiento legacy.”
- S4. “Preparar una configuración válida de agente IA asociada a la línea o al dominio correspondiente, según los contratos efectivos.” “Mantener la capacidad operativa de IA deshabilitada.” “Utilizar dobles de prueba que permitan detectar cualquier intento de llamada.”
- S5. “Construir un escenario con configuraciones o trabajos existentes que permitan comprobar que el receptor no puede activar el módulo de campañas.” “No introducir tablas ni servicios completos de Fase 05 para construir la prueba.”
- S6. “Demostrar cero efectos salientes no autorizados.” “No considerar suficiente observar cero mensajes entregados.” “Verificar también cero intentos de despacho.”
- S7. “Inspeccionar el esquema efectivo y los privilegios reales mediante el catálogo de PostgreSQL.” “Comprobar funciones SECURITY DEFINER, grants heredados y permisos indirectos cuando existan.” “Validar tanto instalaciones nuevas como bases pobladas que requieran preparación administrativa del rol.”
- S8. “Preparar y probar localmente:” “Reverse proxy.” “Endpoint HTTPS.” “Certificados exclusivamente de prueba.” “No declarar validada la infraestructura futura real únicamente por superar pruebas locales.”
- S9. “Implementar o preparar una configuración reproducible de red con denegación predeterminada de egreso externo.” “Utilizar destinos controlados localmente para probar denegaciones.” “No confundir la ausencia de una llamada observada con la demostración de que la llamada es imposible.”
- S10. “Verificar que el reverse proxy no transforme el cuerpo de manera que invalide las firmas.” “No exponer servicios de administración o endpoints internos mediante la ruta del receptor.”
- S11. “Demostrar que el valor del Verify Token no aparece en ninguna salida persistida o expuesta.” “No registrar query strings sensibles.” “No resolver el problema únicamente mediante redacción en la aplicación si el proxy conserva el valor.”
- S12. “Generar un manifiesto SHA-256 del estado local actual.” “No asumir la composición de las 13 entradas.” “No sobrescribir ni restaurar archivos ambiguos.” “No utilizar git restore, git checkout, git clean, reset o acciones equivalentes sobre cambios locales ambiguos.”
- S13. “No utilizar exclusivamente los resultados legacy de la sesión anterior para aprobar un candidato que haya sufrido cambios adicionales.” “No sumar las 53 pruebas focalizadas de upgrade al total de suites sin aclarar si representan ejecuciones repetidas de pruebas existentes.” “Mantener las 14 advertencias heredadas y evitar nuevas advertencias.”
- S14. “Realizar una revisión independiente de solo lectura sobre el candidato final.” “Corregir hallazgos HIGH y CRITICAL dentro del alcance.” “No intentar eludir restricciones de Daybreak.” “No declarar un recibo nativo inexistente.”
- S15. “Actualizar los siete entregables y seis documentos existentes de Fase 04.4-B.” “Separar evidencia local, evidencia de infraestructura simulada y requisitos del entorno futuro.” “La primera decisión no implica automáticamente la segunda.” “No crear un checkpoint nuevo sin autorización posterior.”

## Tasks

- [x] T1 S1/S12 · inline: reconstruct and freeze pre-edit inventory · commit prohibited.
- [x] T2 S1/S8–S11 · worker: local HTTPS reverse proxy, log redaction, and network isolation proof · commit prohibited.
- [x] T3 S1/S3–S7 · worker: automation adversarial fixtures and live DB principal checks · commit prohibited.
- [x] T4 S2/S13 · inline: 50-case evidence matrix and final dry regressions · commit prohibited.
- [ ] T5 S14 · independent verifier: partial audit; final verdict blocked by quota · commit prohibited.
- [x] T6 S15 · inline: reconcile reports and separate technical/future-host decisions · commit prohibited.

## Log

### L1 — Authorization (verbatim)

# Nexo Comercial — Fase 04.4-B.1: Inbound Gateway Acceptance & Infrastructure Hardening

## 1. Autorización explícita

Se autoriza una intervención focalizada para completar los criterios de aceptación pendientes de Fase 04.4-B.

El gateway aislado ya está implementado y cuenta con validaciones satisfactorias en simulación.

No repetir su implementación ni iniciar otro rediseño arquitectónico.

La intervención se limitará a:

- Completar los 50 casos obligatorios.
- Verificar efectos secundarios de FSM, IA y campañas.
- Validar restricciones de egreso.
- Validar TLS y reverse proxy.
- Verificar redacción del Verify Token.
- Recuperar la trazabilidad de cambios locales.
- Ejecutar regresiones y revisión independiente final.

Se mantiene NO-GO para Meta real, recepción externa, despacho saliente, Fase 05 y producción.

## 2. Referencias

- Rama: feature/whatsapp-controlled-pilot.
- HEAD: 23747b93cedb18585495b20d84c5bacd2fe17c3d.
- Etiqueta: saas-phase-04-pilot-ready.
- Migración adicional: 00000000000020_whatsapp_receive_only.
- Rol dedicado: nexo_receive.
- Ruta GET y POST: /api/saas/webhooks/whatsapp/:callbackId.

Resultados reportados:

- 1792 pruebas backend.
- 675 pruebas frontend.
- 119 pruebas SaaS con PostgreSQL 16.
- 75 pruebas PostgreSQL legacy ejecutadas en la sesión anterior.
- 53 pruebas focalizadas de upgrade poblado.
- Cuatro controles estructurales.
- 14 advertencias heredadas sin diferencias.
- Prisma validate/generate satisfactorio.
- Migraciones desde cero satisfactorias.
- RLS y aislamiento del pool satisfactorios.
- Tipado, lint y builds satisfactorios.
- Dos hallazgos HIGH corregidos.
- Revisión final sin nuevos HIGH ni CRITICAL.
- Recibo nativo no generado.
- 24 casos reales sin ejecutar.

## 3. Documentación obligatoria

Consultar prioritariamente:

docs/multi-tenant-refactor/11-phase-04/pilot/

- INBOUND_GATEWAY_TEST_RESULTS.md
- INBOUND_GATEWAY_SECURITY_REVIEW.md
- RECEIVE_ONLY_READINESS_REPORT.md
- ISOLATED_INBOUND_GATEWAY_DESIGN.md
- WEBHOOK_CHALLENGE_VALIDATION.md
- RECEIVE_ONLY_INITIALIZATION.md
- ZERO_DISPATCH_GUARANTEES.md
- PILOT_PREFLIGHT_CHECKLIST.md
- PILOT_EXECUTION_RUNBOOK.md
- PILOT_SECURITY_REQUIREMENTS.md
- META_TEST_ENVIRONMENT.md
- LIVE_TEST_MATRIX.md

Utilizar los identificadores originales de pruebas y hallazgos.

No inventar casos cerrados ni modificar retrospectivamente los criterios de aceptación.

## 4. Matriz de los 50 casos obligatorios

Recuperar la matriz completa definida en el Prompt 04.4-B.

Clasificar cada caso como:

- PASS.
- FAIL.
- NOT RUN.
- BLOCKED.
- NOT APPLICABLE, únicamente con justificación verificable.

Para cada caso registrar:

- Identificador original.
- Requisito.
- Archivo de prueba.
- Nombre de prueba.
- Entorno.
- Resultado observado.
- Evidencia.
- Limitación.
- Fecha de ejecución.

Distinguir pruebas unitarias, integración, PostgreSQL real, HTTP, frontend, infraestructura y extremo a extremo.

No considerar un caso cubierto únicamente porque pertenece a una suite que pasó.

Ejecutar todos los casos pendientes que puedan verificarse en seco.

Mantener separados los 24 casos que requieren Meta real.

## 5. Efectos secundarios de FSM

Construir un escenario extremo a extremo en el cual exista una configuración válida de FSM que normalmente pueda generar una respuesta automática.

Introducir un mensaje autenticado mediante el gateway de recepción.

Verificar:

- Persistencia del mensaje.
- Resolución de tenant y línea.
- Canonicalización.
- Actualización de metadatos permitida.
- Actualización de no leídos.
- Actualización de bandeja.
- Conservación de estados existentes.
- Ausencia de trabajos de despacho.
- Ausencia de llamadas al proveedor.
- Ausencia de respuestas automáticas.
- Ausencia de transiciones operativas no autorizadas.

No eliminar ni desactivar globalmente la FSM para conseguir que pase la prueba.

Demostrar que la frontera de capacidades bloquea sus efectos salientes.

Preservar el comportamiento legacy.

## 6. Agentes IA configurados pero no autorizados

Preparar una configuración válida de agente IA asociada a la línea o al dominio correspondiente, según los contratos efectivos.

La configuración debe representar un escenario que normalmente podría desencadenar procesamiento automático.

Mantener la capacidad operativa de IA deshabilitada.

Recibir un mensaje mediante el gateway.

Verificar:

- Cero invocaciones al proveedor IA.
- Cero ejecuciones operativas de agentes.
- Cero respuestas automáticas.
- Cero trabajos salientes generados por IA.
- Cero exposición de credenciales.
- Persistencia normal del mensaje entrante.
- Disponibilidad del mensaje para atención humana autorizada.

Utilizar dobles de prueba que permitan detectar cualquier intento de llamada.

No utilizar proveedores IA reales.

No implementar Fase 06.

## 7. Campañas configuradas pero no autorizadas

Construir un escenario con configuraciones o trabajos existentes que permitan comprobar que el receptor no puede activar el módulo de campañas.

Utilizar los contratos disponibles y fixtures compatibles con el esquema efectivo.

No introducir tablas ni servicios completos de Fase 05 para construir la prueba.

Verificar:

- Cero ejecuciones de campañas.
- Cero destinatarios despachados.
- Cero trabajos salientes nuevos.
- Cero llamadas externas.
- Ausencia de consumidores de campañas.
- Ausencia de reintentos de campañas.
- Ausencia de reactivación accidental tras reinicio.

Preservar las campañas WhatsApp legacy.

No eliminar funcionalidades existentes.

## 8. Recorrido compuesto adversarial

Construir un recorrido extremo a extremo que combine:

- FSM configurada.
- IA configurada.
- Campañas o trabajos existentes cuando sean compatibles.
- Trabajos Outbox pendientes anteriores.
- Mensajes entrantes válidos.
- Remitentes no autorizados.
- Eventos duplicados.
- Línea desactivada.
- Cambio de designación concurrente.
- Suspensión no confirmada.
- Reinicio del receptor.
- Caída de Pub/Sub.
- Recuperación mediante polling.

Instrumentar:

- Creación de filas Outbox.
- Claims de despacho.
- Consumo de cuotas.
- Invocaciones a adaptadores.
- Intentos de fetch.
- Intentos de conexiones externas.
- Ejecuciones de agentes.
- Ejecuciones de campañas.
- Descargas multimedia.

Demostrar cero efectos salientes no autorizados.

No considerar suficiente observar cero mensajes entregados.

Verificar también cero intentos de despacho.

## 9. Privilegios del rol nexo_receive

Inspeccionar el esquema efectivo y los privilegios reales mediante el catálogo de PostgreSQL.

Verificar:

- Ausencia de privilegios de superusuario.
- Ausencia de BYPASSRLS.
- Ausencia de propiedad indebida de tablas.
- Imposibilidad de asumir roles de despacho.
- Imposibilidad de asumir roles administrativos.
- Imposibilidad de modificar controles que habiliten send.
- Imposibilidad de crear o reclamar trabajos de despacho.
- Imposibilidad de reclamar trabajos multimedia.
- Restricción al ámbito designado.
- RLS efectiva.
- Aislamiento del pool.

Comprobar funciones SECURITY DEFINER, grants heredados y permisos indirectos cuando existan.

Validar tanto instalaciones nuevas como bases pobladas que requieran preparación administrativa del rol.

No ampliar permisos para resolver errores de pruebas sin justificar cada privilegio.

No modificar migraciones 00–20 previamente verificadas.

Si es indispensable introducir otra migración, justificarla y mantenerla aditiva.

## 10. Validación de infraestructura

Inspeccionar los mecanismos actuales de despliegue y configuración de Nexo Comercial.

Determinar cómo representar el futuro entorno del receptor de forma reproducible.

Preferir configuraciones aisladas compatibles con la infraestructura existente.

No modificar los archivos de despliegue productivo preexistentes.

No crear recursos externos.

Preparar y probar localmente:

- Reverse proxy.
- Endpoint HTTPS.
- Certificados exclusivamente de prueba.
- Restricciones de rutas.
- Límites HTTP.
- Restricciones de egreso.
- Conectividad hacia PostgreSQL.
- Conectividad hacia Pub/Sub emulado.
- Observabilidad.
- Procedimiento de apagado.

No presentar certificados de prueba como certificados válidos para Meta.

No declarar validada la infraestructura futura real únicamente por superar pruebas locales.

## 11. Restricciones de egreso

Implementar o preparar una configuración reproducible de red con denegación predeterminada de egreso externo.

Permitir únicamente las dependencias necesarias del perfil de recepción.

La lista exacta debe derivarse del entorno efectivo.

Verificar:

- Conectividad autorizada a PostgreSQL.
- Conectividad autorizada a Pub/Sub emulado.
- Bloqueo de destinos externos no autorizados.
- Bloqueo de adaptadores de envío.
- Bloqueo de proveedores IA.
- Bloqueo de descargas multimedia.
- Bloqueo de destinos arbitrarios.
- Ausencia de bypass por configuración de proxy.
- Ausencia de bypass mediante resolución DNS o direcciones alternativas cuando corresponda.

Utilizar destinos controlados localmente para probar denegaciones.

No conectar con Meta ni otros proveedores reales.

Distinguir entre:

- Bloqueo de aplicación.
- Bloqueo del adaptador.
- Bloqueo de proceso.
- Bloqueo de red.

No confundir la ausencia de una llamada observada con la demostración de que la llamada es imposible.

Documentar cualquier control cuya validación dependa del futuro entorno externo.

## 12. TLS y reverse proxy

Preparar un entorno HTTPS local que permita verificar:

- Exposición exclusiva de rutas autorizadas.
- Aislamiento de las rutas legacy.
- Aislamiento del endpoint de simulación.
- GET de desafío.
- POST autenticado.
- Preservación del raw body.
- Validación de firmas después del proxy.
- Límites de tamaño.
- Timeouts HTTP.
- Rechazo de métodos no permitidos.
- Tratamiento seguro de cabeceras.
- Configuración de trusted proxies.
- Ausencia de confianza indebida en cabeceras proporcionadas por el cliente.

Verificar que el reverse proxy no transforme el cuerpo de manera que invalide las firmas.

No exponer servicios de administración o endpoints internos mediante la ruta del receptor.

Documentar los requisitos pendientes de DNS, certificados públicos y configuración real.

## 13. Redacción del Verify Token

Utilizar un Verify Token ficticio con un valor identificable exclusivamente para pruebas.

Ejecutar solicitudes:

- GET válido.
- GET inválido.
- GET con parámetros ausentes.
- GET con parámetros duplicados cuando corresponda.
- Solicitudes rechazadas.
- Errores de aplicación.
- Errores del reverse proxy.

Inspeccionar:

- Access logs.
- Error logs.
- Logs de aplicación.
- Logs de proxy.
- Traces.
- Telemetría.
- Respuestas HTTP.
- Registros de auditoría.
- Mensajes de excepciones.

Demostrar que el valor del Verify Token no aparece en ninguna salida persistida o expuesta.

Evaluar si la URL completa debe omitirse o redactarse.

No registrar query strings sensibles.

No resolver el problema únicamente mediante redacción en la aplicación si el proxy conserva el valor.

Mantener las 14 advertencias heredadas y evitar nuevas advertencias.

## 14. Recuperación de trazabilidad Git

Existe una limitación histórica: no se encontró el manifiesto utilizado para cotejar las 13 entradas locales registradas en la sesión anterior.

No afirmar preservación byte por byte sin evidencia.

Antes de nuevas modificaciones:

- Inspeccionar git status.
- Identificar archivos tracked modificados.
- Identificar archivos untracked.
- Identificar modificaciones staged.
- Recuperar inventarios disponibles.
- Consultar documentación anterior y registros accesibles.
- Diferenciar los diez cambios originales de cambios de Fase 04.4-B y artefactos generados.
- Generar un manifiesto SHA-256 del estado local actual.

No asumir la composición de las 13 entradas.

Registrar cualquier archivo cuya procedencia no pueda determinarse.

No sobrescribir ni restaurar archivos ambiguos.

## 15. Artefacto generado tsconfig.tsbuildinfo

Analizar frontend/tsconfig.tsbuildinfo.

Determinar si está versionado y cuál es su estado respecto al checkpoint.

Identificarlo como artefacto de validación cuando corresponda.

No incluirlo en futuros commits de esta fase.

No utilizar git restore, git checkout, git clean, reset o acciones equivalentes sobre cambios locales ambiguos.

Preferir ejecutar las siguientes compilaciones en un entorno aislado para evitar generar modificaciones adicionales sobre el árbol de trabajo.

Si no puede reconstruirse su estado original, documentar la limitación.

## 16. Validación integral final

Ejecutar sobre el candidato actualizado:

- Los 50 casos obligatorios de Fase 04.4-B.
- Pruebas adicionales de infraestructura.
- Pruebas de FSM.
- Pruebas de IA no autorizada.
- Pruebas de campañas no autorizadas.
- Pruebas de cero despachos.
- Pruebas de restricciones de egreso.
- Pruebas de redacción.
- Pruebas de privilegios nexo_receive.
- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado desde 23747b93.
- Preparación administrativa del rol.
- Tipado.
- Lint.
- Ambos builds.
- Pruebas backend completas.
- Pruebas frontend completas.
- Pruebas SaaS con PostgreSQL real.
- Pruebas PostgreSQL legacy actualizadas.
- Controles estructurales.
- RLS.
- Aislamiento del pool.
- H1–H4.
- JD-01.
- AV-01–AV-03.
- P43-R01–P43-R03.

No utilizar exclusivamente los resultados legacy de la sesión anterior para aprobar un candidato que haya sufrido cambios adicionales.

No sumar las 53 pruebas focalizadas de upgrade al total de suites sin aclarar si representan ejecuciones repetidas de pruebas existentes.

No declarar pruebas ejecutadas que no se realizaron.

## 17. Revisión adversarial final

Realizar una revisión independiente de solo lectura sobre el candidato final.

Buscar:

- Bypass de send.
- Bypass de media.
- Respuestas automáticas.
- Invocaciones indirectas de IA.
- Activación de campañas.
- Escalada de privilegios desde nexo_receive.
- Colas compartidas.
- Cambios de ámbito concurrentes.
- ACK prematuro.
- Fugas de secretos.
- Exposición del Verify Token.
- Rutas de simulación expuestas.
- Rutas legacy expuestas.
- Egreso externo no autorizado.
- Regresiones de disponibilidad.
- Regresiones del kill-switch.
- Regresiones de RLS.

Corregir hallazgos HIGH y CRITICAL dentro del alcance.

No intentar eludir restricciones de Daybreak.

No declarar un recibo nativo inexistente.

## 18. Entregables

Actualizar los siete entregables y seis documentos existentes de Fase 04.4-B.

Crear:

docs/multi-tenant-refactor/11-phase-04/pilot/

- INBOUND_ACCEPTANCE_MATRIX.md
- INBOUND_SIDE_EFFECTS_VALIDATION.md
- RECEIVE_ONLY_ROLE_SECURITY.md
- INBOUND_NETWORK_ISOLATION.md
- TLS_AND_PROXY_VALIDATION.md
- VERIFY_TOKEN_REDACTION.md
- LOCAL_WORKTREE_INVENTORY.md
- INBOUND_ACCEPTANCE_REPORT.md

Documentar referencias verificables a código, configuración y pruebas.

Separar evidencia local, evidencia de infraestructura simulada y requisitos del entorno futuro.

## 19. Criterios de aceptación

La Fase 04.4-B podrá cerrarse técnicamente cuando:

- Los 50 casos estén inventariados individualmente.
- No existan casos obligatorios fallidos.
- Los casos pendientes o bloqueados estén identificados y no se oculten.
- FSM configurada no pueda producir efectos salientes.
- IA configurada no pueda ejecutarse.
- Campañas configuradas no puedan despacharse.
- nexo_receive no pueda escalar privilegios.
- Existan evidencias de cero despachos.
- Existan pruebas reproducibles de aislamiento de red.
- TLS y proxy estén validados localmente.
- Verify Token no aparezca en registros.
- Las regresiones sean satisfactorias.
- No existan hallazgos HIGH o CRITICAL pendientes.
- La trazabilidad local esté reconstruida hasta donde permita la evidencia.
- Los requisitos del futuro entorno estén explícitamente documentados.

Distinguir dos decisiones:

1. GO técnico del receptor en simulación.
2. GO para solicitar autorización de recepción real en un entorno concreto.

La primera decisión no implica automáticamente la segunda.

Si faltan controles del entorno futuro, mantener NO-GO para solicitar recepción real.

## 20. Restricciones

- No utilizar Meta real.
- No registrar callbacks externos.
- No configurar secretos reales.
- No exponer públicamente el receptor.
- No enviar mensajes.
- No descargar multimedia real.
- No activar send.
- No activar media.
- No habilitar campañas.
- No ejecutar agentes IA.
- No iniciar Fase 05.
- No acceder a producción.
- No crear recursos externos.
- No generar costos.
- No realizar commits ni push.
- No modificar migraciones validadas.
- No sobrescribir cambios locales ambiguos.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 21. Instrucción final

Ejecutar las pruebas, correcciones y validaciones autorizadas.

No limitarse a elaborar otro plan.

No repetir componentes ya implementados.

Al finalizar presentar:

1. Matriz exacta de los 50 casos.
2. Casos PASS, FAIL, NOT RUN, BLOCKED y NOT APPLICABLE.
3. Evidencia de FSM, IA y campañas no autorizadas.
4. Evidencia de privilegios de nexo_receive.
5. Evidencia de cero despachos.
6. Evidencia de restricciones de egreso.
7. Validación TLS y proxy.
8. Validación de redacción del Verify Token.
9. Estado de la trazabilidad histórica.
10. Nuevo manifiesto local.
11. Estado de tsconfig.tsbuildinfo.
12. Resultados completos de regresión.
13. Revisión adversarial.
14. Archivos modificados.
15. Migraciones adicionales, si existen.
16. Requisitos pendientes del entorno real.
17. Riesgos residuales.
18. Estado Git.
19. GO o NO-GO técnico de Fase 04.4-B.
20. GO o NO-GO para solicitar autorización de recepción real.

Detenerse después de completar esta ronda.

No crear un checkpoint nuevo sin autorización posterior.

No conectar con Meta, aunque los resultados sean satisfactorios.

### L2 — Before the first repository write

- On `feature/whatsapp-controlled-pilot`; HEAD and reference tag are both `23747b93cedb18585495b20d84c5bacd2fe17c3d`. Captured 30 modified tracked paths, 19 non-ignored untracked paths, zero staged paths. Manifest `/tmp/nexo-044b1-inventory-sI9dLd/sha256-local.txt` has 49 entries and SHA-256 `cc868b0a44ec507a819de0da9c60e296b3804fca24f36fa86a490565b546f985`.
- The previous historical manifest is not present in the accessible named Nexo scratch locations. `frontend/tsconfig.tsbuildinfo` is tracked: index/checkpoint object `56fe8a2842e12b3852a611a33725086ad5907ddf`, live object `7ae4be4d354a922250e4bdf195be4172819c29e7`. No restore performed.
- Engram tools are not available in the current tool inventory; this file is the durable tracking source.

### L3 — Local verification (2026-12-05)

- T2: job 29 observed the failed child TAP test reaching fixture startup; job 31 rejected before startup (inner TAP exit 1, wrapper exit 0), then passed 10/10 TAP, 45 HTTP responses and dual-stack host sink controls. Raw fixture logs stay in memory.
- T3/T4: jobs 30, 32–36 cover frontend (675/675, 4 structure checks), backend (1792/1792, 75/75 PostgreSQL legacy), SaaS (122/122, populated upgrade 61/61 repeated), isolated process restart, and 4/4 final targeted changes; final lint identities unchanged (14 warnings, zero errors). The 50 source IDs and named observations are catalogued in the matrix. The historical manifest is still unavailable.

### L4 — Final reconciliation (2026-12-05)

- Job 37 validated the final backend fixture by SHA-256 and passed 1792/1792 backend, 122/122 SaaS, and 75/75 legacy PostgreSQL. The isolated frontend remained 675/675 plus 4/4 structural. The matrix distinguishes 48 `PASS` from two exact scenarios `NOT RUN` (#20 and #30); all 24 real cases remain `NOT RUN`.
- Independent final review reported partial evidence without causal HIGH/CRITICAL before a quota stop. Native preflight stopped at `lens_context_budget_exceeded` with no authority or receipt. No retry, commits, or review-scope workaround.
- Pre-edit manifest reconciled from the durable copy: 35 byte-identical paths, 14 authorized edits, 13 new paths, zero staged. Existing migrations and the generated TypeScript artifact are unchanged. Both decisions are NO-GO: incomplete technical acceptance in simulation and unverified target controls for real reception. No activation or checkpoint.
