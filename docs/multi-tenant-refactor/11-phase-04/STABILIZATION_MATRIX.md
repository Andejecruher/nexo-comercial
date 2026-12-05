# Matriz de cierre · Fase 04.1

**Alcance: simulación local. GO técnico en simulación.** La aceptación técnica, si procede, no autoriza producción, Meta real, Fases 05/06, campañas ni agentes IA.

| ID original | Severidad | Estado | Causa raíz / límite | Dependencias | Evidencia previa | Corrección requerida | Aceptación |
| --- | --- | --- | --- | --- | --- | --- | --- |
| JD-01 | HIGH | Corregido; regresión verificada | Un proveedor pendiente bloqueaba el despacho y el ciclo compartido. El plazo del proveedor no acotaba PostgreSQL. | S3, S5, S9 | Una llamada en cinco segundos; `unknown`, ningún lease ni recibo `sent`. | Mantener el plazo y el fence originales. Acotar adquisición, consultas y cierre sin reenviar si la aceptación pudo ocurrir. | Bloqueo real, pool saturado, error al persistir, lease expirado, resultado tardío y continuidad independiente. |
| S1 | — | Sin pendiente identificado | El webhook de simulación requiere firma, gates e identificación inequívoca del ámbito. | S2, S9 | Ingreso aislado de las rutas reales. | No ampliar rutas, credenciales ni efectos. | HTTP firmado y denegación sin gate en perfil normal. |
| S2 | — | Sin pendiente identificado | La señal de Pub/Sub no garantiza entrega; PostgreSQL es la fuente de verdad. | S1, S9 | Inbox durable, deduplicación por línea y transacción atómica. | Conservar la deduplicación y corroborar recuperación sin aviso. | Broker local funcional, publicación fallida y drenaje por sondeo sin duplicados. |
| S3 | MEDIA | Corregido; verificado en PostgreSQL | Ventana fija de simulación: una llegada sucesiva no movía el cierre hasta el plazo máximo. | S2, S4 | Generaciones, fencing, backoff de lease y separación por ámbito ya comprobados. | Ventana deslizante acotada y parametrizable; mantener inmutables lotes cerrados y reclamos previos. | Llegadas sucesivas, cierre máximo, cero demora, ventana anterior a la actualización y separación de líneas. |
| S4 / JD-S01 | HIGH | Corregido; verificado en PostgreSQL | El helper canónico no reabría `resolved` con flujo aún no cerrado y el ticket activo rechazaba el lote. | S3, S8 | Orquestación normal atómica. PostgreSQL reprodujo `Active conversation required`. | Transición de ciclo válida con el mismo UUID y vínculos históricos intactos. | Recontacto real, lote completado una vez, nueva atención, historial conservado. |
| S5 | HIGH | Corregido; verificado en PostgreSQL | Los límites no cubrían el pool, los locks ni el resultado de persistencia. El quinto retryable se etiquetaba como rechazo. | JD-01, S7, S9 | Fencing y prohibición de reenvío ambiguo ya demostrados; dos esperas seguían bloqueadas al pasar 2,2 s en reproducción. | Presupuestos locales de Prisma y PostgreSQL; leases abandonados recuperables; estado `retry_exhausted` separado y visible. | Un solo efecto tras aceptación posible; rollback verificado cuando corresponde; reintento solo antes del contacto externo o tras fallo confirmado; estado autorizado en historial. |
| S6 | — | Sin pendiente identificado | Recibos y multimedia son asíncronos y externos a la etapa de envío. | S2, S5, S9 | Precedencia, deduplicación, scope, leases y revocación de acceso comprobados. | Mantener el contrato y verificar continuidad bajo bloqueo de despacho. | Recibos fuera de orden, archivos revocados y sin acceso alternativo. |
| S7 / JD-S02 | HIGH | Corregido; verificado en PostgreSQL y frontend | Solo existía una suscripción a la conversación seleccionada. Una bandeja vacía o con otro hilo seleccionado no se actualizaba. | S4, S5, S8 | Dos instancias ya comprobaban invalidación de un hilo y revocación. | Invalidar la línea autorizada con payload mínimo y descartar suscripciones/respuestas obsoletas. | Primera conversación, cambio de otra conversación, rollback, dos clientes, revocación y reconexión sin fuga entre ámbitos. |
| S8 | MEDIA | Corregido; verificado en PostgreSQL | El marcador por orden cronológico omitía una nueva entrada con fecha del proveedor anterior. | S4, S7 | Asignaciones y marcadores por integrante comprobados; falta la llegada tardía. | Conservar orden cronológico de presentación y medir lecturas de simulación por aceptación durable. | Llegada tardía visible y no leída para el integrante correcto; marcación posterior sin cambiar el orden de presentación. |
| S9 | HIGH | Verificado; revisión independiente aprobada | El recorrido previo no aislaba la caída del aviso ni probaba cola de envío contra revocación en curso. | S1–S8 | Un emulador real emitió el aviso; tras borrar tópico y suscripción, PostgreSQL recuperó el flujo firmado, de dos líneas, despacho y recibo mediante sondeo (8/8 en el conjunto dirigido sobre Fase 04). | Carrera, regresión SaaS y migraciones verificadas; revisión adversarial aprobada sin HIGH ni CRITICAL. | Locks reales antes del rechazo; cero trabajos creados después de revocación; pruebas integrales y revisión sin hallazgos graves sin resolver. |

**Límites fuera de la fase:** conciliación contra proveedor real, pruebas de carga, activación productiva y telemetría operativa. Véase [riesgos residuales](REMAINING_RISKS.md). Los resultados nuevos no sustituyen el historial de [JD-01](SECURITY_VALIDATION.md).

## Extensión de preparación · Fase 04.3

| ID | Estado |
| --- | --- |
| AV-01 / AV-02 | Recuperaciones acotadas verificadas en simulación; se descartan lecturas obsoletas y no se repite una escritura. |
| AV-03 | Cancelación SQL y durabilidad del ACK verificadas con PostgreSQL local; no hay webhook externo. |
| P43-R01 / R02 / R03 | Preparación del piloto en NO-GO: instantáneas de cuota y designación de ámbito, más recuperación de autoridad del operador. [Evidencia y criterios](pilot/PILOT_HARDENING_REPORT.md). |

## Remediación · Fase 04.3.1

| ID | Resultado |
| --- | --- |
| P43-R01 | Reproducido y corregido: dos autorizaciones antes; una sola reserva y 40001 después. |
| P43-R02 | Reproducidas las carreras en ambos sentidos; fuera de ámbito 42501/40001 sin persistencia e inicialización con instantánea fija rechazada. |
| P43-R03 | Suspensión independiente del epoch con control vigente, sin rearmado implícito y sin duplicar la auditoría de transición. |
