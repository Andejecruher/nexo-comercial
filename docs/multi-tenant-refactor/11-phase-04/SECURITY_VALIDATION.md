# Validación de seguridad y revisión

Roles reales en PostgreSQL descartable: RLS habilitada y forzada, sin privilegios directos de escritura operativa para el runtime/worker. La autorización de suscripción y publicación se verifica con dos instancias; los archivos requieren grant específico y las asignaciones bloquean los registros que sustentan el permiso. La interfaz local del emulador no descubre credenciales. [Validación de migraciones](MIGRATION_VALIDATION.md).

## Judgment Day · ronda 1

**Hallazgos del candidato inicial:** un HIGH corroborado, dos HIGH por corroborar y cinco avisos únicos. No hubo hallazgos CRITICAL. La corrección posterior de JD-01 se registra abajo. El veredicto adversarial no es un recibo nativo. Candidato inspeccionado: `f7934cb40e306012f30808b71bdb55ac69a51e50dd9951aa2e94cef3b8f2bdae` (manifest de SHA-256). La aserción unitaria de serialización SQL ajustada después del snapshot no cambia código operativo.

| ID | Estado | Evidencia y resultado |
| --- | --- | --- |
| JD-01 | HIGH corroborado por ambos revisores | El [adaptador de despacho](../../../backend/src/saas/whatsapp-events/send.ts#L75) espera al proveedor sin límite. El [perfil](../../../backend/src/saas/whatsapp-events/simulation.ts#L91) comparte una promesa para los cuatro workers, por lo que una respuesta que nunca llega bloquea otras empresas, el recuperador y el apagado. Corregido en el alcance autorizado; véase la verificación de la corrección. |
| JD-S01 | HIGH de un revisor | La [orquestación](../../../backend/prisma/saas/migrations/00000000000009_whatsapp_fenced_conversations/migration.sql#L120) puede elegir una conversación resuelta que el contrato de ticket activo rechaza. Falta corroborar el caso de recontacto y la transición esperada. |
| JD-S02 | HIGH de un revisor, corroboración funcional independiente | La [bandeja](../../../frontend/features/saas/conversation-history.tsx#L475) refresca su lista desde una conversación seleccionada; una lista vacía o una conversación distinta no dispone de esa invalidación. Falta corroborar por segundo juez antes de incorporar el hallazgo a la ronda de corrección. |

Avisos: actualización de estados tras cancelación/recuperación, clasificación de reintentos agotados, estados de despacho en la paginación histórica, retiro de resúmenes locales tras revocación y mensajes tardíos frente al marcador de lectura.

**No se ejecutó Daybreak ni se generó recibo de revisión nativa.** No se hizo revisión de producción ni se usaron credenciales reales.

La validación independiente también constató que el runtime sin contexto no ve conversaciones ni asignaciones, y que los roles de ejecución no pueden leer directamente el Inbox, Outbox, medios ni eventos de tiempo real. Los escenarios de aceptación pendientes se registran en [resultados](TEST_RESULTS.md).

Risk: items 1, 2 and 4 (durable state, authorization boundaries, asynchronous ordering).


## Corrección verificada de JD-01

La revisión doble acotada confirmó el límite del proveedor y la independencia del sondeo de lotes, recibos y medios respecto del despacho. El plazo de cinco segundos decide `unknown` antes de solicitar la cancelación del adaptador y usa el token original para confirmar el resultado. Un adaptador que ignora la cancelación no puede registrar una aceptación tardía ni causar un reenvío. La consulta independiente en PostgreSQL observó un único intento, sin lease, ID externo ni recibo de envío.

- **Identidad de la corrección revisada:** `f6f5abdecaf8324ddf37a5300d2afde52543824c90fdbacabe4c6ffd02c60f1a` (manifest del delta y del registro congelado).
- **Cuatro archivos de código y pruebas ejecutados:** manifest `dcd5f11055ce32a56181227107d87e50f57e0f0beefa8b8a143f22f1126e8c48`.
- **Límites registrados:** un juez calificó como HIGH introducido el cierre ante una consulta a PostgreSQL que nunca termina; el otro lo clasificó como preexistente. El código precorrección ya esperaba una promesa que incluía consultas sin límite. Se registró el desacuerdo y no se amplió el alcance a tiempos de espera de PostgreSQL. Ambos anotaron que un bombeo manual simultáneo con el sondeo puede reutilizar una consulta ya iniciada.
- **Resultado:** un HIGH confirmado corregido; dos sospechas originales sin modificar, cinco avisos originales, un aviso nuevo sobre el bombeo manual concurrente y un desacuerdo de clasificación sobre PostgreSQL. No hubo una segunda ronda de corrección ni autorización para resolver los otros hallazgos. La fase completa queda escalada y en **NO-GO**.

## Revisión adversarial · Fase 04.1

**JUDGMENT: APPROVED ✅** — revisión independiente de dos jueces sobre el mismo candidato congelado, `27f78e83850a59a43c091429be2ce3568c0e29b226cb3e8bc0436ee05f972409`. Ambos verificaron el manifest. Cero HIGH o CRITICAL confirmados o pendientes de corroboración; tres avisos informativos, sin rondas de corrección ni revalidación acotada.

| Aviso | Alcance y consecuencia |
| --- | --- |
| Revalidación de bandeja tras perder el socket | Si también falla la primera lectura HTTP de autorización, puede quedar vacía hasta volver a navegar o recargar. No reaparecen datos protegidos de la sesión anterior. |
| Sondeo de estado de despacho | Un error transitorio del GET de mensajes puede cortar el sondeo de esa página hasta la siguiente invalidación o navegación. No modifica el estado durable ni reintenta un envío. |
| Admisión del webhook | Riesgo de disponibilidad preexistente. Los plazos aplicados a los workers no limitan la consulta de admisión HTTP; la ruta no responde éxito hasta persistir el Inbox. |

La revisión incluyó JD-01, propiedad de leases, ausencia de reenvío automático de `unknown`, rutas deshabilitadas, bloqueos de autorización y aislamiento de línea/tenant. Es revisión de código, no una prueba de carga ni un permiso de entrega. No se ejecutó Daybreak ni se generó recibo nativo.

La verificación funcional independiente consultó PostgreSQL 16.16 con los roles del fixture: 106 filas `unknown` y 2 `retry_exhausted`, todas sin lease ni ID externo; las seis aceptadas tenían ID externo y ningún lease. Confirmó que los gates operativos consultados tienen valor inicial falso y que el rol runtime no ve conversaciones sin contexto ni tiene acceso directo al Outbox o al contador de línea.
