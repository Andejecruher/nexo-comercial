# Phase 04.4-B — Isolated Inbound Gateway
Base: feature/whatsapp-controlled-pilot at 23747b93cedb18585495b20d84c5bacd2fe17c3d; local dry-run implementation only.
Constraints: no Meta, real secrets, external callback, dispatch, commits, push, production, Phase 05, or modification of validated migrations.

## Specs

- S1: “Preservar byte por byte los diez cambios locales preexistentes.” “No realizar commits ni push.” “No modificar migraciones validadas.”
- S2: “El perfil SaaS solo monta un POST de simulación restringido a loopback.” “No existe un GET aislado para verificar el desafío del webhook de Meta.” “El inicializador del piloto en seco exige habilitar send.” “La recepción real no puede activarse independientemente del despacho.”
- S3: “Implementar un punto de entrada específico para el receptor SaaS.” “El receptor no debe compartir rutas ambiguas, credenciales o contexto con el webhook legacy.” “Mantener el nuevo receptor externo deshabilitado por defecto.”
- S4: “Implementar el contrato de verificación del webhook conforme a la documentación oficial vigente de Meta.” “No devolver ni registrar el Verify Token.” “No utilizar la verificación GET como autorización para procesar eventos POST.”
- S5: “Reutilizar el mecanismo de validación de firmas existente.” “Validación de firma antes de realizar efectos empresariales.” “No intentar múltiples secretos arbitrariamente hasta encontrar una firma válida.”
- S6: “No responder exitosamente a un evento nuevo antes de confirmar la persistencia requerida.” “Si el commit no puede confirmarse, no emitir un ACK incorrecto.” “Si Pub/Sub falla, los eventos persistidos deben poder recuperarse.” “No reintroducir AV-03 al montar el nuevo receptor.”
- S7: “Refactorizar el inicializador del piloto para admitir una modalidad exclusivamente de recepción.” “La inicialización debe poder completarse con send deshabilitado.” “No abrir send temporalmente.” “No iniciar workers de despacho como efecto secundario del arranque.”
- S8: “La modalidad de recepción debe bloquear el envío mediante múltiples capas.” “No permitir que un mensaje entrante desencadene indirectamente un despacho.”
- S9: “Definir explícitamente el tratamiento de mensajes entrantes provenientes de contactos no autorizados para el piloto.” “No confundir automáticamente la lista de destinatarios salientes con una autorización de ingreso.” “No exponer mensajes de terceros en la bandeja del piloto.”
- S10: “Distinguir entre: Suspensión del despacho. Suspensión de nuevos ingresos. Recepción de recibos anteriores. Procesamiento de eventos ya persistidos. Consulta autorizada. Verificación del desafío.” “Mantener cero despachos aunque falle la confirmación del kill-switch.” “No alterar las cuotas existentes ni reiniciarlas al cambiar de modalidad.”
- S11: “Integrar el receptor con: Inbox durable. Deduplicación. Batching. Claims. Contactos. Conversaciones canónicas. Tickets. Mensajes. Metadatos. No leídos. Realtime autorizado.” “No permitir descargas reales de medios ni llamadas a proveedores de IA.”
- S12: “Utilizar PostgreSQL real cuando corresponda.” “Utilizar Pub/Sub emulado y proveedor simulado.” “Instrumentar las pruebas para demostrar cero llamadas externas y cero despachos efectivos durante la recepción.” Execute the 50 named verification, reception, separation, isolation and regression cases.
- S13: “Comparar los resultados con el checkpoint 23747b93.” “Mantener las 14 advertencias heredadas documentadas.” “No introducir advertencias nuevas.”
- S14: “Realizar una revisión adversarial de solo lectura.” “Corregir los hallazgos HIGH y CRITICAL dentro del alcance autorizado.” “No declarar generado un recibo nativo inexistente.”
- S15: Create the seven named new pilot deliverables and update the six named existing pilot documents. “Mantener los 24 casos reales como no ejecutados.” “Documentar por separado los casos adicionales ejecutados en simulación.”
- S16: “Ejecutar la implementación y validación en seco del receptor aislado.” “No limitarse a generar otro documento de diseño.” “Detenerse después de completar esta intervención.” “No activar Meta real, aunque el resultado sea GO.”

