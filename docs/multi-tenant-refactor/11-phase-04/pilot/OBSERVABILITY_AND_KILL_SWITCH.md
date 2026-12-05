# Observabilidad y suspensión del piloto

**No se configuraron métricas, alertas ni controles remotos.** Este inventario es un gate de preparación. Antes de recibir tráfico, comparar el tablero con los estados durables en un entorno aislado; la ausencia de datos o de alertas se interpreta como falla del control, no como éxito.

## Instrumentación mínima

Usar contadores monotónicos, gauges e histogramas. Etiquetas permitidas y acotadas: entorno, etapa, resultado, clase de error y rol de servicio; si se necesita una partición del piloto, usar un alias operativo sin vínculo público. No incluir tenant, línea, contacto, destinatario, ID externo o de correlación de alta cardinalidad, cuerpo, contenido multimedia, cabeceras, firmas, URLs privadas, tokens ni secretos. No guardar SQL con parámetros ni respuestas del proveedor. El registro restringido de un incidente conserva hora UTC, alias y decisión, con acceso y retención aprobados por seguridad.

| Señal | Métrica propuesta | Interpretación y fuente |
| --- | --- | --- |
| Webhooks aceptados y rechazados | `pilot_webhook_total{outcome,reason}` | Separar desafío, rechazo de firma/ámbito, error temporal, confirmación y repetición. Una entrega válida se cuenta confirmada después de la escritura durable; contabilizar duplicados aparte de filas nuevas. |
| Eventos pendientes e Inbox | `pilot_inbox_pending`, `pilot_inbox_oldest_seconds`, `pilot_inbox_persist_seconds` | Leer estado transaccional autorizado; medir tiempo de admisión a commit, no a publicación. |
| Lotes y claims | `pilot_batch_windows{state}`, `pilot_batch_window_seconds`, `pilot_claim_active{stage}`, `pilot_claim_expired_total{stage}` | Detectar generaciones estancadas y leases vencidos; contar renovaciones por separado. |
| Reintentos y despacho | `pilot_retry_total{stage,reason}`, `pilot_dispatch_total{outcome}`, `pilot_dispatch_in_flight` | Separar etapas internas de intentos al proveedor. Desglosar `accepted`, `rejected`, `unknown` y `cancelled`; `accepted` no significa entregado. Cualquier reintento automático de proveedor es una violación. |
| Recibos y tiempo de proceso | `pilot_receipt_pending`, `pilot_receipt_oldest_seconds`, `pilot_processing_seconds{stage}` | Separar evidencia de recepción y tiempo hasta persistir su proyección. No deducir lectura a partir de una aceptación. |
| Autenticación con proveedor | `pilot_provider_auth_failure_total{class}` | Clase controlada, sin valores ni respuesta del proveedor. Dejar de despachar y revisar rotación y permisos. |
| Pool y cancelación | `pilot_pool_wait_seconds{role}`, `pilot_pool_capacity_ratio{role}`, `pilot_db_timeout_total{role,kind}` | Observar espera, saturación, timeout de admisión, sentencia y lock. Un plazo del cliente no acredita liberación del recurso. |
| Workers y polling | `pilot_worker_heartbeat_age_seconds{stage}`, `pilot_poll_recovered_total{stage}`, `pilot_broker_failure_total{operation}` | Distinguir salud del worker, notificación opcional del broker y eventos efectivamente recuperados por sondeo. |
| Gates y cuotas | `pilot_enabled`, `pilot_stop_total{reason}`, `pilot_policy_violation_total{control}`, `pilot_attempts_today` | Contar desde la autoridad durable, no desde el navegador. El contador UTC no se reinicia con procesos o despliegues. |

## Umbrales de suspensión

Los umbrales son propuestas operativas conservadoras, no capacidad demostrada ni límites de Meta. Configurarlos y probar alarmas con fixtures; un turno del piloto requiere operador y responsable de respuesta.

