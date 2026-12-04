# Nexo Comercial — Phase 04.1: simulated WhatsApp stabilization
Base: `saas-phase-03-validated` (`d0b88d1a`); isolated, previously verified Phase 04 patch on `feature/whatsapp-event-processing`.
Delivery: local patch, no commits or push; forecast >400 authored lines; PostgreSQL 16, loopback Pub/Sub, mocked Meta, Jest/Vitest.

## Specs

### S1 — Preserve JD-01 and bound PostgreSQL operations
> Mantener las garantías de la corrección:
> - Espera acotada del proveedor.
> - Estado unknown ante aceptación no confirmada.
> - Ausencia de reenvío automático inseguro.
> - Protección frente a respuestas tardías.
> - Independencia de otros workers.
> - Liberación segura de recursos.
> - Ausencia de duplicación de intentos.
>
> No confiar exclusivamente en Promise.race para cancelar operaciones subyacentes.
>
> Si el proveedor pudo aceptar un mensaje y falla la persistencia del resultado, garantizar que la recuperación no lo reenvíe automáticamente.

### S2 — S3/JD-S01: batch policy, canonical recontact and read markers
> Identificar los requisitos pendientes reales.
>
> Resolver los pendientes dentro del alcance aprobado, incluyendo cuando corresponda:
> - Batching.
> - Claims y leases.
> - Orquestación.

### S3 — S7/S8/JD-S02: authenticated live line inbox and attention
> - Realtime y WebSocket.
> - Revocación concurrente.
> - Asignaciones.
> - Atención humana.
>
> Verificar especialmente:
> - Fugas entre tenants.
> - Fugas entre líneas.
> - Revocaciones.
> - WebSocket.
> - Rutas alternativas hacia funcionalidades deshabilitadas.

### S4 — S5/S9: prove safe recovery and existing end-to-end contracts
> Evaluar mediante PostgreSQL real:
> 1. Proveedor sin respuesta.
> 2. Proveedor con respuesta tardía.
> 3. Fallo de persistencia después del despacho.
> 4. Bloqueo de una fila durante la finalización.
> 5. Agotamiento temporal de conexiones.
> 6. Expiración de lease durante una operación.
> 7. Recuperación de un worker interrumpido.
> 8. Finalización tardía de un worker que perdió su claim.
> 9. Resultado remoto desconocido.
> 10. Recuperación sin duplicar envíos.
> 11. Continuidad de workers independientes.
> 12. Aislamiento entre tenants y líneas.
> 13. Cierre controlado del proceso.

### S5 — Independent review and delivery
> Construir una matriz de pendientes utilizando los identificadores originales del informe.
>
> Antes de recomendar GO, ejecutar:
> - Prisma validate.
> - Generación de clientes Prisma.
> - Migraciones desde cero.
> - Upgrade poblado.
> - Tipado backend y frontend.
> - Lint backend y frontend.
> - Ambos builds.
> - Pruebas completas backend.
> - Pruebas completas frontend.
> - Controles estructurales.
> - Pruebas PostgreSQL legacy.
> - Pruebas HTTP SaaS.
> - Pub/Sub emulado.
> - Pruebas de workers.
> - Pruebas de concurrencia.
> - Pruebas de recuperación.
> - Pruebas de WebSocket.
> - Pruebas extremo a extremo con Meta simulado.
> - RLS con rol runtime.
> - Aislamiento del pool.
> - Regresiones de H1, H2, H3 y H4.
>
> Realizar una revisión adversarial sobre el candidato final.
>
> No iniciar la Fase 05 sin autorización explícita.

## Tasks

- [x] T1 · S1/S4 · delegated, independent SQL/connection budget + dispatch disposition/recovery; separate backend worker seams; no commit.
- [x] T2 · S2 · delegated, independent batching/canonical recontact/read SQL; no commit.
- [x] T3 · S3 · delegated, independent realtime/browser state and active-scope tests; no commit.
- [x] T4 · S4/S5 · inline, integrate suites, missing broker/revocation proof, matrix, review and final verdict; no commit.

## Log

### L1 — Phase 04.1 authorization (verbatim)

# Nexo Comercial — Fase 04.1: Estabilización y cierre operativo

## 1. Autorización

Se aprueba la corrección y validación de JD-01.

