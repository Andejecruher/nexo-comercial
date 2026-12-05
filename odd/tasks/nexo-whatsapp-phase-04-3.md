# Phase 04.3 — Pilot readiness and safety hardening
Base: e384978f0589886242c41dd7125abdb87db09de8 on feature/whatsapp-controlled-pilot; no commit or push.
Delivery: dry pilot using synthetic fixtures only; Jest/Vitest, isolated PostgreSQL 16 and Pub/Sub emulator.

## Specs
- S1 / AV-03: “Demostrar la cancelación efectiva de operaciones bloqueadas en PostgreSQL.” “Un evento nuevo autorizado solo debe recibir una confirmación exitosa cuando exista evidencia de persistencia durable.” Cover the 18 supplied admission scenarios.
- S2: “Un tenant exclusivo.” “Una WABA autorizada.” “Una línea autorizada.” “Hasta dos contactos permitidos.” “No permitir que una operación directa, worker o ruta alternativa eluda la lista.”
- S3: “Un envío en curso.” “Un intento por minuto.” “Diez intentos por día UTC.” “No liberar automáticamente una cuota asociada a un intento cuya ejecución sea desconocida.”
- S4: “Suspensión manual.” “Suspensión automática ante el primer resultado unknown.” “Recuperación controlada mediante autorización explícita.” Preserve JD-01 and reconciliation.
- S5 / AV-01 and AV-02: “Demostrar las condiciones de supervisión y recuperación bajo las cuales fueron considerados aceptables.” “Corregir cualquier comportamiento que invalide las condiciones de aceptación.”
- S6: “Ejecutar las correcciones, pruebas y documentación.” “Solicitar revisión independiente de solo lectura.” “No ejecutar el piloto real, aunque se obtenga GO.” Execute integral regression, prove observability, preserve protected files and update pilot documentation.

## Tasks
- [x] T1 S1: delegated — independent admission/persistence backend with isolated PostgreSQL fixtures.
- [ ] T2 S2–S4: delegated — one transactional control unit, additive SQL and isolated dry-dispatch composition (high-risk items 1/2/4). — partial; P43-R01 through R03 block readiness.
- [x] T3 S5: delegated — independent UI scope-safe availability recovery and fixtures.
- [x] T4 S6: inline — database projection, integration, dry observability, documents/independent proof.
## Log
### L1 — Authorization (verbatim)