## Tasks

- [x] T1 S1–S6 · explore/inline: preserve baseline, map effective architecture, establish root cause and minimal design · commit: prohibited.
- [x] T2 S3–S11 · inline/worker: implement SaaS GET/POST receiver and receive-only capability separation · commit: prohibited.
- [ ] T3 S6–S12 · inline: admission, durability, fault recovery, receive-only and zero Outbox verified; explicit FSM/AI/campaign configuration cases still lack full proof · commit: prohibited.
- [x] T4 S12–S13 · inline: run focused and integral validation against the checkpoint; completeness of individual scenarios tracked in T3 · commit: prohibited.
- [x] T5 S14 · verifier: independent adversarial review and HIGH corrections; no native receipt · commit: prohibited.
- [x] T6 S15–S16 · inline: reconcile deliverables, NO-GO and local Git; historical hashes remain a separate dependency · commit: prohibited.

## Log

### L1 — Authorization (verbatim)

# Nexo Comercial — Fase 04.4-B: Isolated Inbound Gateway

## 1. Autorización explícita

Se autoriza diseñar, implementar y verificar en seco un receptor SaaS aislado para WhatsApp.

El objetivo es permitir posteriormente la recepción controlada de mensajes reales sin habilitar capacidades de envío.

Esta autorización no permite conectar con Meta real, registrar un callback externo, configurar secretos reales ni enviar mensajes.

Se mantiene NO-GO para el piloto real, Fase 05 y producción.

## 2. Checkpoint de referencia

- Rama: feature/whatsapp-controlled-pilot.
- SHA: 23747b93cedb18585495b20d84c5bacd2fe17c3d.
- Etiqueta: saas-phase-04-pilot-ready.
- 42 archivos registrados.
- Diez cambios locales preexistentes preservados.
- Sin push.

Línea base:

- 1764 pruebas backend.
- 673 pruebas frontend.
- 86 pruebas SaaS.
- 75 pruebas PostgreSQL legacy.
- Cuatro controles estructurales.
- Cero omisiones.
- 14 advertencias heredadas.
- Prisma, migraciones, upgrade poblado, RLS, aislamiento del pool, tipado, lint y builds satisfactorios.
- H1–H4 preservados.
- JD-01 y AV-01–AV-03 corregidos.
- P43-R01–P43-R03 corregidos.
- Recibo nativo no generado.
- 24 casos reales pendientes.

## 3. Documentación obligatoria

Consultar:

docs/multi-tenant-refactor/11-phase-04/pilot/

- PILOT_CHECKPOINT_REPORT.md
- PILOT_PREFLIGHT_CHECKLIST.md
- PILOT_EXECUTION_RUNBOOK.md
- PILOT_CONCURRENCY_REMEDIATION_REPORT.md
- PILOT_HARDENING_REPORT.md
- PILOT_READINESS_REPORT.md
- META_TEST_ENVIRONMENT.md
- LIVE_TEST_MATRIX.md
- CONTROLLED_PILOT_PLAN.md
- PILOT_SECURITY_REQUIREMENTS.md
- WEBHOOK_ADMISSION_VALIDATION.md
- KILL_SWITCH_VALIDATION.md
- PILOT_QUOTA_VALIDATION.md

Consultar también los contratos existentes de webhooks, Inbox, procesamiento de eventos y disponibilidad operativa.

Contrastar la documentación contra el código efectivo.

No repetir las auditorías generales ni las remediaciones completadas.

## 4. Bloqueos que deben resolverse

El preflight identificó:

1. El perfil SaaS solo monta un POST de simulación restringido a loopback.
2. No existe un GET aislado para verificar el desafío del webhook de Meta.
3. El inicializador del piloto en seco exige habilitar send.
4. La recepción real no puede activarse independientemente del despacho.

Resolver estos bloqueos sin utilizar el webhook legacy como atajo ni ampliar temporalmente permisos de envío.

## 5. Principios arquitectónicos

Separar explícitamente:

- Verificación del webhook.
- Recepción de eventos.
- Persistencia.
- Procesamiento de mensajes entrantes.
- Consulta de conversaciones.
- Realtime.
- Procesamiento multimedia.
- Creación de solicitudes de envío.
- Workers de despacho.
- Egreso hacia proveedores externos.

No asumir que la recepción necesita habilitar send.

Reutilizar la infraestructura de seguridad, resolución, Inbox, batching y persistencia existente.

No duplicar motores de procesamiento.

No modificar globalmente el perfil legacy.

Mantener el estado inicial cerrado.

## 6. Análisis focalizado

Inspeccionar:

- Bootstrap del perfil SaaS.
- Registro de rutas.
- Configuración de perfiles.
- Inicializador del piloto.
- Feature gates.
- Endpoint de simulación.
- Webhook legacy.
- Resolver de contexto WhatsApp.
- Validación de firma.
- Captura del raw body.
- Inbox.
- Batching.
- Workers.
- Pub/Sub.
- Polling.
- Outbox.
- Adaptador del proveedor.
- Credenciales.
- Controles de egreso.
- Kill-switch.

Identificar las dependencias exactas que obligan al inicializador a requerir send.

Determinar si es suficiente refactorizar la validación de capacidades existente o si se necesita un nuevo perfil operativo.

Preferir la solución mínima que proporcione garantías verificables.

## 7. Receptor SaaS independiente

Implementar un punto de entrada específico para el receptor SaaS.

El receptor no debe compartir rutas ambiguas, credenciales o contexto con el webhook legacy.

Mantener el endpoint de simulación restringido a su ámbito actual.

No convertir el endpoint de simulación en un endpoint público.

Definir rutas según las convenciones reales del repositorio.

Como referencia conceptual:

- GET: verificación del desafío.
- POST: recepción autenticada de eventos.

Los métodos podrán compartir una ruta SaaS específica si resulta compatible con el contrato del proveedor.

Mantener el nuevo receptor externo deshabilitado por defecto.

Probarlo exclusivamente mediante fixtures, servidor local y solicitudes simuladas.

No registrar callbacks ante Meta.

## 8. GET — Verificación del desafío

Implementar el contrato de verificación del webhook conforme a la documentación oficial vigente de Meta.

Verificar los requisitos utilizando:

https://developers.facebook.com/docs/graph-api/webhooks/getting-started/

Contemplar:

- hub.mode.
- hub.verify_token.
- hub.challenge.
- Integración de prueba autorizada.
- Disponibilidad técnica.
- Configuración incompleta.
- Token incorrecto.
- Parámetros ausentes o inválidos.

Garantizar que una solicitud válida únicamente devuelve el desafío esperado.

Una solicitud inválida debe rechazarse conforme al contrato definido.

No devolver ni registrar el Verify Token.

No utilizar la verificación GET como autorización para procesar eventos POST.

No crear tenants, líneas, membresías o integraciones durante el desafío.

No habilitar el despacho como efecto secundario de una verificación exitosa.

Utilizar exclusivamente secretos ficticios durante las pruebas.

## 9. POST — Recepción autenticada

Reutilizar el mecanismo de validación de firmas existente.

Verificar el contrato vigente de Meta antes de implementar cambios.

Garantizar:

- Captura del cuerpo original.
- Validación de firma antes de realizar efectos empresariales.
- Identificación inequívoca de la aplicación.
- Resolución segura de WABA.
- Resolución de línea.
- Resolución de tenant.
- Consistencia del ámbito del piloto.
- Rechazo de integraciones desconocidas.
- Rechazo de asociaciones ambiguas.
- Rechazo de líneas no autorizadas.
- Validación del estado de integración.
- Límites de tamaño del payload.
- Tratamiento controlado de errores.

No confiar en tenantId incluido en el cuerpo HTTP.

No intentar múltiples secretos arbitrariamente hasta encontrar una firma válida.

La búsqueda preliminar de configuración debe utilizar privilegios mínimos.

No acceder globalmente a conversaciones, contactos o mensajes para resolver la integración.

## 10. Preservación de AV-03

Reutilizar las garantías de admisión HTTP verificadas.

Mantener:

- Timeout de adquisición de conexiones.
- Límites efectivos de consultas PostgreSQL.
- Cancelación efectiva de consultas bloqueadas.
- Recuperación del pool.
- Transacciones.
- Deduplicación.
- Persistencia durable antes de ACK.
- Tratamiento de commits desconocidos.
- Recuperación mediante polling.

No responder exitosamente a un evento nuevo antes de confirmar la persistencia requerida.

Si el commit no puede confirmarse, no emitir un ACK incorrecto.

Si se pierde la respuesta después de confirmar el commit, el reintento debe deduplicarse.

Si Pub/Sub falla, los eventos persistidos deben poder recuperarse.

No reintroducir AV-03 al montar el nuevo receptor.

## 11. Inicializador independiente de send

Refactorizar el inicializador del piloto para admitir una modalidad exclusivamente de recepción.

La inicialización debe poder completarse con send deshabilitado.

No abrir send temporalmente.

No iniciar workers de despacho como efecto secundario del arranque.

No requerir credenciales de mensajería saliente cuando no sean necesarias para la recepción de texto.

Mantener deshabilitado el procesamiento multimedia que requiera acceder al proveedor hasta contar con autorización independiente.

No habilitar automáticamente una modalidad real al detectar credenciales presentes.

Evaluar una representación explícita de capacidades operativas.

Por ejemplo:

- Disabled.
- Simulation.
- Receive-only.
- Controlled-dispatch.

Estos nombres son conceptuales y deben adaptarse a la arquitectura existente.

Evitar introducir estados redundantes o combinaciones de configuración contradictorias.

## 12. Garantía de cero despachos

La modalidad de recepción debe bloquear el envío mediante múltiples capas.

Verificar:

- Ausencia de rutas operativas de envío habilitadas.
- Rechazo de solicitudes directas de despacho.
- Ausencia de consumidores de Outbox de envío.
- Ausencia de polling de despacho.
- Ausencia de workers de envío.
- Bloqueo del adaptador de proveedor.
- Ausencia de reintentos automáticos de envío.
- Ausencia de respuestas automáticas.
- Ausencia de agentes IA.
- Ausencia de campañas.
- Ausencia de llamadas externas al proveedor.

Inspeccionar los mecanismos de respuesta automática, FSM y handoff que puedan generar trabajos salientes al recibir mensajes.

No eliminar esos mecanismos legacy.

Mantenerlos bloqueados en el receptor SaaS de solo recepción.

No permitir que un mensaje entrante desencadene indirectamente un despacho.

Preparar controles de egreso de infraestructura para el futuro entorno aislado, sin desplegarlos externamente.

Si alguna capa no puede garantizarse en el entorno actual, documentarla como requisito pendiente.

## 13. Ámbito autorizado del piloto

Preservar:

- Un tenant autorizado.
- Una WABA.
- Una línea.
- Hasta dos contactos de prueba.
- Identidad inequívoca del operador.
- Separación de credenciales.
- Cuotas existentes.
- Kill-switch.
- Auditoría.

Definir explícitamente el tratamiento de mensajes entrantes provenientes de contactos no autorizados para el piloto.

No confundir automáticamente la lista de destinatarios salientes con una autorización de ingreso.

