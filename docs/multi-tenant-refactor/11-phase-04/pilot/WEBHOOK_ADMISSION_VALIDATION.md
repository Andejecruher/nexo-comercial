# Admisión HTTP durable · AV-03

**Alcance de la Fase 04.3:** prueba en loopback con PostgreSQL y un directorio y proveedor de simulación. No se habilita un endpoint externo ni se cambia el contrato de un webhook real.

## Contrato de confirmación

1. Limitar el tamaño y el plazo de recepción del cuerpo. Rechazar formatos o firmas inválidos; validar HMAC sobre los bytes originales, no una reserialización.
2. Resolver la aplicación, la WABA y la línea dentro del directorio de simulación. El port de persistencia valida el ámbito contra la autoridad durable; la resolución preliminar no es permiso para insertar.
3. Persistir toda la entrega autorizada en una transacción acotada. Un evento nuevo debe quedar durable y un duplicado ya confirmado no repite efectos. Si un elemento requiere rechazar la transacción, no se confirma una parte de la entrega.
4. Emitir un éxito solo después de una confirmación de commit conocida. Si el resultado es incierto o falla la persistencia, devolver error; el siguiente intento es idempotente tanto si el commit sucedió como si no.
5. Publicar solo un aviso opcional después de persistir y no esperar su éxito para responder. El sondeo del Inbox es la recuperación si el aviso se pierde.

## Evidencia local


El [port Inbox](../../../../backend/src/saas/whatsapp-events/inbox.ts) adquiere conexión en hasta 1 s; la transacción Prisma tiene plazo de 2 s. PostgreSQL cancela locks a 500 ms, sentencias a 1.500 ms y protege sesiones inactivas en transacción a 5 s. Son parámetros locales; se comprobaron en la misma conexión después del fallo. La [ruta](../../../../backend/src/saas/whatsapp-events/ingress.ts) dispone de un plazo HTTP predeterminado de 5 s, configurable por composición entre 50 y 30.000 ms, separado del límite SQL. Un plazo HTTP vencido no produce un éxito tardío, aunque la transacción ya haya sido confirmada.

La [suite HTTP con PostgreSQL](../../../../backend/src/__tests__/saas/whatsapp-admission.postgres.test.ts) reprodujo bloqueo real y saturación antes de corregir. Después verificó 503 con bloqueo todavía retenido y cancelación efectiva (55P03), adquisición sin escritura tardía, cancelación de sentencia (57014), cancelación por backend, rollback y falta de confirmación. La pérdida de confirmación se inyectó **después de un commit real**; la pérdida de respuesta HTTP se probó cerrando el socket local y repitiendo sin duplicados. Cubrió rechazo de firma, integración desconocida, línea desactivada y lotes mixtos; los eventos de dos tenants y dos líneas se recuperaron por sondeo sin dependencia del broker. No se probó una partición física de red de PostgreSQL.

## Actualización de Fase 04.3.1

La designación concurrente ya no permite meter al Inbox un evento de otra línea con una instantánea anterior. Se conserva la cancelación efectiva y el ACK después de confirmar. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
