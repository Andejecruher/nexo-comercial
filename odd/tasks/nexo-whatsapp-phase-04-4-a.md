# Phase 04.4-A — Pilot readiness checkpoint
Base: feature/whatsapp-controlled-pilot at e384978f0589886242c41dd7125abdb87db09de8; exactly one authorized local checkpoint, no push.
Method: Git archive + existing private test images, PostgreSQL 16 and Pub/Sub emulator; evidence-only pilot preparation.

## Specs

- S1: “Preservar byte por byte los diez cambios locales preexistentes.” “feat(whatsapp): harden controlled pilot admission quotas and emergency suspension” “saas-phase-04-pilot-ready”.
- S2: “Validar el contenido exacto del commit mediante un archivo Git o worktree aislado.” “No declarar validado el checkpoint si depende de cambios no registrados.”
- S3: “Preparar una comprobación reproducible de configuración que valide” the listed preflight conditions. “No declarar una credencial funcional únicamente porque existe una variable de entorno.”
- S4: “Preparar una primera etapa real exclusivamente de recepción.” “Si la arquitectura actual no permite separar estas capacidades de manera segura, documentar el bloqueo y solicitar autorización antes de modificarla sustancialmente.”
- S5: “Revisar los 24 casos preparados en LIVE_TEST_MATRIX.md.” “No marcar ningún caso real como ejecutado.” Document suspension contingencies and distinguish technical readiness from external permission.

## Tasks

- [x] T1 S1/S2 · inline: scope, protected hashes, commit, isolated validation, annotated tag.
- [x] T2 S3 · delegated: inventory, safe credential guidance, reproducible offline preflight.
- [x] T3 S4/S5 · delegated: capabilities, staged matrix, controls and runbook.
- [x] T4 S1–S5 · inline: reconcile both deliverables and write exact checkpoint report/final gate.

## Log

### L1 — Authorization (verbatim)

# Nexo Comercial — Fase 04.4-A: Pilot Readiness Checkpoint

## 1. Autorización explícita

Se aprueba técnicamente el cierre de Fase 04.3.1.

Se autoriza crear un checkpoint Git local del candidato corregido y completar la preparación técnica del entorno del piloto controlado.

No se autoriza todavía:

- Activar webhooks externos.
- Configurar credenciales reales.
- Enviar mensajes reales.
- Descargar multimedia real.
- Iniciar Fase 05.
- Acceder a producción.

## 2. Estado verificado

- Rama: feature/whatsapp-controlled-pilot.
- HEAD: e384978f0589886242c41dd7125abdb87db09de8.
- Etiqueta anterior: saas-phase-04-simulation-validated.
- P43-R01 corregido y reproducido con PostgreSQL real.
- P43-R02 corregido y reproducido en ambos sentidos.
- P43-R03 corregido y verificado.
- JD-01 y AV-01–AV-03 mantienen sus garantías.
- Migración aditiva 19 incorporada.
- Migraciones anteriores 00–18 preservadas durante la remediación.
- 1764 pruebas backend.
- 673 pruebas frontend.
- 86 pruebas SaaS.
- 75 pruebas PostgreSQL legacy.
- Cuatro controles estructurales.
- Cero omisiones.
- 14 advertencias heredadas de backend.
- Advertencia nueva de telemetría eliminada.
- Dos revisores independientes sin hallazgos pendientes.
- Recibo nativo no generado.
- Diez cambios locales preexistentes preservados.
- 24 casos reales pendientes de ejecución.

## 3. Documentación prioritaria

Consultar:

docs/multi-tenant-refactor/11-phase-04/pilot/

- PILOT_CONCURRENCY_REMEDIATION_REPORT.md
- PILOT_HARDENING_REPORT.md
- PILOT_READINESS_REPORT.md
- CONTROLLED_PILOT_PLAN.md
- META_TEST_ENVIRONMENT.md
- LIVE_TEST_MATRIX.md
- PILOT_SECURITY_REQUIREMENTS.md
- AVAILABILITY_RISK_ASSESSMENT.md
- OBSERVABILITY_AND_KILL_SWITCH.md
- PILOT_ROLLBACK_PLAN.md

Consultar también el informe general de Fase 04.

No repetir las auditorías ni las remediaciones ya completadas.

## 4. Checkpoint Git autorizado

Identificar los cambios correspondientes a:

- Preparación documental del piloto.
- Fase 04.3.
- Fase 04.3.1.
- Migraciones aditivas correspondientes.
- Controles de admisión HTTP.
- Lista autorizada de destinatarios.
- Cuotas.
- Kill-switch.
- Correcciones de concurrencia.
- Telemetría.
- Pruebas.
- Documentación.