- **En el primer evento:** un `unknown`, cruce de ámbito, intento fuera de allowlist, firma inválida aceptada, intento que excede cuota, segundo despacho concurrente, reintento externo automático, credencial expuesta, error de autenticación del proveedor o pérdida de auditoría/telemetría. Bloquear nuevos despachos. Una firma inválida **rechazada** no se trata como incidente de cruce; vigilar el volumen de rechazos.
- **Durabilidad y capacidad:** suspender ante cualquier respuesta de éxito sin confirmación durable, una falla de admisión que deje el pool sin capacidad de recuperarse, dos timeouts consecutivos de admisión, tres errores temporales de ingreso en 60 s, o un evento/recibo interno no proyectado en 60 s. El vencimiento del permiso o un heartbeat de etapa sin renovar durante 15 s impiden despachar.
- **Visibilidad del operador:** si fallan lectura autorizada, tablero o conciliación durable, no enviar desde una vista desactualizada. Para AV-01/02, probar una recarga/autorización en el mismo ámbito; si no se recupera con evidencia confiable, mantener cerrado. Fallos de Pub/Sub no fuerzan la parada por sí solos si el polling demuestra progreso durable dentro del umbral.

## Accionamiento inmediato

1. El operador o responsable revoca el permiso temporal y pone en `OFF` el control durable global. No depender del dashboard: disponer de un canal administrativo restringido y auditable fuera de la UI de mensajería.
2. Cerrar el egreso a Meta desde el entorno del piloto y verificar cero autorizaciones nuevas. Si la autoridad del switch no responde, usar el corte de red de ese entorno; si hay un incidente de secreto, revocar solo la credencial comprometida. El corte no retira operaciones que ya cruzaron la frontera.
3. Mantener observación y conciliación de solo lectura. Aislar el ingreso solo si existe riesgo de cruce, firma, indisponibilidad sin acuse seguro o compromiso; no responder éxito artificialmente para silenciar reentregas.
4. Aplicar el [rollback](PILOT_ROLLBACK_PLAN.md). No reactivar automáticamente por una alarma resuelta ni por reiniciar el proceso.

Prueba previa: repetir el corte en una composición local con dos procesos y adaptador falso; comprobar permiso expirado o revocado, autoridad caída, ausencia de nuevas invocaciones, tratamiento de una invocación ya autorizada, y registros mínimos de auditoría.

## Instrumentación seca de Fase 04.3

El [monitor del perfil local](../../../../backend/src/saas/whatsapp-events/pilot-telemetry.ts) registra resultados admitidos o denegados, plazos (cuerpo, lock, sentencia y conexión), fallos de etapas y avance observado por sondeo. La [migración 18](../../../../backend/prisma/saas/migrations/00000000000018_whatsapp_pilot_telemetry/migration.sql) proyecta, solo para el worker y el ámbito exacto, suspensión, intentos en curso, cupo consumido en UTC, Inbox pendiente, claims expirados y resultados desconocidos pendientes de conciliar. No se expone por HTTP ni se incluyen destinatarios, credenciales o contenido. Los contadores locales se reinician con el proceso; el estado y las cuotas de PostgreSQL no. Las alarmas de servicio y la prueba de su entrega siguen fuera de la ejecución seca.

## Actualización de Fase 04.3.1

La fábrica de observaciones tiene un tipo de retorno explícito. Se conservan solo etiquetas acotadas. La suspensión de emergencia es independiente del estado de lectura del tablero. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Regla de parada para la primera recepción autorizada

El umbral de esta primera sesión es más conservador que las tolerancias generales anteriores: detener ante el **primer fallo de admisión HTTP inesperado** o, sin esperar umbrales adicionales, ante un `unknown`, un intento fuera de lista, un exceso de cuota, un ámbito incoherente, un evento perdido o un efecto duplicado, fallo de autenticación/autorización no previsto, secreto expuesto, estado no verificable o indicio de acceso cruzado. Una negativa esperada que no persiste ni envía es prueba de control, no un fallo de admisión.

No declarar el piloto detenido por leer un tablero. Exigir confirmación durable y una lectura independiente de estado con la sesión autorizada; comparar época/motivo y corte de reservas. El [puerto interno seco](../../../../backend/src/saas/whatsapp-events/pilot-operator.ts#L22-L58) distingue confirmado de `unconfirmed`, no opera con Meta y no convierte en éxito una espera agotada. Si la suspensión es no confirmada, mantener denegado el egreso, aislar el ingreso cuando corresponda y escalar; comprobar el estado nuevamente sin armar ni reintentar despachos. Véanse el [runbook](PILOT_EXECUTION_RUNBOOK.md#3-límites-y-suspensión) y [rollback](PILOT_ROLLBACK_PLAN.md).
