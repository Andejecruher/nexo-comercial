# Ventanas, generaciones y leases

La ventana se identifica por `(tenant_id, line_id, normalized_phone)` y el trabajo agrega `generation`. Cada ventana admite hasta 128 elementos. Una llegada a una ventana abierta desplaza el cierre hasta el menor de dos plazos: llegada más demora por inactividad, o inicio de la ventana más espera máxima. Un lote ya reclamado no acepta elementos nuevos; los sucesores esperan a que el predecesor llegue a estado terminal. El orden de drenaje usa timestamp de origen, hora de recepción e ID.

Las instancias compiten con `FOR UPDATE SKIP LOCKED`, tiempo de PostgreSQL y un nuevo token por intento. Sólo se puede renovar o confirmar con el token vigente antes del vencimiento. El backoff es por trabajo; al agotar ocho intentos se retiene el evento y el trabajo queda fallido para diagnóstico. La desactivación de una línea cancela sus ventanas pendientes sin borrar datos ni reactivarlas posteriormente.

Los nuevos gates de simulación usan los valores base de legacy: 0 ms de inactividad (elegible de inmediato) y máximo de 30.000 ms. Se pueden configurar fuera de banda por integración; cada generación fija sus propios valores. Al actualizar, los gates existentes conservan los 3.000 ms y las ventanas iniciadas conservan su vencimiento fijo. No se lee ni cambia la configuración legacy desde SaaS.

El worker de simulación materializa un reclamo dentro de una operación SQL acotada a 1.500 ms, muy por debajo del lease de 30 s. No mantiene un heartbeat externo que compita por la fila del lote. Se conserva la operación de renovación con fence para los reclamos que aún son válidos.

Referencias: [ventanas y claims](../../../backend/prisma/saas/migrations/00000000000008_whatsapp_batch_leases/migration.sql), [política deslizante](../../../backend/prisma/saas/migrations/00000000000015_whatsapp_batch_history/migration.sql) y [worker](../../../backend/src/saas/whatsapp-events/batches.ts).