El piloto de recepción debe contar con una política restrictiva y verificable para remitentes de prueba.

No exponer mensajes de terceros en la bandeja del piloto.

No generar respuestas automáticas a remitentes fuera del ámbito autorizado.

## 14. Kill-switch y controles de recepción

Preservar P43-R01, P43-R02 y P43-R03.

Distinguir entre:

- Suspensión del despacho.
- Suspensión de nuevos ingresos.
- Recepción de recibos anteriores.
- Procesamiento de eventos ya persistidos.
- Consulta autorizada.
- Verificación del desafío.

Documentar el comportamiento de cada capacidad ante suspensión.

Mantener cero despachos aunque falle la confirmación del kill-switch.

El receptor no debe depender de que el piloto esté armado para enviar mensajes.

No alterar las cuotas existentes ni reiniciarlas al cambiar de modalidad.

Preservar la suspensión automática ante unknown para la futura etapa de despacho.

## 15. Procesamiento entrante

Integrar el receptor con:

- Inbox durable.
- Deduplicación.
- Batching.
- Claims.
- Contactos.
- Conversaciones canónicas.
- Tickets.
- Mensajes.
- Metadatos.
- No leídos.
- Realtime autorizado.

Reutilizar los contratos actuales.

Garantizar que los eventos de recepción no creen trabajos salientes no autorizados.

Los mensajes deberán aparecer en la bandeja del tenant y línea correctos.

No permitir descargas reales de medios ni llamadas a proveedores de IA.

Definir cómo se representan los adjuntos pendientes cuando la descarga no está disponible.

## 16. Pruebas obligatorias

### Verificación GET

1. Desafío válido.
2. Verify Token incorrecto.
3. Modo incorrecto.
4. Challenge ausente.
5. Configuración incompleta.
6. Receptor deshabilitado.
7. Ausencia de secretos en logs.
8. Ausencia de activación de send.

### Recepción POST

9. Firma válida.
10. Firma inválida.
11. Cuerpo alterado.
12. Integración desconocida.
13. WABA incorrecta.
14. Línea incorrecta.
15. Tenant fuera del ámbito.
16. Remitente no autorizado.
17. Payload duplicado.
18. Payload con múltiples eventos.
19. Persistencia antes de ACK.
20. Commit no confirmado.
21. Bloqueo PostgreSQL.
22. Saturación del pool.
23. Fallo Pub/Sub.
24. Recuperación mediante polling.

### Separación operativa

25. Inicialización con send deshabilitado.
26. Recepción con send deshabilitado.
27. Consulta de mensajes recibidos.
28. Intento directo de envío desde API.
29. Intento de despacho desde servicio interno.
30. Intento de ejecutar worker de envío.
31. Trabajo Outbox pendiente previo.
32. Reinicio del proceso.
33. Cambio de modalidad concurrente.
34. Suspensión manual.
35. Suspensión no confirmada.
36. Evento entrante que normalmente dispararía una respuesta automática.
37. Agente IA configurado pero no autorizado.
38. Campaña configurada pero no autorizada.
39. Intento de llamada externa desde el receptor.

### Aislamiento y regresiones

40. Aislamiento entre tenants.
41. Aislamiento entre líneas.
42. Acceso restringido a conversaciones.
43. RLS con rol runtime.
44. Aislamiento del pool.
45. Preservación de H1–H4.
46. Preservación de JD-01.
47. Preservación de AV-01–AV-03.
48. Preservación de P43-R01–P43-R03.
49. Regresiones del webhook legacy.
50. Regresiones del endpoint de simulación.

Utilizar PostgreSQL real cuando corresponda.

Utilizar Pub/Sub emulado y proveedor simulado.

Instrumentar las pruebas para demostrar cero llamadas externas y cero despachos efectivos durante la recepción.

No limitar las pruebas a verificar que send aparece deshabilitado en configuración.

## 17. Validación integral