Se autoriza continuar con la resolución de los requisitos pendientes de la Fase 04, exclusivamente dentro del alcance previamente aprobado.

La fase permanece abierta y en estado NO-GO para iniciar la Fase 05.

No repetir la implementación completa.

## 2. Contexto verificado

- JD-01 corregido.
- Timeout del proveedor simulado de cinco segundos.
- Despacho con resultado desconocido persistido como unknown.
- Sin reenvío automático ante resultados ambiguos.
- Respuestas tardías ignoradas.
- Workers de lotes, recibos y medios continúan avanzando.
- Un único intento confirmado mediante PostgreSQL real.
- Sin lease activo ni recibo de envío en el escenario probado.
- 1757 pruebas backend superadas.
- 46 pruebas SaaS superadas.
- Sin omisiones reportadas.
- Tipado, lint y build satisfactorios.
- Diez cambios locales preexistentes preservados.
- Sin commits ni push.

## 3. Documentación prioritaria

Leer:

docs/multi-tenant-refactor/11-phase-04/PHASE_04_REPORT.md

Consultar también los documentos efectivos de:

- REMAINING_RISKS.md
- SECURITY_VALIDATION.md
- IMPLEMENTATION_LOG.md
- TEST_RESULTS.md
- OUTBOX_AND_DISPATCH.md
- BATCHING_AND_CLAIMS.md
- CONTROLLED_ACTIVATION_PLAN.md

Identificar los requisitos pendientes reales.

No asumir que JD-01 era el único bloqueo.

Construir una matriz de pendientes utilizando los identificadores originales del informe.

Por cada pendiente registrar:

- Identificador.
- Severidad.
- Estado.
- Causa raíz.
- Dependencias.
- Evidencia existente.
- Corrección requerida.
- Prueba de aceptación.

## 4. Preservación de JD-01

Mantener las garantías de la corrección:

- Espera acotada del proveedor.
- Estado unknown ante aceptación no confirmada.
- Ausencia de reenvío automático inseguro.
- Protección frente a respuestas tardías.
- Independencia de otros workers.
- Liberación segura de recursos.
- Ausencia de duplicación de intentos.

No considerar una respuesta tardía como autorización suficiente para modificar un trabajo cuya propiedad ya cambió.

No convertir unknown en un estado automáticamente reintentable.

## 5. Evaluación de bloqueos PostgreSQL

Investigar la observación residual:

El timeout de cinco segundos limita la espera del proveedor, pero no necesariamente limita una operación PostgreSQL que deje de responder durante la finalización.

Inspeccionar:

- Adquisición de conexiones.
- Pool.
- Transacciones Prisma.
- statement_timeout.
- lock_timeout.
- Timeouts de transacción.
- Claims.
- Leases.
- Fencing tokens.
- Persistencia del resultado.
- Liberación del claim.
- Recuperación de trabajos abandonados.
- Cierre controlado de workers.

Determinar si existe un riesgo reproducible de bloqueo indefinido, pérdida de capacidad de procesamiento o duplicación.

No asumir la existencia de una vulnerabilidad sin evidencia.

Cuando corresponda, implementar límites y mecanismos de recuperación compatibles con la arquitectura existente.

No aumentar arbitrariamente los timeouts ni modificar globalmente PostgreSQL para ocultar bloqueos.

No confiar exclusivamente en Promise.race para cancelar operaciones subyacentes.

Distinguir entre:

- Cancelación de la espera del cliente.
- Cancelación efectiva de la consulta.
- Rollback confirmado.
- Resultado de persistencia desconocido.
- Recuperación posterior del trabajo.

Si el proveedor pudo aceptar un mensaje y falla la persistencia del resultado, garantizar que la recuperación no lo reenvíe automáticamente.

## 6. Pruebas adicionales

Evaluar mediante PostgreSQL real:

1. Proveedor sin respuesta.
2. Proveedor con respuesta tardía.
3. Fallo de persistencia después del despacho.
4. Bloqueo de una fila durante la finalización.
5. Agotamiento temporal de conexiones.
6. Expiración de lease durante una operación.
7. Recuperación de un worker interrumpido.
8. Finalización tardía de un worker que perdió su claim.
9. Resultado remoto desconocido.
10. Recuperación sin duplicar envíos.
11. Continuidad de workers independientes.
12. Aislamiento entre tenants y líneas.
13. Cierre controlado del proceso.

