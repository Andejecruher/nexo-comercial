# Suspensión, conciliación y recuperación del piloto

**Rollback significa volver a OFF y preservar evidencia, no borrar el historial.** No promover a producción, no regresar a una ruta de envío legacy, no revertir migraciones validadas y no repetir despachos inciertos.

## Ante una alerta

1. **Acotar:** aplicar el [kill-switch](OBSERVABILITY_AND_KILL_SWITCH.md#accionamiento-inmediato), bloquear el egreso y registrar fecha UTC, ámbito con alias, causa y responsable. La seguridad puede suspender sin esperar una decisión comercial.
2. **Drenar sin nuevos intentos:** congelar la admisión de trabajos de envío y las reservas. Confirmar con una lectura autorizada que no se crean nuevos claims de despacho después de la desactivación. El trabajo ya reservado puede haber cruzado la frontera externa: no atribuir al corte una cancelación remota.
3. **Preservar:** guardar el estado durable y la trazabilidad mínima en el almacenamiento de pruebas autorizado; no copiar secretos ni payloads a tickets, logs, hojas compartidas o chats. Si se aísla el ingreso, aceptar que pueden quedar entregas no confirmadas; no fabricar un éxito. Priorizar preservar la deduplicación y los recibos.
4. **Conciliar y verificar:** comparar estado del outbox, lease y recibos por ámbito. Si la evidencia necesita al proveedor, no consultarlo sin permiso explícito y usar acceso aislado de solo lectura cuando esté disponible. La falta de recibo o un timeout no equivale a rechazo. No compartir destinatarios o identificadores externos en el informe general.

## Estados y tratamiento

| Estado al suspender | Acción |
| --- | --- |
| Pendiente sin autorización irreversible del intento | Congelar y cancelar según política, conservando ID, causa y registro auditable. No revivir al reactivar. Un trabajo que requiera nueva intervención pasa por autorización y cuotas nuevas, solo con evidencia de que no hubo despacho previo. |
| Lease antes de la autorización del intento | Invalidar la reserva mediante el mecanismo durable y preservar su precedencia. No confiar en una vista de estado retrasada; si no se puede demostrar que aún no alcanzó al proveedor, aplicar la política de desconocido. |
| Autorizado o enviado al proveedor, confirmación no demostrada | `unknown`: terminal para la selección automática, sin nuevo intento ni sustitución de ID; dejar evidencias de reconciliación y preservar el fencing aunque llegue una respuesta tardía. |
| Aceptado con evidencia | No reenviar. La recepción o lectura dependen de recibos verificados y con el mismo ámbito. |
| Rechazado confirmado, expirado o cancelado definitivamente | Conservar el resultado original. No activar reintentos automáticos al restaurar la operación. |

## Restauración del entorno privado

- Confirmar que se corrigió la causa y que las pruebas negativas vuelven a pasar. Para AV-03, comprobar presupuesto y cancelación reales, deduplicación posterior a desconexión y recuperación del pool en PostgreSQL local.
- Levantar primero el modo cerrado y sin egreso; validar roles, RLS, aislamiento del pool, H1–H4, salud, señales, claves y estado de cuotas. Conservar las migraciones validadas; si se vuelve al artefacto aprobado, verificar compatibilidad con el esquema presente antes de cambiar el proceso. No usar restauración de backup como mecanismo para “deshacer” envíos; no sobrescribir filas sin preservar evidencia y reconciliar estados.
- Auditar los trabajos retenidos y descartar que pueda alcanzarlos una reserva posterior. Hacer un ensayo con el proveedor falso y comprobar que cancelar, expirar o revocar no revive trabajo.
- Solo un nuevo permiso explícito y vigente para ese entorno, con responsables, allowlist, ventana y límites verificados, permite volver al piloto. Hasta entonces, **OFF**. La recuperación local no autoriza abrir webhooks, acceder al proveedor ni enviar mensajes reales.

## Actualización de Fase 04.3

En el ensayo seco se conserva el historial y se admite conciliación de recibos previos. La reactivación explícita exige resolver la ambigüedad y no revive pendientes de una generación invalidada. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

## Actualización de Fase 04.3.1

Tras un fallo de base puede no confirmarse la suspensión. No declarar el piloto detenido por ese retorno; mantener cerrado el egreso en un entorno real autorizado y volver a consultar el estado cuando exista acceso. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Actualización de Fase 04.4-A

En el artefacto actual no hay un receptor público segregado. El procedimiento de primera recepción conservador del [runbook](PILOT_EXECUTION_RUNBOOK.md) está pendiente. Si cuando exista un entorno autorizado no puede confirmarse la persistencia del corte, conservar «no confirmado»: mantener el bloqueo de egreso y pausar entradas ante problemas de autenticidad, alcance o durabilidad. No reemplazar la comprobación autorizada de estado y auditoría por un reinicio, por un dashboard sin datos o por un retorno de error. Nunca usar el rollback para abrir legacy, reintentar un `unknown` o declarar revertida una llamada externa.