\# Nexo Comercial — Fase 04.3: Pilot Readiness & Safety Hardening\
\
\## 1. Autorización\
\
Se aprueba el checkpoint de simulación de Fase 04.\
\
Se autoriza una intervención focalizada para resolver los bloqueos de preparación del piloto controlado de WhatsApp.\
\
El objetivo es demostrar que el sistema está preparado para una futura prueba real, sin utilizar todavía Meta real.\
\
Se mantiene NO-GO para:\
\
\- Ejecución del piloto real.\
\- Fase 05.\
\- Producción.\
\
No repetir la implementación de Fase 04.\
\
\## 2. Referencias Git\
\
\- Rama: feature/whatsapp-controlled-pilot.\
\- Commit base: e384978f0589886242c41dd7125abdb87db09de8.\
\- Etiqueta: saas-phase-04-simulation-validated.\
\- Diez cambios locales preexistentes preservados.\
\- Ocho documentos del piloto pendientes de commit.\
\
Preservar tanto los cambios locales preexistentes como la documentación del piloto.\
\
No modificar main ni las etiquetas existentes.\
\
\## 3. Línea base verificada\
\
\- 1757 pruebas backend.\
\- 669 pruebas frontend.\
\- 63 pruebas SaaS.\
\- 75 pruebas PostgreSQL legacy.\
\- Cuatro controles estructurales.\
\- Sin omisiones.\
\- 14 advertencias heredadas de backend.\
\- Prisma satisfactorio.\
\- Migraciones desde cero satisfactorias.\
\- Upgrade poblado sin diferencias.\
\- RLS satisfactoria.\
\- H1–H4 preservados.\
\- Tipado, lint y builds satisfactorios.\
\- Dos revisiones independientes sin hallazgos HIGH o CRITICAL en el alcance simulado.\
\- Recibo nativo no generado.\
\- Meta real no validado.\
\
\## 4. Documentación obligatoria\
\
Consultar prioritariamente:\
\
docs/multi-tenant-refactor/11-phase-04/\
\
\- PHASE_04_REPORT.md\
\- STABILIZATION_MATRIX.md\
\- REMAINING_RISKS.md\
\- SECURITY_VALIDATION.md\
\- OUTBOX_AND_DISPATCH.md\
\- CONTROLLED_ACTIVATION_PLAN.md\
\
Consultar los ocho documentos de:\
\
docs/multi-tenant-refactor/11-phase-04/pilot/\
\
Especialmente:\
\
\- PILOT_READINESS_REPORT.md\
\- AVAILABILITY_RISK_ASSESSMENT.md\
\- CONTROLLED_PILOT_PLAN.md\
\- LIVE_TEST_MATRIX.md\
\- META_TEST_ENVIRONMENT.md\
\- OBSERVABILITY_AND_KILL_SWITCH.md\
\- PILOT_SECURITY_REQUIREMENTS.md\
\- PILOT_ROLLBACK_PLAN.md\
\
Utilizar los identificadores y requisitos efectivos de los documentos.\
\
\## 5. AV-03 — Admisión HTTP segura\
\
Resolver obligatoriamente el bloqueo de disponibilidad identificado como AV-03.\
\
Inspeccionar el flujo completo desde la recepción HTTP hasta la persistencia durable del Inbox.\
\
Identificar:\
\
\- Validación del cuerpo original.\
\- Validación de firma.\
\- Resolución preliminar de integración.\
\- Resolución de tenant y línea.\
\- Adquisición de conexiones.\
\- Transacciones.\
\- Consultas SQL.\
\- Bloqueos.\
\- Deduplicación.\
\- Confirmación de persistencia.\
\- Publicación a Pub/Sub.\
\- Respuesta HTTP.\
\
\### 5.1. Límites efectivos\
\
Implementar o reutilizar mecanismos adecuados para acotar:\
\
\- Adquisición de conexiones.\
\- Espera de locks.\
\- Ejecución de consultas.\
\- Duración de transacciones.\
\- Duración de admisión HTTP.\
\
Evaluar statement_timeout, lock_timeout y los mecanismos del cliente PostgreSQL y Prisma existentes.\
\
No confiar exclusivamente en Promise.race, AbortController o timeouts HTTP si la operación SQL subyacente puede continuar indefinidamente.\
\
Demostrar la cancelación efectiva de operaciones bloqueadas en PostgreSQL.\
\
No aplicar cambios globales indiscriminados que afecten al perfil legacy.\
\
Justificar los límites seleccionados y mantenerlos configurables cuando corresponda.\
\
\### 5.2. Persistencia y confirmación\
\
Un evento nuevo autorizado solo debe recibir una confirmación exitosa cuando exista evidencia de persistencia durable.\
\
Un duplicado previamente persistido puede recibir confirmación exitosa sin repetir efectos.\
\
Si la transacción falla o su resultado es desconocido, no confirmar indebidamente la recepción.\
\
Si la persistencia fue confirmada pero se pierde la respuesta HTTP, un reintento debe deduplicarse.\
\
Contemplar payloads con múltiples eventos.\
\
Definir el tratamiento de admisión parcial y garantizar que los reintentos no dupliquen los efectos de eventos ya persistidos.\
\
Si Pub/Sub no está disponible después de una persistencia confirmada, preservar los eventos y permitir su recuperación mediante el mecanismo de polling existente.\
\
No depender de una publicación exitosa a Pub/Sub para considerar durable un evento ya confirmado en PostgreSQL.\
\
\### 5.3. Pruebas PostgreSQL reales\
\
Reproducir:\
\
1\. Bloqueo de fila durante admisión.\
2\. Saturación del pool.\
3\. Timeout de consulta.\
4\. Timeout de adquisición.\
5\. Interrupción de transacción.\
6\. Rollback.\
7\. Fallo antes del commit.\
8\. Commit confirmado con respuesta HTTP perdida.\
9\. Resultado de commit desconocido.\
10\. Reintento de webhook previamente persistido.\
11\. Eventos múltiples con admisión parcial.\
12\. Pub/Sub indisponible.\
13\. Recuperación mediante polling.\
14\. Solicitudes concurrentes de distintos tenants y líneas.\
15\. Liberación efectiva de conexiones.\
16\. Firma inválida.\
17\. Integración desconocida.\
18\. Línea desactivada.\
\
Verificar códigos HTTP y efectos persistidos.\
\
No considerar suficiente comprobar únicamente que el cliente dejó de esperar.\
\
Demostrar que las consultas bloqueadas fueron canceladas o que las conexiones afectadas se recuperaron de forma controlada.\
\
\## 6. Lista autorizada de destinatarios\
\
Implementar o verificar los controles efectivos de destinatarios del piloto.\
\
Restricciones:\
\
\- Un tenant exclusivo.\
\- Una WABA autorizada.\
\- Una línea autorizada.\
\- Hasta dos contactos permitidos.\
\- Identificación inequívoca del destinatario.\
\- Normalización consistente de teléfonos.\
\
Aplicar la validación en backend y en los puntos efectivos de despacho.\
\
No confiar únicamente en controles frontend.\
\
Comprobar la autorización antes de realizar cualquier llamada al proveedor.\
\
Los cambios posteriores de destinatarios autorizados deben aplicarse también a trabajos pendientes según una política explícita.\
\
No permitir que una operación directa, worker o ruta alternativa eluda la lista.\
\
Verificar:\
\
\- Destinatario autorizado.\
\- Destinatario no autorizado.\
\- Manipulación del formato telefónico.\
\- Contacto perteneciente a otro tenant.\
\- Línea distinta.\
\- Integración distinta.\
\- Retirada de un destinatario autorizado con trabajos pendientes.\
\- Cambio concurrente de configuración.\
\- Acceso directo al Outbox.\
\
\## 7. Cuotas y concurrencia del piloto\
\
Implementar o validar los límites aprobados:\
\
\- Un envío en curso.\
\- Un intento por minuto.\
\- Diez intentos por día UTC.\
\
Definir explícitamente si el intervalo de un minuto utiliza una ventana móvil o un mecanismo equivalente que impida exceder la frecuencia aprobada.\
\
Las cuotas deben contabilizar intentos externos, incluyendo resultados unknown cuando la llamada pudo alcanzar al proveedor.\
\
No utilizar únicamente los mensajes entregados como unidad de consumo.\
\
Los límites deben ser efectivos entre procesos, workers y múltiples instancias.\
\
Evaluar mecanismos transaccionales persistentes, locks y restricciones existentes.\
\
Garantizar que la reserva de cuota y la autorización de despacho estén coordinadas.\
\
No mantener transacciones abiertas innecesariamente durante llamadas externas.\
\
Definir el comportamiento ante fallos después de reservar cuota pero antes de conocer si ocurrió el despacho.\
\
No liberar automáticamente una cuota asociada a un intento cuya ejecución sea desconocida.\
\
\### Pruebas obligatorias\
\
\- Solicitudes simultáneas.\
\- Múltiples workers.\
\- Reinicio del proceso.\
\- Agotamiento de cuota diaria.\
\- Cambio de día UTC.\
\- Frecuencia máxima.\
\- Intentos fallidos.\
\- Resultados unknown.\
\- Trabajos recuperados.\
\- Reservas abandonadas.\
\- Intento de envío fuera de la lista autorizada.\
\
Utilizar relojes controlados y concurrencia determinista cuando corresponda.\
\
\## 8. Kill-switch\
\
Implementar o verificar un mecanismo persistente de suspensión del piloto.\
\
Debe permitir:\
\
\- Suspensión manual.\
\- Suspensión automática ante el primer resultado unknown.\
\- Bloqueo de nuevos despachos.\
\- Auditoría de activación y suspensión.\
\- Identificación de la causa.\
\- Recuperación controlada mediante autorización explícita.\
\
No permitir reactivación automática por:\
\
\- Reinicio del proceso.\
\- Expiración de lease.\
\- Respuesta tardía del proveedor.\
\- Recuperación de Pub/Sub.\
\- Cambio de día.\
\- Reintento de un worker.\
\
La suspensión debe ser efectiva entre múltiples instancias.\
\
Definir el punto de coordinación entre la autorización de despacho y la suspensión.\
\
Distinguir:\
\
\- Trabajo todavía no despachado.\
\- Trabajo reclamado.\
\- Llamada externa ya iniciada.\
\- Resultado confirmado.\
\- Resultado desconocido.\
\
No afirmar que el kill-switch puede cancelar retroactivamente una llamada ya aceptada por el proveedor.\
\
Preservar la recepción y reconciliación autorizada de recibos de intentos previos cuando corresponda.\
\
No eliminar mensajes, eventos o registros de auditoría para suspender el sistema.\
\
\### Pruebas obligatorias\
\
1\. Suspensión manual.\
2\. Suspensión automática ante unknown.\
3\. Intento concurrente durante suspensión.\
4\. Suspensión con trabajos pendientes.\
5\. Suspensión con un despacho en curso.\
6\. Reinicio del proceso.\
7\. Recuperación de worker.\
8\. Respuesta tardía.\
9\. Recepción de recibos posteriores.\
10\. Reactivación sin autorización.\
11\. Reactivación autorizada.\
12\. Aislamiento del control por tenant e integración.\
\
\## 9. Preservación de JD-01\
\
Mantener:\
\
\- Tiempo de espera acotado del proveedor.\
\- Cancelación efectiva de operaciones SQL cuando corresponda.\
\- Estado unknown ante aceptación no confirmada.\
\- Ausencia de reenvío automático inseguro.\
\- Protección mediante fencing tokens.\
\- Liberación y recuperación segura de claims.\
\- Independencia de workers.\
\- Distinción entre rechazo confirmado y agotamiento de reintentos.\
\
Un resultado desconocido debe suspender nuevos despachos del piloto conforme a los límites aprobados.\
\
No convertir unknown en un estado automáticamente reintentable.\
\
\## 10. AV-01 y AV-02\
\
Recuperar el contenido exacto de ambos avisos desde la documentación.\
\
No asumir su causa raíz.\
\
Demostrar las condiciones de supervisión y recuperación bajo las cuales fueron considerados aceptables.\
\
Preparar pruebas reproducibles para verificar:\
\
\- Detección.\
\- Impacto.\
\- Recuperación.\
\- Ausencia de pérdida silenciosa.\
\- Ausencia de duplicación insegura.\
\- Ausencia de contaminación entre tenants.\
\- Capacidad de suspensión.\
\
Corregir cualquier comportamiento que invalide las condiciones de aceptación.\
\
Si alguno requiere una modificación arquitectónica sustancial, detenerse y documentar el bloqueo.\
\
\## 11. Observabilidad\
\
Verificar que el piloto pueda detectar:\
\
\- Fallos de admisión HTTP.\
\- Cancelación de consultas.\
\- Saturación del pool.\
\- Eventos pendientes.\
\- Recuperación mediante polling.\
\- Despachos en curso.\
\- Cuotas consumidas.\
\- Rechazos de destinatarios.\
\- Resultados unknown.\
\- Kill-switch activo.\
\- Claims expirados.\
\- Fallos de workers.\
\
No incluir secretos ni datos personales innecesarios.\
\
Definir alertas y procedimientos manuales de intervención.\
\
No contratar servicios externos ni generar costos.\
\
\## 12. Validación integral\
\
Ejecutar:\
\
\- Pruebas específicas AV-03.\
\- Pruebas de lista autorizada.\
\- Pruebas de cuotas.\
\- Pruebas de kill-switch.\
\- Regresiones JD-01.\
\- Verificación AV-01 y AV-02.\
\- Prisma validate.\
\- Generación de clientes Prisma.\
\- Migraciones desde cero.\
\- Upgrade poblado.\
\- Tipado backend y frontend.\
\- Lint backend y frontend.\
\- Ambos builds.\
\- Pruebas completas backend.\
\- Pruebas completas frontend.\
\- Controles estructurales.\
\- Pruebas PostgreSQL legacy.\
\- Pruebas HTTP SaaS.\
\- Pub/Sub emulado.\
\- RLS con rol runtime.\
\- Aislamiento del pool.\
\- Regresiones H1–H4.\
\- Regresiones de WhatsApp legacy.\
\
Utilizar exclusivamente Meta simulado.\
\
Comparar contra el checkpoint de Fase 04.\
\
No declarar ejecutados los 24 casos reales del piloto.\
\
\## 13. Revisión adversarial independiente\
\
Solicitar revisión independiente de solo lectura.\
\
Buscar especialmente:\
\
\- Confirmaciones HTTP prematuras.\
\- Operaciones SQL que sobreviven indefinidamente.\
\- Pérdida de eventos.\
\- Duplicación de efectos.\
\- Bypass de lista autorizada.\
\- Cuotas vulnerables a concurrencia.\
\- Despachos posteriores a suspensión.\
\- Reactivación automática indebida.\
\- Reenvíos después de unknown.\
\- Confusión entre tenants o líneas.\
\- Rutas alternativas de envío.\
\- Exposición de secretos.\
\- Regresiones del perfil legacy.\
\
Resolver los hallazgos HIGH y CRITICAL pertenecientes al alcance.\
\
No intentar eludir las restricciones de Daybreak ni de revisión nativa.\
\
\## 14. Restricciones\
\
\- No activar Meta real.\
\- No configurar credenciales reales.\
\- No activar webhooks externos.\
\- No enviar mensajes reales.\
\- No descargar multimedia real.\
\- No iniciar Fase 05.\
\- No habilitar campañas.\
\- No habilitar agentes IA.\
\- No acceder a producción.\
\- No crear recursos externos.\
\- No generar costos.\
\- No modificar migraciones previamente validadas.\
\- No realizar commits ni push.\
\- Preservar los diez cambios locales.\
\- Preservar la documentación del piloto.\
\- Utilizar undefined para valores no definidos en JavaScript y TypeScript.\
\
\## 15. Entregables\
\
Actualizar los ocho documentos del piloto.\
\
Crear adicionalmente:\
\
docs/multi-tenant-refactor/11-phase-04/pilot/\
\
\- WEBHOOK_ADMISSION_VALIDATION.md\
\- PILOT_RECIPIENT_AUTHORIZATION.md\
\- PILOT_QUOTA_VALIDATION.md\
\- KILL_SWITCH_VALIDATION.md\
\- PILOT_HARDENING_REPORT.md\
\
Actualizar PHASE_04_REPORT.md y STABILIZATION_MATRIX.md cuando corresponda.\
\
Documentar referencias verificables a código, pruebas y resultados.\
\
\## 16. Criterios de aceptación\
\
Solo recomendar GO para solicitar autorización del piloto real cuando:\
\
\- AV-03 esté corregido y verificado con PostgreSQL real.\
\- Las condiciones de aceptación de AV-01 y AV-02 estén demostradas.\
\- La lista de destinatarios esté protegida.\
\- Las cuotas sean persistentes y seguras ante concurrencia.\
\- El kill-switch manual funcione.\
\- El primer unknown suspenda nuevos despachos.\
\- JD-01 permanezca corregido.\
\- No existan reenvíos automáticos inseguros.\
\- Las regresiones sean satisfactorias.\
\- No existan hallazgos HIGH o CRITICAL pendientes en el alcance del piloto.\
\- Meta real permanezca deshabilitado.\
\
Distinguir preparación técnica del piloto de autorización para ejecutarlo.\
\
\## 17. Informe final\
\
Presentar:\
\
1\. Estado de AV-01, AV-02 y AV-03.\
2\. Correcciones implementadas.\
3\. Evidencia de cancelación SQL.\
4\. Garantías de persistencia antes de ACK.\
5\. Resultado de lista autorizada.\
6\. Resultado de cuotas y concurrencia.\
7\. Resultado del kill-switch.\
8\. Regresiones JD-01.\
9\. Resultados completos de pruebas.\
10\. Revisión independiente.\
11\. Riesgos residuales.\
12\. Archivos modificados.\
13\. Migraciones adicionales, si fueron necesarias.\
14\. Estado Git.\
15\. Recomendación GO o NO-GO para solicitar autorización del piloto.\
\
Ejecutar las correcciones, pruebas y documentación.\
\
No limitarse a elaborar otro plan.\
\
Detenerse después de concluir la preparación técnica.\
\
No ejecutar el piloto real, aunque se obtenga GO.\
\
No iniciar Fase 05.