Ejecutar:

- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- Tipado.
- Lint.
- Ambos builds.
- Pruebas backend.
- Pruebas frontend.
- Pruebas SaaS con PostgreSQL real.
- Pruebas PostgreSQL legacy.
- Controles estructurales.
- Pruebas de webhooks.
- Pruebas de admisión.
- Pruebas de cero despachos.
- Pruebas de recuperación.
- RLS.
- Aislamiento del pool.

Comparar los resultados con el checkpoint 23747b93.

Mantener las 14 advertencias heredadas documentadas.

No introducir advertencias nuevas.

No modificar arbitrariamente timeouts para conseguir resultados satisfactorios.

## 18. Revisión independiente

Realizar una revisión adversarial de solo lectura.

Buscar especialmente:

- Bypass de send deshabilitado.
- Inicialización accidental de workers.
- Respuestas automáticas.
- Rutas alternativas de despacho.
- Egreso externo no autorizado.
- Confusión entre perfiles.
- Validación incorrecta del desafío.
- Exposición del Verify Token.
- Validación incorrecta de firmas.
- ACK prematuro.
- Pérdida de eventos.
- Fugas entre tenants.
- Fugas entre líneas.
- Regresiones AV-03.
- Regresiones de cuotas y kill-switch.

Corregir los hallazgos HIGH y CRITICAL dentro del alcance autorizado.

No declarar generado un recibo nativo inexistente.

No intentar eludir las restricciones de Daybreak.

## 19. Migraciones

Preferir reutilizar el esquema existente.

Si se necesita una migración adicional para representar las capacidades operativas, justificarla.

No modificar migraciones previamente validadas.

No alterar las restricciones de RLS.

Verificar instalación desde cero y upgrade poblado.

## 20. Entregables

Crear dentro de:

docs/multi-tenant-refactor/11-phase-04/pilot/

- ISOLATED_INBOUND_GATEWAY_DESIGN.md
- WEBHOOK_CHALLENGE_VALIDATION.md
- RECEIVE_ONLY_INITIALIZATION.md
- ZERO_DISPATCH_GUARANTEES.md
- INBOUND_GATEWAY_TEST_RESULTS.md
- INBOUND_GATEWAY_SECURITY_REVIEW.md
- RECEIVE_ONLY_READINESS_REPORT.md

Actualizar:

- PILOT_READINESS_REPORT.md
- PILOT_PREFLIGHT_CHECKLIST.md
- PILOT_EXECUTION_RUNBOOK.md
- LIVE_TEST_MATRIX.md
- META_TEST_ENVIRONMENT.md
- PILOT_SECURITY_REQUIREMENTS.md

Mantener los 24 casos reales como no ejecutados.

Documentar por separado los casos adicionales ejecutados en simulación.

## 21. Criterios de aceptación

Solo recomendar GO técnico para solicitar autorización de recepción real cuando:

- El GET de desafío exista y funcione en pruebas locales.
- El POST SaaS autentique correctamente los eventos.
- El receptor sea independiente del webhook legacy.
- El inicializador funcione con send deshabilitado.
- La recepción de texto funcione sin credenciales de despacho.
- AV-03 permanezca corregido.
- Los eventos se persistan antes de confirmar su recepción.
- Los mensajes aparezcan en la bandeja correcta.
- Exista evidencia de cero despachos.
- Exista evidencia de cero llamadas externas durante las pruebas.
- Las cuotas y el kill-switch conserven sus garantías.
- Las regresiones sean satisfactorias.
- No existan hallazgos HIGH o CRITICAL pendientes.
- El receptor externo permanezca deshabilitado por defecto.

Este GO técnico no autoriza registrar webhooks, configurar secretos reales ni conectar con Meta.

## 22. Restricciones