Utilizar concurrencia determinista cuando sea posible.

Documentar cuáles escenarios corresponden realmente a la arquitectura implementada.

## 7. Resolución de pendientes restantes

Consultar la matriz de requisitos de PHASE_04_REPORT.md.

Resolver los pendientes dentro del alcance aprobado, incluyendo cuando corresponda:

- Webhooks e Inbox.
- Batching.
- Claims y leases.
- Orquestación.
- Outbox.
- Recibos.
- Multimedia.
- Realtime y WebSocket.
- Revocación concurrente.
- Asignaciones.
- Atención humana.
- Disponibilidad técnica.
- Recuperación ante fallos.

Priorizar los hallazgos HIGH y CRITICAL.

No introducir funcionalidades de Fase 05 o Fase 06.

No detenerse después de resolver un único hallazgo si permanecen correcciones autorizadas que pueden ejecutarse de forma segura.

## 8. Validación integral

Antes de recomendar GO, ejecutar:

- Prisma validate.
- Generación de clientes Prisma.
- Migraciones desde cero.
- Upgrade poblado.
- Tipado backend y frontend.
- Lint backend y frontend.
- Ambos builds.
- Pruebas completas backend.
- Pruebas completas frontend.
- Controles estructurales.
- Pruebas PostgreSQL legacy.
- Pruebas HTTP SaaS.
- Pub/Sub emulado.
- Pruebas de workers.
- Pruebas de concurrencia.
- Pruebas de recuperación.
- Pruebas de WebSocket.
- Pruebas extremo a extremo con Meta simulado.
- RLS con rol runtime.
- Aislamiento del pool.
- Regresiones de H1, H2, H3 y H4.

Comparar contra el checkpoint saas-phase-03-validated y los resultados posteriores de Fase 04.

No declarar realizadas pruebas que no se ejecutaron.

## 9. Revisión independiente

Realizar una revisión adversarial sobre el candidato final.

Verificar especialmente:

- JD-01 y posibles regresiones.
- Workers bloqueados.
- Leases expirados.
- Fencing tokens.
- Duplicación de efectos externos.
- Recuperación de resultados desconocidos.
- Pérdida de eventos.
- Fugas entre tenants.
- Fugas entre líneas.
- Revocaciones.
- WebSocket.
- Rutas alternativas hacia funcionalidades deshabilitadas.

No intentar eludir las restricciones de Daybreak.

No declarar generado un recibo de revisión inexistente.

## 10. Restricciones

- No iniciar Fase 05.
- No migrar campañas.
- No activar agentes IA.
- No utilizar Meta real.
- No enviar mensajes reales.
- No acceder a producción.
- No modificar migraciones validadas.
- No debilitar RLS.
- No eliminar funcionalidades legacy.
- No realizar commits ni push.
- Preservar byte por byte los diez cambios locales.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 11. Criterios de cierre

La Fase 04 podrá recomendar GO técnico únicamente cuando:

- JD-01 permanezca corregido.
- Los requisitos obligatorios del informe estén satisfechos.
- Los hallazgos altos y críticos del alcance habilitado estén resueltos.
- La recuperación ante fallos no introduzca reenvíos inseguros.
- Las garantías de aislamiento permanezcan verificadas.
- Las regresiones completas sean satisfactorias.
- Los riesgos residuales estén documentados.
- La mensajería real permanezca deshabilitada.

Distinguir claramente GO técnico de autorización productiva.

## 12. Entrega final

Actualizar PHASE_04_REPORT.md y los documentos relacionados.

Presentar:

1. Estado de JD-01.
2. Resultado de la investigación sobre bloqueos PostgreSQL.
3. Inventario completo de pendientes.
4. Hallazgos corregidos.
5. Hallazgos todavía abiertos.
6. Archivos modificados.
7. Pruebas agregadas.
8. Resultados completos de validación.
9. Garantías de recuperación.
10. Riesgos residuales.
11. Estado Git.
12. Recomendación GO o NO-GO.

Ejecutar las correcciones y validaciones autorizadas.

No limitarse a generar otro plan.

Detenerse al cerrar la Fase 04 o ante un bloqueo crítico que no pueda resolverse dentro del alcance.

No iniciar la Fase 05 sin autorización explícita.

### L2 — Checkpoint / boundaries

