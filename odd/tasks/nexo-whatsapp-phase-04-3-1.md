# Phase 04.3.1 · Pilot concurrency and emergency safety
Base: feature/whatsapp-controlled-pilot at e384978f0589886242c41dd7125abdb87db09de8; preserve existing 17–18.
Method: one coherent additive PostgreSQL remediation, separate warning cleanup, all tests local; no commit.

## Specs
- S1 / P43-R03: “Ser idempotente.” “Validar la identidad y autorización vigente del operador.” “No depender de una versión de control que el operador no puede consultar.” “Si no puede confirmarse la suspensión, informar explícitamente su estado no confirmado.”
- S2 / P43-R01: “No asumir que adquirir un bloqueo refresca una instantánea existente.” Preserve “Un despacho en curso como máximo”, “Un intento por minuto”, “Diez intentos diarios UTC”.
- S3 / P43-R02: “Solo el ámbito expresamente autorizado puede operar.” “No implementar una migración automática de trabajos pendientes hacia otra línea o tenant.”
- S4: “Corregir la nueva advertencia de tipado introducida durante Fase 04.3.” “Preservar las 14 advertencias heredadas como línea base documentada.”
- S5: “Ejecutar primero las pruebas de reproducción de los tres hallazgos.” “Solicitar una nueva revisión adversarial de solo lectura sobre el candidato corregido.” “No realizar commits ni push.”

## Tasks
- [x] T1 S1–S3: inline single coordination unit (deliberately not separate writers: same locks, same SQL and fixture, unsafe seams); prove RED and GREEN.
- [x] T2 S4: inline, type annotation and privacy test.
- [x] T3 S5: isolated whole regression, independent functional and dual adversarial re-judgment, final documentation.

## Log
### L1 — Authorization (verbatim)

# Nexo Comercial — Fase 04.3.1: Pilot Concurrency & Emergency Safety

## 1. Autorización explícita

Se autoriza una ronda acotada de remediación para:

- Corregir el hallazgo HIGH confirmado del kill-switch.
- Reproducir y resolver el hallazgo relacionado con instantáneas antiguas y consumo de intentos.
- Reproducir y resolver el hallazgo relacionado con instantáneas antiguas y designación del ámbito del piloto.
- Corregir la nueva advertencia de tipado en telemetría.
- Ejecutar las validaciones y revisiones necesarias.

Se mantiene NO-GO para el piloto real, Fase 05 y producción.

No repetir la implementación completa de Fase 04.3.

## 2. Estado de referencia

- Rama: feature/whatsapp-controlled-pilot.
- HEAD: e384978f0589886242c41dd7125abdb87db09de8.
- Etiqueta base: saas-phase-04-simulation-validated.
- Migraciones aditivas 17–18 incorporadas durante el endurecimiento.
- 1761 pruebas backend superadas.
- 673 pruebas frontend superadas.
- 81 pruebas SaaS con PostgreSQL real.
- 75 pruebas PostgreSQL legacy.
- Cuatro controles estructurales.
- Sin omisiones.
- 14 advertencias heredadas de backend.
- Una nueva advertencia de tipado en telemetría.
- JD-01 corregido.
- AV-01 y AV-02 con recuperación verificada.
- AV-03 corregido.
- Tres hallazgos HIGH abiertos.
- Diez cambios locales preservados.
- Sin nuevos commits ni push.
- Los 24 casos reales del piloto permanecen sin ejecutar.

## 3. Documentación obligatoria

Consultar prioritariamente:

docs/multi-tenant-refactor/11-phase-04/pilot/

- PILOT_HARDENING_REPORT.md
- PILOT_READINESS_REPORT.md
- PILOT_QUOTA_VALIDATION.md
- KILL_SWITCH_VALIDATION.md
- PILOT_RECIPIENT_AUTHORIZATION.md
- WEBHOOK_ADMISSION_VALIDATION.md
- PILOT_SECURITY_REQUIREMENTS.md
- CONTROLLED_PILOT_PLAN.md

Utilizar los identificadores reales de los tres hallazgos HIGH.

No inventar identificadores ni asumir que los hallazgos estáticos están confirmados mediante ejecución.

## 4. Hallazgo 1 — Suspensión de emergencia