- No utilizar Meta real.
- No configurar secretos reales.
- No registrar callbacks externos.
- No exponer públicamente el receptor.
- No enviar mensajes reales.
- No descargar multimedia real.
- No abrir temporalmente send.
- No utilizar el webhook legacy como atajo.
- No habilitar campañas.
- No habilitar agentes IA.
- No iniciar Fase 05.
- No acceder a producción.
- No generar costos.
- No modificar migraciones validadas.
- No realizar commits ni push.
- Preservar byte por byte los diez cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 23. Instrucción final

Ejecutar la implementación y validación en seco del receptor aislado.

No limitarse a generar otro documento de diseño.

Realizar las correcciones, pruebas y revisión independiente.

Presentar:

1. Causa raíz de la dependencia de send.
2. Diseño efectivo del receptor.
3. Rutas GET y POST.
4. Validación del desafío.
5. Validación de firmas.
6. Inicialización de solo recepción.
7. Evidencia de cero despachos.
8. Evidencia de cero llamadas externas.
9. Preservación de AV-03.
10. Preservación de cuotas y kill-switch.
11. Archivos modificados.
12. Migraciones adicionales, si existen.
13. Resultados completos de pruebas.
14. Revisión independiente.
15. Riesgos residuales.
16. Requisitos del entorno pendientes.
17. Estado de Git.
18. Recomendación GO o NO-GO para solicitar autorización de recepción real.

Detenerse después de completar esta intervención.

No activar Meta real, aunque el resultado sea GO.

### L2 — Baseline and provider-contract evidence

- Observed HEAD `23747b93cedb18585495b20d84c5bacd2fe17c3d` on `feature/whatsapp-controlled-pilot`; no Git write commands run.
- Observed 13 pre-existing local entries (12 modified tracked files and one untracked Phase 04.4-A task), rather than the ten stated in L1. All 13 were copied byte-for-byte with SHA-256 manifests to `/tmp/nexo-phase-04-4-b-baseline`; all will be protected.
- Retrieved the authorized public Meta Webhooks Getting Started document for offline reference. It requires `hub.mode=subscribe`, matching `hub.verify_token`, and returning `hub.challenge`; event signatures are `X-Hub-Signature-256: sha256=<HMAC-SHA256(raw payload, app secret)>`. No Meta application, callback, credential, or event endpoint was contacted.
- Memory/Engram tools are not active in this session; this repository task document is the available tracking source.

### L3 — Implementation and regression evidence

- Root cause confirmed in migration 19: pilot designation requires `g.send`; the simulation composition always starts `batches`, `dispatch`, `receipts`, and `media`. Durable inbox admission itself depends only on `receive`.
- Official Meta contract confirmed from the authorized public Getting Started page: exact verify-token match and challenge echo for GET; HMAC-SHA256 over raw payload with `X-Hub-Signature-256` for POST.
- Initial receive-only unit RED observed: missing `receive-only-ingress` module. Focused GREEN: 24/24 ingress/credential tests plus 3/3 composition checks; backend typecheck passed at that checkpoint.
- Frontend candidate: 4/4 structural checks and 673/673 tests in 109 files; typecheck, lint, and production build passed. Two initial build-runner mount failures were diagnosed as dependency symlink layout issues, not candidate regressions; the image-workspace build passed.
- Independent legacy PostgreSQL verification: Prisma validate/generate passed, 60 migrations applied from scratch, 12/12 suites and 75/75 tests with zero skips. PostgreSQL 16 and Pub/Sub emulator shared isolated loopback only; no published ports; disposable containers removed. Logs: `/tmp/nexo-odd-legacy-WuZ5bMYQ`.
- All 13 protected local entries retained their original SHA-256 values when checked during implementation.

### L4 — Resume after session quota interruption

