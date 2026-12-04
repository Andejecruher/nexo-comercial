# Asignaciones y revocación concurrente

La asignación bloquea las filas que justifican el acceso del solicitante y del destinatario: membresía, identidad, acceso a línea y roles efectivos; las operaciones humanas también verifican sesión, disponibilidad y plan. El punto de serialización es el bloqueo de las filas vigentes, no una comprobación previa en memoria. Una revocación que gana el bloqueo hace fallar la escritura; una transferencia válida cierra la asignación anterior sin borrar historial.

La asignación existente no concede acceso. Historial y realtime comprueban la autorización actual; los envíos pendientes revalidan sesión, permiso, línea e integración antes de autorizar el intento. El marcador de lectura es por membresía y se actualiza sólo para la conversación autorizada.

La regresión PostgreSQL verifica con `pg_blocking_pids` que la escritura espera a una transacción que revoca un rol. Tras el commit de la revocación el insert se rechaza y el historial existente permanece. Referencias: [migración 13](../../../backend/prisma/saas/migrations/00000000000013_whatsapp_human_attention/migration.sql) y [test](../../../backend/src/__tests__/saas/whatsapp-events.postgres.test.ts).
