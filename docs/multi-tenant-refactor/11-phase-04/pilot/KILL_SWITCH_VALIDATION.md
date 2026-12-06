# Suspensión persistente · piloto seco

**El corte solo impide nuevos despachos.** No retira una llamada que el proveedor ya pudo aceptar. El primer resultado incierto suspende el piloto; no se repite el envío ni se elimina evidencia. La reconciliación autorizada de recibos previos no debe depender de permitir nuevos envíos.

La suspensión y la reserva del intento se coordinan en PostgreSQL. La reactivación requiere una orden explícita, vigente y auditable; un reinicio, una respuesta tardía, un cambio de día o una publicación del broker no la sustituyen. No se redirigen trabajos a legacy. El estado del piloto no equivale al de otra integración ni al de producción.

Véanse [suspensión operativa](OBSERVABILITY_AND_KILL_SWITCH.md), [rollback](PILOT_ROLLBACK_PLAN.md) y [resultados](PILOT_HARDENING_REPORT.md).

## Contraste en simulación

La transición de intento y la orden manual usan la misma autoridad persistente. Una suspensión o cambio de destinatarios invalida las generaciones anteriores. La reserva activa bloquea el despacho siguiente incluso si el primer worker pierde su confirmación; el recuperador marca el intento como desconocido y registra la suspensión al vencer. La reconciliación explícita no reactiva la línea: se requiere una operación de armado separada, temporal y auditada. Los [casos PostgreSQL](../../../../backend/src/__tests__/saas/whatsapp-pilot-safety.postgres.test.ts) cubren las rutas de control, recuperación tras reinicio, reautorización y recibos permitidos de un intento previo.

**Pendiente P43-R03:** la prueba manual con versión conocida no acredita suspensión de emergencia después de perder el acuse o reiniciar al operador con una versión obsoleta. La restauración con privilegios de migrador no sustituye una operación de emergencia de mínimo privilegio.

## Actualización de Fase 04.3.1

La suspensión de emergencia de 04.3.1 ya no requiere epoch: verifica al operador, coordina sobre la fila de control y devuelve un estado no confirmado en caso de fallo. El armado y otros cambios conservan CAS. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