Preservar byte por byte los diez cambios locales preexistentes.

Excluir secretos, credenciales, entornos privados y artefactos generados.

Revisar el diff preparado antes del commit.

Crear un commit local con el mensaje:

feat(whatsapp): harden controlled pilot admission quotas and emergency suspension

Validar el contenido exacto del commit mediante un archivo Git o worktree aislado.

Comprobar que las garantías no dependan de archivos locales excluidos.

Una vez validado, crear la etiqueta anotada:

saas-phase-04-pilot-ready

La etiqueta identifica preparación técnica para un piloto, no una validación real de Meta.

No mover etiquetas existentes.

No modificar main.

No realizar push.

## 5. Validación del checkpoint

Ejecutar:

- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- RLS.
- Aislamiento del pool.
- H1–H4.
- JD-01.
- AV-01–AV-03.
- P43-R01–P43-R03.
- Pruebas backend.
- Pruebas frontend.
- Pruebas SaaS con PostgreSQL real.
- Pruebas PostgreSQL legacy.
- Controles estructurales.
- Tipado.
- Lint.
- Ambos builds.

Comparar contra la línea base reportada.

No declarar validado el checkpoint si depende de cambios no registrados.

## 6. Inventario de requisitos del entorno real

Recuperar los requisitos efectivos de META_TEST_ENVIRONMENT.md.

Identificar qué elementos existen y cuáles necesitan intervención del usuario:

- Aplicación Meta de prueba.
- WABA de prueba.
- Número o línea de prueba.
- Identificador de aplicación.
- Identificador WABA.
- Phone number ID.
- App secret.
- Verify token.
- Access token.
- Permisos del token.
- Vigencia del token.
- Tenant exclusivo.
- Operador autorizado.
- Destinatarios de prueba.
- PostgreSQL aislado.
- Pub/Sub aislado.
- Almacenamiento aislado.
- Endpoint HTTPS.
- Observabilidad.
- Kill-switch.

No crear recursos externos.

No solicitar valores de secretos dentro del chat.

No guardar credenciales en archivos versionados.

Preparar instrucciones precisas para que el usuario configure los secretos mediante el mecanismo seguro existente.

Verificar los requisitos vigentes del proveedor utilizando documentación oficial cuando sea necesario.

## 7. Preflight del piloto

Preparar una comprobación reproducible de configuración que valide:

- Modo de ejecución.
- Separación del entorno productivo.
- Identidad del tenant.
- Integración autorizada.
- WABA autorizada.
- Línea autorizada.
- Operador autorizado.
- Lista de destinatarios.
- Cuotas.
- Estado de suspensión.
- Disponibilidad de PostgreSQL.
- Disponibilidad de almacenamiento.
- Disponibilidad de observabilidad.
- Ausencia de campañas activas.
- Ausencia de agentes IA activos.

La comprobación no debe enviar mensajes ni conectar con Meta sin autorización.

Debe distinguir entre configuración presente, configuración válida localmente y configuración verificada contra el proveedor.

No declarar una credencial funcional únicamente porque existe una variable de entorno.

## 8. Límites del piloto

Preservar los límites aprobados:

- Un tenant.
- Una WABA.
- Una línea.
- Hasta dos destinatarios autorizados.
- Un despacho simultáneo.
- Un intento por minuto.
- Diez intentos por día UTC.
- Suspensión al primer unknown.
- Sin reenvío automático de resultados desconocidos.
- Sin reactivación automática.

El estado inicial del piloto debe ser suspendido o deshabilitado.

No habilitar automáticamente tráfico real al proporcionar credenciales.

## 9. Separación de recepción y despacho

Verificar si los controles existentes permiten habilitar de forma independiente:

- Verificación del webhook.
- Recepción de eventos.
- Persistencia.
- Consulta del historial.
- Procesamiento multimedia.
- Despacho saliente.

Preparar una primera etapa real exclusivamente de recepción.

Durante esa etapa, el envío saliente deberá permanecer bloqueado de forma verificable.

Si la arquitectura actual no permite separar estas capacidades de manera segura, documentar el bloqueo y solicitar autorización antes de modificarla sustancialmente.

## 10. Matriz de ejecución real

Revisar los 24 casos preparados en LIVE_TEST_MATRIX.md.

Clasificarlos en:

- Preparación y preflight.
- Recepción real.
- Despacho real.
- Recibos.
- Multimedia.
- Controles operativos.
- Pruebas de fallo y recuperación.
- Casos que requieren múltiples líneas o tenants.

Identificar los casos que no pueden ejecutarse con una sola línea.

No considerar una prueba de aislamiento multilínea validada mediante un entorno que solamente dispone de una línea real.

Preservar evidencia de simulación como evidencia separada.

No marcar ningún caso real como ejecutado.

## 11. Condiciones de suspensión

Confirmar que el procedimiento operativo contempla suspensión ante:

- Primer resultado unknown.
- Despacho a destinatario no autorizado.
- Cuota excedida.
- Contexto empresarial inconsistente.
- Pérdida de eventos.
- Duplicación inesperada.
- Fallo de autorización.
- Exposición de secretos.
- Fallo de admisión HTTP.
- Incapacidad de verificar el estado del control.
- Cualquier indicio de acceso cruzado.

Documentar cómo verificar que la suspensión fue efectivamente persistida.

Si no puede confirmarse, mantener el estado no confirmado y aplicar el procedimiento de contingencia.

No afirmar que una suspensión revierte llamadas ya iniciadas ante Meta.

## 12. Entregables

Actualizar los documentos existentes y crear:

docs/multi-tenant-refactor/11-phase-04/pilot/

- PILOT_CHECKPOINT_REPORT.md
- PILOT_PREFLIGHT_CHECKLIST.md
- PILOT_EXECUTION_RUNBOOK.md

Incluir una guía de configuración para el usuario, sin valores de credenciales ni secretos.

## 13. Informe final

Presentar:

1. SHA del nuevo checkpoint.
2. Etiqueta.
3. Archivos incluidos y excluidos.
4. Resultados de validación del commit exacto.
5. Estado de los diez cambios locales.
6. Requisitos del entorno pendientes.
7. Configuración que debe proporcionar el usuario.
8. Separación entre recepción y despacho.
9. Matriz de casos reales por etapa.
10. Límites y mecanismos de suspensión.
11. Riesgos residuales.
12. Recomendación GO o NO-GO para solicitar autorización de recepción real.

## Restricciones finales

- No utilizar Meta real.
- No activar webhooks externos.
- No enviar mensajes.
- No configurar secretos reales.
- No acceder a producción.
- No realizar push.
- No iniciar Fase 05.
- No modificar migraciones validadas.
- No sobrescribir cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

Ejecutar el checkpoint y completar la preparación técnica.

Detenerse antes de activar cualquier integración externa.

Solicitar autorización explícita para iniciar Fase 04.4-B — Recepción controlada.
### L2 — Local execution and capability boundary

- SHA-256 verified ten protected paths and the prior migration files. Scoped/staged 42 paths (20 implementation/test/migration, 22 docs/previous logbooks); no secrets or generated artefacts. Reviewed staged exact path list, whitespace, modes and common secret patterns. Commit 23747b93cedb18585495b20d84c5bacd2fe17c3d, parent e384978f.
- The archived preflight SQL ran against the local populated-upgrade fixture with synthetic identifiers. Inspection returned missing scope/session, initially closed, RLS forced and inactive campaigns/AI. Runtime role was denied before reading tables. No credential values or real provider operation.
- The archive contains 24 unexecuted cases with stage and multi-line/WABA/tenant qualification. Real receipt remains NO-GO: ordinary SaaS has no wired external receiver; simulation has POST only and needs loopback; current singleton initializer requires send. A separate receive-only composition must prove zero outbound transport/route/worker and state gate, without temporarily enabling send or borrowing legacy.

### L3 — Verified close

- Exact archive egress-free checks: 1764 backend, 673 frontend, 86 SaaS, 75 legacy, 4 structural; no skips, 14 inherited lint warnings. Both Prisma validations/generations, 20 SaaS and 60 legacy fresh, seeded upgrade no drift, types/lints/builds, RLS, pool, H1–H4, JD-01, AV-01–03 and P43-R01–03. Positive isolated archived preflight SQL and negative runtime execution.
- Annotated tag saas-phase-04-pilot-ready at 23747b93cedb18585495b20d84c5bacd2fe17c3d; main/existing tags and the ten pre-existing paths unchanged, no push. Existing 00–19 migration hashes unchanged.
- NO-GO to request live receipt. Seek only separate authorization for dry receive-only composition (isolated challenge/receiver, no legacy bypass, no outbound route/worker/egress, durable send disabled from initialization). No credential setup, Meta operations, external resources or real cases.