- Retained the Phase 04.4-B working tree on `23747b9`; no commits or push authorized. The earlier `/tmp/nexo-phase-04-4-b-baseline` manifest was not found in the current environment; historical byte-for-byte comparison remains unverified for this session.
- Independent source-only review identified two HIGH findings (unscoped batch processing with a dispatch-capable role, and a non-atomic designation/admission boundary with an unchecked incoming backlog) and three MEDIUM findings (simulation scope under suspension, realtime/mark-read integration, and prior receipts). See `INBOUND_GATEWAY_SECURITY_REVIEW.md`. T2/T5 remain open.
- Started isolated PostgreSQL/Pub/Sub and backend validation on the pre-correction candidate snapshot. This run is baseline evidence, not a final pass.
- Correction evidence: isolated `nexo_receive` role and pilot-scoped batch ports replace the global worker. Tenant fences precede the admission mode check; simulation remains available to unrelated tenants. Fenced contact creation handles sender rotation without dropping prior ACKed events; pre-existing visible history is rejected rather than inferred from mutable CRM contact data. Scope worker observed RED on the history and rotation rules, then 26/26 PostgreSQL receive-only tests passed.
- Integration runner failures were diagnosed: incorrect disposable cluster-name prefix, shared receive-only fixture leakage into P43, and empty-DB bootstrap rejected during upgrade. The runner and cleanup were corrected without weakening the tests; upgrade passed 51/51 focused tests, fresh candidate before realtime passed 1787/1787 backend and 112/112 SaaS with no omissions and 14 lint warnings. Prisma generated both clients; no schema diff on fresh or upgrade; preserved the two populated seed contacts on upgrade.
- The realtime worker was interrupted by quota after writing a partial change. Frontend formatting was corrected and verified in an offline scratch build: 4/4 structural, 675/675 frontend, typecheck, lint and build passed. The composed PostgreSQL route verified scoped read/mark-read, unread count 1 → 0, persisted-before-ACK and polling recovery, zero outgoing rows, and zero outbound `fetch` calls.
- Receipts are explicitly unsupported by the receive-only profile. Unit and dedicated SQL RED showed acceptance of a mixed receipt (204) and an unprocessed SQL receipt (1 admitted); GREEN rejects receipt-only and mixed requests (403 without persist/wake) and dedicated SQL entry (42501, zero Inbox rows). Simulation and controlled-dispatch receipt paths were unchanged in the independent review.
- Final dry suite evidence: backend 1792/1792, SaaS 119/119 (includes two observed tenant-lock orders), frontend 675/675, legacy PostgreSQL 75/75 from the initial execution and all four structural checks. Prisma validate/generate, both builds, RLS/pool, and 53/53 on the populated upgrade succeeded. Baseline lint comparison matched all 14 identities and positions; frontend lint clean. PID smoke passed with the default flag and two consecutively restarted receive-only processes on loopback, no designation.
- Independent source review closed both HIGH findings and checked the later receipt changes without new causal HIGH or CRITICAL findings. Native assessment was unavailable without declared untracked scope; no authority was started and no native receipt generated. The live matrix retains all 24 cases unexecuted.

### L5 — Dry checkpoint for handoff

- With the real loopback emulator rejecting the fixture topic, the composed test verified confirmed Inbox ACK, polling after profile recomposition, scoped mark-read, zero Outbox and zero `fetch` attempts outside the loopback broker. Final SaaS run: 14/14 suites, 119/119 tests with no skips and runner exit 0; upgrade 5 suites, 53/53. The dedicated focus run passed 6 selected fault/concurrency cases; the nonselected tests were covered in the full run.
- Checked all seven new documents and six required updates; `git diff --check` passed, index unchanged, baseline branch/SHA/tag unchanged; no validated migration edits. A generated frontend `tsconfig.tsbuildinfo` modification appeared during the interrupted frontend worker and was not overwritten without authorization. Historical protected-path hashes still need their original manifest.
- NO-GO for requesting live reception. Remaining gaps: separate configured-but-not-authorized FSM/AI/campaign fixture scenarios and actual target-host approval/egress, TLS, and token redaction controls. No real provider, outbound messaging, Phase 05, production, commit or push.
