# Validación de seguridad

Las consultas aplican RBAC, plan y grant específico; las FKs y RLS mantienen el aislamiento aun fuera de los filtros HTTP. El runtime no escribe historia, no puede ejecutar los helpers de persistencia y no recibe claves de archivos. El pool se prueba con una sola conexión runtime y consultas sin contexto. Los rechazos de UUID cubren tanto empresas distintas como conversaciones distintas de una línea.

No se modificaron las funciones que contienen H1 o corrigen H2, H3 y H4. Véase el [registro anterior](../08-phase-01/SECURITY_REMEDIATION_REPORT.md) y los [resultados](TEST_RESULTS.md) para la evidencia nueva. Daybreak no se invocó y no se intentó eludir sus restricciones.

## Revisión independiente · sólo lectura

La revisión no encontró hallazgos **HIGH ni CRITICAL** en la superficie habilitada. Confirmó bajo PostgreSQL que:

- Las 10 tablas fuerzan RLS, runtime no puede mutarlas ni ejecutar helpers de persistencia y los roles de prueba carecen de `BYPASSRLS` y superusuario.
- Sin contexto no se ven conversaciones, mensajes, tickets ni adjuntos. Un actor válido sólo ve sus líneas concedidas y sus marcadores de lectura; un tenant que no corresponde no devuelve conversaciones.
- Las relaciones de tickets, mensajes, estados y adjuntos retienen todo el scope. Las funciones definidoras fijan el `search_path` y el rol runtime no puede leer claves de objetos ni datos crudos de mensajes.

Se revisó de forma estática el código de los cuatro triggers finales de inmutabilidad: el clon de pruebas de la revisión no contenía esos triggers. La migración final completa sí se aplicó desde cero en la validación funcional. La revisión nativa no generó recibo: la preinspección no pudo fijar el candidato con el directorio Git de sólo lectura; no se inició ninguna transacción nativa. Esta limitación no afecta la revisión independiente ejecutada.

**Fase 04:** la escritura operativa requiere probar que la revocación concurrente de un rol ordena correctamente una nueva asignación. La validación de asignación actual bloquea filas de grant, línea, membresía e identidad, no las de roles y permisos. Runtime no realiza esa escritura hoy.