Corregir el escenario confirmado en el cual una sesión de operador válida solicita suspender el piloto utilizando una versión desactualizada y PostgreSQL devuelve 40001, dejando el piloto armado.

### Garantías requeridas

La suspensión debe:

- Ser idempotente.
- Validar la identidad y autorización vigente del operador.
- No depender de una versión de control que el operador no puede consultar.
- Coordinarse con las operaciones que modifican el estado del piloto.
- Persistir la suspensión antes de informar éxito.
- Mantener suspendido un piloto que ya estaba suspendido.
- Impedir nuevas autorizaciones de despacho después del punto de serialización definido.
- Preservar la recepción autorizada de recibos anteriores.
- Mantener los registros necesarios para auditoría y reconciliación.

Evaluar reintentos transaccionales acotados ante errores de serialización.

Cada reintento debe utilizar una transacción nueva y volver a validar la autorización cuando corresponda.

No realizar reintentos ciegos de efectos externos.

No convertir todos los errores de PostgreSQL en respuestas exitosas.

Si no puede confirmarse la suspensión, informar explícitamente su estado no confirmado.

Los workers deben operar de manera fail-closed cuando no puedan comprobar el estado vigente requerido para autorizar nuevos despachos.

### Separación de operaciones

Distinguir:

- Suspensión de emergencia.
- Reactivación.
- Modificación de cuotas.
- Modificación de destinatarios.
- Designación del ámbito.
- Reserva de intento.
- Inicio de llamada externa.

No eliminar el control de versiones de las operaciones que sí necesitan protección frente a modificaciones concurrentes.

La reactivación debe continuar requiriendo autorización explícita y controles de consistencia.

### Pruebas obligatorias

1. Suspensión con versión vigente.
2. Suspensión con versión desactualizada.
3. Suspensión repetida.
4. Dos operadores suspendiendo simultáneamente.
5. Suspensión concurrente con una reserva.
6. Suspensión concurrente con un cambio de configuración.
7. Suspensión concurrente con reactivación.
8. Suspensión durante un despacho en curso.
9. Error 40001.
10. Agotamiento del límite de reintentos.
11. PostgreSQL temporalmente indisponible.
12. Pérdida de autorización del operador.
13. Reinicio después de suspender.
14. Respuesta tardía del proveedor.
15. Suspensión automática ante unknown.
16. Recepción de recibos después de suspender.

Definir y probar el punto de serialización de la suspensión.

No afirmar que pueden cancelarse retroactivamente llamadas externas ya iniciadas.

## 5. Hallazgo 2 — Instantáneas antiguas y cuotas

Reproducir el escenario identificado en la revisión estática donde una instantánea antigua puede ocultar un intento previamente consumido.

### Inspección

Revisar:

- Nivel de aislamiento efectivo.
- Momento de adquisición de la instantánea.
- Transacciones Prisma.
- Orden de consultas.
- Bloqueos de filas.
- Advisory locks, si existen.
- Registros de intentos.
- Contadores.
- Reservas.
- Cuotas por minuto y día.
- Claims.
- Recuperación de trabajos.
- Reintentos de transacciones.

Determinar si la consulta posterior al bloqueo observa realmente los datos confirmados por las operaciones anteriores.

No asumir que adquirir un bloqueo refresca una instantánea existente.

### Solución

Implementar el mecanismo más sencillo que garantice consistencia bajo concurrencia.

Evaluar según la arquitectura:

- Actualizaciones atómicas condicionales.
- Registros persistentes de consumo.
- Restricciones de PostgreSQL.
- Coordinación transaccional mediante una fila estable de control.
- Transacciones SERIALIZABLE con reintentos acotados.
- Consultas realizadas bajo el nivel de aislamiento apropiado.
- Combinaciones justificadas de los mecanismos anteriores.

No modificar globalmente el nivel de aislamiento de todas las operaciones.

No implementar cuotas exclusivamente en memoria.

No mantener transacciones abiertas durante llamadas al proveedor salvo que exista una justificación explícita y verificable.

### Invariantes

Preservar:

- Un despacho en curso como máximo.
- Un intento por minuto.
- Diez intentos diarios UTC.
- Contabilización conservadora de intentos ambiguos.
- Ausencia de liberación insegura de cuotas.
- Ausencia de reenvío automático de unknown.
- Consistencia entre múltiples procesos.
- Persistencia tras reinicios.