### L2 — Initial evidence and protected paths

- HEAD and annotated checkpoint are e384978f0589886242c41dd7125abdb87db09de8. Captured SHA-256 of ten unrelated paths, validated migration source bytes, eight pilot docs and unchanged refs. All changes remain local; no commit.
- T3 RED reproduced AV-01 and AV-02. Final focused GREEN 10 history cases + 4 structure, typecheck and scoped lint pass; recovery is GET-only, bounded, scope-owned, no automatic retry on authorization denial; unavailable/pending/unknown state prevents duplicate POST from the view.
- Checkpoint legacy profile passed fresh 60 migrations and 75 PostgreSQL tests with emulator. Telemetry RED new port missing, then 2/2 focused units show safe label projection and polling progress. Integrated candidate results pending.

### L3 — Runtime and safety checks

- Admission RED: 2.2 s lock and pool cases did not settle on checkpoint. GREEN: 9 real PostgreSQL HTTPS-like loopback HTTP cases (raw signature, lock/statement/pool, rollback and ambiguous commit fixture after real commit, socket loss, multi-event, disabled/unknown and polling), plus unit body/deadline and combined legacy simulation E2E coverage. No external callback or physical DB network partition.
- A first integrated run correctly found the new migration dropped assignment capability; restored existing assign gate without altering validated migration 13. Fresh mixed E2E passed afterward, including metrics for durable ACK and poll progress when Pub/Sub topic was deliberately unavailable.
- Pilot scoped PostgreSQL 8/8: recipient/tenant/line, role/FK bindings, two concurrent worker connections, rolling 59/60s, ten and UTC spanning attempts, manual and automatic suspension, recipient epoch invalidation, stale token/late acceptance, preserved receipt and scoped metrics. Database upgrade 17/18 had no Prisma drift. Draft is safe to keep inactive, not approved for requesting a real pilot.
- Dual review snapshot 1c2c862312a1b228cf40d568dfa304b3a182a50c9f5c396768ba194cf90522cf: 3 HIGH each reported by one judge (none jointly confirmed), 1 WARNING, zero CRITICAL. Independent PostgreSQL privilege probe verifies missing operator epoch read in R03; both snapshot/concurrency hypotheses remain open. No native receipt, no correction round authorized through this review verdict.

### L4 — Closure and disposition

- Final application proof: 1,761 backend in 183 suites, 673 frontend across 109 files, 4 structural, 81 SaaS in 13 suites, 75 legacy PostgreSQL in 12 suites; both Prisma validate/generate, types, builds and lint passed (14 inherited backend warnings and one new return-type warning); fresh and populated-upgrade migrations passed, no Prisma drift. PostgreSQL roles/RLS, pool reset, H1–H4, Pub/Sub outage and JD-01 verified.
- P43-R03 reproduced with valid platform operator and stale epoch: 40001 and pilot remains armed, then transaction rolled back. Independent verifier confirms platform cannot read recovery epoch; R01/R02 static only. Unverified recipient-rejection cause labels remain as an observability warning. NO-GO for asking approval to operate Meta. All eight original documents extended; five additional documents; 0/24 real cases. No real writes, no commit, push, change to main/tag, or validated-migration changes.
