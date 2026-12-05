# Fase 04.3 · endurecimiento del piloto

**Sin autorización para ejecutar el piloto real.** La evidencia se limita a Meta simulado, una red privada y bases desechables. El checkpoint de comparación es `e384978f0589886242c41dd7125abdb87db09de8`.

| Frente | Evidencia |
| --- | --- |
| AV-01/02 | [Riesgos de disponibilidad y mitigación](AVAILABILITY_RISK_ASSESSMENT.md) |
| AV-03 | [Admisión HTTP y cancelación](WEBHOOK_ADMISSION_VALIDATION.md) |
| Destinatarios | [Autorización](PILOT_RECIPIENT_AUTHORIZATION.md) |
| Concurrencia | [Cuotas](PILOT_QUOTA_VALIDATION.md) |
| Suspensión | [Kill-switch](KILL_SWITCH_VALIDATION.md) |

La regresión y la revisión independiente concluyeron con un NO-GO para solicitar autorización del piloto real. Los 24 casos reales continúan sin ejecutar. No se usa Meta real, producción, campañas ni agentes IA.

## Revisión adversarial independiente · ronda 1

Candidato de código congelado: `1c2c862312a1b228cf40d568dfa304b3a182a50c9f5c396768ba194cf90522cf`. Dos jueces de solo lectura verificaron el manifest. Las ampliaciones de pruebas posteriores no cambian los archivos de código y migraciones que inspeccionaron. No se ejecutó Daybreak ni se generó recibo nativo.

| ID | Severidad y corroboración | Evidencia e impacto | Corrección por verificar |
| --- | --- | --- | --- |
| P43-R01 | HIGH reportado por juez A; sin corroboración de ambos | [Reserva de cuota](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql#L143): bloquear la fila de control sin actualizarla no invalida una instantánea REPEATABLE READ; una reserva cerrada puede quedar invisible. El índice parcial solo protege intentos simultáneos, no una ventana ya consumida. | Definir y hacer cumplir el aislamiento en las funciones de autoridad o modificar una fila que invalide instantáneas obsoletas. Prueba de dos transacciones con reserva y fin frente a una instantánea anterior. |
| P43-R02 | HIGH reportado por juez A; sin corroboración de ambos | [Designación del piloto](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql#L56) y resolución de línea: una consulta iniciada antes del commit de designación puede ver al tenant aún ordinario tras esperar su lock. Afecta el aislamiento de la transición, en particular inbound, que no tiene una guardia de envío posterior. | Hacer que la designación y la lectura autorizada se serialicen con una instantánea válida; comprobar admisión y despacho concurrentes al instalar el control. |
| P43-R03 | HIGH reportado por juez B; sin corroboración de ambos | [Autoridad de operador](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql#L85): la orden de suspensión requiere un epoch exacto. El rol de plataforma no dispone de una lectura mínima; perder el acuse de armado o reiniciar al operador puede dejarle un epoch obsoleto y hacer fallar el corte. Las pruebas de estado leen con el migrador. | Suspensión de emergencia idempotente sin depender de la versión observada; lectura mínima autorizada, sin la lista de destinatarios, para acciones que sí requieren versión. Probar pérdida de acuse y reinicio con rol real. |
| P43-W01 | WARNING reportado por juez B | El registro admite etiquetas de destinatario, cuota y suspensión, pero las rutas de denegación no las emiten por separado. La proyección sí permite ver cuotas y suspensión. | Conectar señales privadas de denegación por motivo, sin datos del destinatario, y ensayar alarmas. |

**JUDGMENT: ESCALATED ⚠️**. Sin correcciones posteriores a la revisión en los puntos anteriores: los hallazgos altos no fueron corroborados por ambos jueces; no se los descarta ni se los da por resueltos. La recomendación es **NO-GO para solicitar autorización del piloto real**, además del NO-GO para ejecutarlo, producción y Fase 05.

La comprobación funcional independiente de roles en PostgreSQL confirmó que `nexo_platform` solo puede ejecutar la mutación de control entre los puertos del piloto, no seleccionar columnas de control/intentos/auditoría ni consultar el monitor, y que el monitor no expone el epoch. También observó RLS forzada, ausencia de activación implícita, cero conversaciones sin contexto, falta de escritura directa del Outbox y denegación de proyección fuera de ámbito. Esto corrobora las precondiciones de P43-R03; no se simuló una pérdida real del acuse de operador.

## Regresiones y alcance

| Control | Checkpoint | Fase 04.3 |
| --- | ---: | ---: |
| Backend | 1.757 | 1.761/1.761, 183 suites |
| PostgreSQL legacy | 75 | 75/75, 12 suites |
| Frontend | 669 | 673/673 |
| Estructurales | 4 | 4/4 |
| SaaS HTTP/PostgreSQL | 63 | 81/81, 13 suites |
| Piloto seco PostgreSQL (incluido en SaaS) | — | 8/8 |
| Admisión HTTP con PostgreSQL (incluida en SaaS) | — | 9/9 |

Pasaron tipado de código y pruebas backend, tipado/lint/build frontend, validación y generación de ambos Prisma, build backend, arranque de esquema nuevo y migraciones 17–18 sobre el checkpoint poblado. El lint backend observó 14 advertencias heredadas y una nueva por el tipo de retorno de la fábrica de telemetría; no hubo errores. RLS, aislamiento de pool, H1–H4, Pub/Sub emulado y los casos JD-01 se ejercitaron en el conjunto SaaS final. La comprobación funcional independiente fue favorable para AV-01/02/03, parcial para controles del piloto y desfavorable para cuota bajo instantánea anterior y suspensión con pérdida de generación.

Las dos nuevas migraciones son [17: controles](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql) y [18: monitor](../../../../backend/prisma/saas/migrations/00000000000018_whatsapp_pilot_telemetry/migration.sql). No se modificaron migraciones de la línea base. Los cambios de código se limitan a backend SaaS, su esquema y pruebas, historial frontend y sus pruebas; los 13 documentos del piloto conservan el historial de lo propuesto y de lo probado. HEAD permanece en el checkpoint; sin commit, push ni cambios a main o etiquetas.

**Reproducción local de P43-R03:** se armó un control sintético dentro de una transacción reversible. Con sesión válida y rol `nexo_platform`, se intentó suspender con la generación anterior: PostgreSQL devolvió `40001`; la lectura posterior confirmó `still_armed = true`. Se ejecutó rollback. Esto demuestra el fallo de la suspensión con estado obsoleto; P43-R01 y P43-R02 permanecen sin reproducción en ejecución, con análisis estático independiente.

## Actualización de Fase 04.3.1

La ronda 04.3.1 reprodujo los tres hallazgos en PostgreSQL y añadió la migración incremental 19. La revisión de 04.3 se conserva como historial. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