### Pruebas obligatorias

Utilizar PostgreSQL real y sincronización determinista.

Reproducir:

1. Dos transacciones con instantáneas anteriores al consumo.
2. Competencia por el último intento disponible.
3. Competencia por el límite de frecuencia.
4. Competencia por el único despacho simultáneo permitido.
5. Consumo concurrente desde múltiples workers.
6. Reserva confirmada seguida de fallo del proceso.
7. Reserva con resultado externo desconocido.
8. Cambio de día UTC.
9. Rollback durante la reserva.
10. Error de serialización y nueva transacción.
11. Reinicio con cuotas consumidas.
12. Recuperación con leases expirados.

Comprobar tanto las respuestas de las operaciones como los registros persistidos y el número efectivo de llamadas al proveedor simulado.

## 6. Hallazgo 3 — Instantáneas antiguas y ámbito del piloto

Reproducir el escenario identificado en la revisión estática donde una instantánea antigua puede ocultar una designación reciente del ámbito autorizado.

Inspeccionar:

- Designación del tenant.
- Integración.
- WABA.
- Línea.
- Destinatarios.
- Estado del piloto.
- Versión de control.
- Reservas.
- Trabajos pendientes.
- Autorización previa al despacho.
- Recuperación de workers.

### Garantías

Solo el ámbito expresamente autorizado puede operar.

Una designación nueva debe coordinarse con las reservas y autorizaciones de despacho existentes.

Una reserva antigua no debe convertirse automáticamente en autorización para despachar bajo otro ámbito.

Los cambios de configuración deben tener un punto de serialización definido.

No permitir que un worker confunda el tenant, integración, WABA o línea de un trabajo anterior con los de una designación nueva.

No permitir que un cambio de ámbito reinicie o eluda cuotas aplicables.

Evaluar si la designación debe ser inmutable mientras el piloto está armado.

Si esta política resulta compatible con la arquitectura, preferir una transición explícita:

- Suspender.
- Resolver trabajos en curso y resultados desconocidos.
- Cambiar configuración.
- Validar el nuevo ámbito.
- Reactivar mediante autorización explícita.

No implementar una migración automática de trabajos pendientes hacia otra línea o tenant.

### Pruebas obligatorias

1. Instantánea anterior a la designación.
2. Cambio de ámbito concurrente con reserva.
3. Cambio de ámbito concurrente con despacho.
4. Worker con configuración antigua.
5. Trabajo pendiente de una línea anterior.
6. Cambio concurrente de destinatarios.
7. Designación de otro tenant.
8. Designación de otra WABA.
9. Designación de otra línea.
10. Recuperación después de reinicio.
11. Intento de utilizar una autorización obsoleta.
12. Intento de eludir cuotas mediante nueva designación.

Utilizar PostgreSQL real y proveedor simulado.

Si el hallazgo no puede reproducirse, aportar evidencia suficiente que demuestre por qué el comportamiento inseguro es imposible bajo los contratos efectivos.

No cerrar un hallazgo únicamente porque una prueba no consiguió reproducirlo.

## 7. Garantías conjuntas

Revisar la interacción entre los tres hallazgos.

Garantizar que una corrección no debilite las otras.

Definir y documentar:

- Orden de adquisición de bloqueos.
- Punto de serialización de reservas.
- Punto de serialización de suspensión.
- Punto de serialización de cambios de configuración.
- Política de reactivación.
- Tratamiento de conflictos.
- Reintentos de transacciones.
- Fencing tokens.
- Autorización previa a la llamada externa.
- Tratamiento de resultados desconocidos.

Evitar deadlocks y reintentos ilimitados.

Distinguir claramente entre una reserva autorizada, una llamada externa iniciada y un resultado confirmado.

No afirmar atomicidad entre PostgreSQL y el proveedor externo si esa garantía no existe.

## 8. Advertencia de telemetría

Corregir la nueva advertencia de tipado introducida durante Fase 04.3.

Preservar las 14 advertencias heredadas como línea base documentada.

No resolver la advertencia mediante:

- any injustificado.
- @ts-ignore.
- @ts-nocheck.
- Desactivación arbitraria de reglas.
- Conversiones inseguras.

Utilizar undefined para valores no definidos en JavaScript y TypeScript.

Verificar que las métricas no incluyan secretos ni datos personales innecesarios.

## 9. Preservación obligatoria

Mantener:

- JD-01 corregido.
- AV-01 y AV-02 con recuperación demostrada.
- AV-03 corregido.
- Cancelación efectiva de consultas SQL.
- Persistencia durable antes de ACK.
- Deduplicación.
- Recuperación mediante polling.
- Lista de destinatarios autorizados.
- Recepción de recibos anteriores.
- Ausencia de reenvío automático de unknown.
- RLS.
- Aislamiento del pool.
- H1–H4.
- Integridad de conversaciones y mensajes.
- Aislamiento por tenant y línea.
- Regresiones legacy.

## 10. Migraciones

Reutilizar las estructuras existentes cuando proporcionen las garantías necesarias.

No modificar las migraciones previamente validadas.

Preservar las migraciones aditivas 17–18.

Si se necesita una nueva migración, justificarla y mantenerla incremental.

Verificar migraciones desde cero y upgrades poblados.

No acceder a producción.

## 11. Validación

Ejecutar primero las pruebas de reproducción de los tres hallazgos.

Después de implementar las correcciones, ejecutar:

- Pruebas específicas de suspensión.
- Pruebas de cuotas.
- Pruebas de ámbito.
- Pruebas de concurrencia.
- Pruebas de errores de serialización.
- Regresiones JD-01.
- Regresiones AV-01, AV-02 y AV-03.
- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- Tipado.
- Lint.
- Ambos builds.
- Pruebas completas backend.
- Pruebas completas frontend.
- Pruebas SaaS con PostgreSQL real.
- Pruebas PostgreSQL legacy.
- Controles estructurales.
- RLS con rol runtime.
- Aislamiento del pool.
- H1–H4.
- Pub/Sub emulado.

Comparar contra:

- 1761 pruebas backend.
- 673 pruebas frontend.
- 81 pruebas SaaS.
- 75 pruebas PostgreSQL legacy.
- Cuatro controles estructurales.
- Cero omisiones.

No ocultar errores modificando arbitrariamente timeouts o expectativas de pruebas.

## 12. Revisión independiente

Solicitar una nueva revisión adversarial de solo lectura sobre el candidato corregido.

Buscar específicamente:

- Suspensiones rechazadas indebidamente.
- Operaciones que continúan con versiones antiguas.
- Instantáneas desactualizadas.
- Exceso de cuotas.
- Reservas duplicadas.
- Cambios de ámbito inseguros.
- Deadlocks.
- Conflictos de serialización.
- Despachos posteriores a suspensión.
- Reactivaciones indebidas.
- Workers con autorizaciones obsoletas.
- Duplicación de efectos externos.
- Fugas entre tenants y líneas.

Resolver hallazgos HIGH y CRITICAL dentro del alcance autorizado.

No declarar generado un recibo nativo inexistente.

No intentar eludir restricciones de Daybreak.

## 13. Documentación

Actualizar los documentos existentes del piloto.

Crear:

docs/multi-tenant-refactor/11-phase-04/pilot/PILOT_CONCURRENCY_REMEDIATION_REPORT.md

Por cada hallazgo incluir:

- Identificador original.
- Severidad.
- Estado inicial.
- Causa raíz.
- Evidencia de reproducción.
- Archivos afectados.
- Solución.
- Nivel de aislamiento utilizado.
- Estrategia de coordinación.
- Punto de serialización.
- Pruebas.
- Resultados.
- Limitaciones.
- Riesgos residuales.
- Estado final.

Actualizar especialmente:

- PILOT_HARDENING_REPORT.md
- PILOT_READINESS_REPORT.md
- KILL_SWITCH_VALIDATION.md
- PILOT_QUOTA_VALIDATION.md
- PILOT_SECURITY_REQUIREMENTS.md
- AVAILABILITY_RISK_ASSESSMENT.md

## 14. Criterios de aceptación

Solo recomendar GO para solicitar autorización del piloto cuando:

- El kill-switch no dependa de una versión obsoleta proporcionada por el operador.
- La suspensión sea efectiva bajo concurrencia.
- Los límites no puedan eludirse mediante instantáneas antiguas.
- El ámbito autorizado no pueda sustituirse indebidamente.
- Los tres hallazgos estén corregidos o descartados mediante evidencia concluyente.
- No existan nuevos hallazgos HIGH o CRITICAL pendientes.
- JD-01 y AV-01–AV-03 mantengan sus garantías.
- La nueva advertencia de telemetría esté corregida.
- Las regresiones sean satisfactorias.
- Meta real permanezca deshabilitado.

## 15. Restricciones

- No utilizar Meta real.
- No configurar credenciales reales.
- No exponer webhooks externos.
- No enviar mensajes reales.
- No iniciar Fase 05.
- No activar campañas.
- No activar agentes IA.
- No acceder a producción.
- No crear recursos externos.
- No generar costos.
- No modificar migraciones validadas.
- No realizar commits ni push.
- Preservar los diez cambios locales y la documentación existente.

## 16. Instrucción final

Ejecutar las correcciones, pruebas y revisión autorizadas.

No limitarse a generar otro plan.

Continuar automáticamente entre los tres hallazgos mientras las correcciones estén dentro del alcance aprobado.

Detenerse ante una modificación arquitectónica sustancial o un bloqueo que no pueda resolverse sin ampliar el alcance.

Presentar al finalizar:

1. Estado individual de los tres hallazgos.
2. Evidencia de reproducción.
3. Soluciones implementadas.
4. Garantías transaccionales.
5. Resultados de concurrencia.
6. Resultado de la advertencia de telemetría.
7. Migraciones adicionales, si existen.
8. Resultados completos de regresión.
9. Revisión independiente.
10. Riesgos residuales.
11. Estado Git.
12. Recomendación GO o NO-GO para solicitar autorización del piloto.

Detenerse al concluir esta ronda.

Incluso si el resultado es GO, no ejecutar el piloto real sin autorización explícita.
### L2 — Reproduction and correction

- Real PG16 RED on unchanged 17–18: R01 expected one reservation, observed two when transactions used separate conversations and the second snapshot preceded the first reserve+close. R02 both READ COMMITTED blocked and REPEATABLE READ old snapshot accepted other-line ingress, two durable rows. R03 stale platform stop returned 40001. First R01 attempt with shared thread was masked by an unrelated conversation conflict; refined fixture and observed 3 expected failures.
- Migration 19 replaces physical control tuple on attempt reserve/settle without altering the policy epoch; designation updates the existing tenant tuple and line authority gets a fresh statement after locking it. Authenticated suspend ignores CAS only for emergency stop; role read exposes epoch and reason without PII. Type annotation adds no behavior. First GREEN 11/11 PG + 5/5 focused unit; then added concurrency/timeout proof. No edits to migrations 00–18.

### L3 — Inverse race from first review

- Initial re-judgment did not return terminal results due to worker usage capacity; one interim HIGH described inverse stale provisioning. Independent local RED reproduced `obsolete_designation_accepted` using actual ordinary in-flight authorization. Fixed initializer by requiring READ COMMITTED at the privileged SQL entry; no global changes. Fresh PG GREEN 13/13; stale call 0A000, fresh initialization with in-flight work 23514, ordinary result intact.
- Emergency and other platform mutation revalidate timed authorization after the lock as well as before it. Final manifest d9e16fd288938339a9e25c38ec18a83b726c73b223576d86c7110ff945062191. No old migration edits/staging. The final dual re-judgment and release checks are a separate gate.

### L4 — Final closure

- Final candidate review has two terminal APPROVED results with no findings; own independent functional verifier confirmed authority, RLS/defaults and S1–S5 evidence. The final suite repaired a TypeScript-only test annotation after freeze; operational bytes were verified unchanged.
- 1764 backend / 673 frontend / 86 SaaS / 75 PostgreSQL legacy / 4 structure, no omissions. Both Prisma validations and generations, fresh and populated migration with no drift, both type/lint/builds. Only 14 inherited backend warnings. No commits, push, migration 00–18 change, or changes to protected paths and existing refs. GO technical to request authorization only; still no provider, no external webhook and no real cases executed.