- The active branch and peeled checkpoint both resolve to d0b88d1a; Phase 04/JD-01 exists as an unstaged local patch. Snapshot the ten unrelated paths and all existing migration bytes before edits. Existing SaaS migration files 00–13 must not be edited; reserve 14 for T1, 15 for T2 and 16 for T3.
- Previous review's JD-S01 and JD-S02 are now in scope because the user explicitly authorized stabilization of the operational requirements. Fix only reproduced behavior. Test with fake data, no external service, no credential discovery, no native receipt or Daybreak claim.

### L3 — T1 closure / S4 directed proof

- T1 RED on PG16 migrations 00–13: row lock and exhausted single-connection pool did not settle inside 2.2 s; confirmed fifth retryable mislabeled rejected. GREEN on 00–14: 9/9 real PostgreSQL, 17/17 worker unit, 2/2 PostgreSQL receipts and media. Lock 55P03, statement 57014 and pool P2028 verified. A failed write rolls back; a lost acknowledgement was injected after an actual commit (not a transport outage). Neither reaper nor stale token can resend an ambiguous dispatch. Risk: 1 and 4.
- T4: real emulator delivered wake, then topic/subscription removal forced publication failure; durable Inbox, both lines, exactly one simulated send and subsequent receipt recovered by DB poll. Concurrent test verified PG role-row block and zero unauthorized jobs; its first fixture was correctly stopped by the last-owner constraint until a second owner was added. Phase 04.1 full seam integration still pending.
- Legacy migration and regression: 60 migrations and 75/75 PostgreSQL tests across 12 suites with emulator and no omissions.

### L4 — T2 closure and upgrades

- RED: five expected failures in PostgreSQL at migration 13: frozen debounce, absent integration policy, resolved recontact rolled back by ticket guard, and unread count zero for a newly materialized older message. GREEN: 14/14 in two suites (batch/history and conversation isolation); scoped lint/Prettier passed. Existing batch windows keep prior timing; new gates use legacy 0 ms/30 s defaults. Chronological display cursor is unchanged. Risk: 1, 2 and 4.
- Fresh SaaS deployed 17 migrations. Populated upgrade from Phase 03 (seven baseline migrations) and Phase 04 (27 enabled synthetic gates, Inbox/outbox/batches) passed with no Prisma drift. Phase 04 data hashes were unchanged across upgrade; runtime without context saw zero conversations and lacked direct access to new/operational data. Final application regression and independent review remain separate proof.

### L5 — T3 closure

- RED: two PostgreSQL and two frontend cases failed without line invalidation and historical state. GREEN: 2/2 isolated PostgreSQL cases (two instances with explicit concurrent grant lock and message 101); 5/5 original realtime units; 6/6 history frontend and four structural tests. Typechecks, scoped lint and formatting pass. Scope-specific HTTP revalidation removes prior protected results after the socket reports denial; no private payload in line hints. Reaper/cancellation are observed through the authenticated page while a nonterminal send is visible, without new locks in the reaper. Risk: 2 and 4.
- Initial integrated run found source snapshot formatting and a test unbound-method lint error (14 inherited backend warnings), after PostgreSQL 57/57. Applied only formatting and a test callback binding correction; re-run integral gates on the frozen candidate.

### L6 — Integrated closure

- Restored six prior PostgreSQL exact-thread cases from the writer's local record and preserved two new cases separately. Final candidate manifest: `27f78e83850a59a43c091429be2ce3568c0e29b226cb3e8bc0436ee05f972409`; 39 files against checkpoint. All database operations in this run were isolated and synthetic.
- Final green: 1,757 backend (182 suites), 669 frontend (109 files), 4 structural, 75 PostgreSQL legacy (12 suites), 63 PostgreSQL/HTTP SaaS (10 suites) including H1–H4; both Prisma validations/generations, both builds, code/test typechecking, lint (14 inherited backend warnings; no errors). Fresh and populated migrations verified with no drift; no commits, staged changes or push.
- Two blind judges returned 0 high/critical findings and 3 informational warnings. Independent requirements verifier confirmed S1–S4 and checked persisted states, gate defaults and runtime RLS; parent completed the remaining S5 gates. Technical GO closes Phase 04 simulation only. Warnings, hard network partition and real service operation are outside this verdict. No native receipt.
