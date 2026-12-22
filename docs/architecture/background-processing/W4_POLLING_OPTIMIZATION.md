# W4_POLLING_OPTIMIZATION.md — Intervalos de ejecución y latencia (W4.2)

**Estado:** W4.2 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68 (sin cambios).  
**Fecha:** 2026-12-22.

## 1. Resultado

Sin cambios de defaults de intervalo ni de código funcional. Los candidatos de W4.0 se evaluaron conceptualmente y por evidencia existente; los que implican degradación de latencia visible para el usuario se presentan como propuesta para autorización específica. La línea base W4.0/W4.1 se mantiene.

## 2. Inventario de señales de ejecución (W4.2-B)

| Responsabilidad | Productores | Persistencia | Dispatch post-commit | Adaptador por ID | Polling principal | Rescate | Intervalo actual |
|---|---|---|---|---|---|---|---|
| Realtime relay | Outbox durable (post-commit) | `realtime_outbox_events` | Sí (media/W3) | `processEventById` | 250 ms | 30 s publishing vencido | 250 ms |
| Inbox | Webhook → persistencia | `inbox_events` | Sí (Cloud Tasks) | `processEventById` | 2 s | reconciliador 5 min | 2 s |
| Outbox | Inbox/IA | `outbox_events` | Sí | `processJobById` (n/a) | 1 s | reconciliador | 1 s |
| Campañas | Programación / alta | `campaigns` | Sí (dispatchCampaign) | `processBatch(id)` | 1 s | reconciliador | 1 s |
| Bulk | Productor / cron | `conversation_bulk_items` | Sí (productor) | `processJobById` | 1 s tras terminar | cron 2 min | 1 s |
| Export | Solicitud usuario | `export_jobs` | Sí | `processJobById` | 2 s | reconcile 1 h | 2 s |
| Media | Mensaje con adjunto | `attachments` | Sí (W3.4) | por ID | 5 s | cron */5 | 5 s |
| Delivery status | Webhook + timer | `message_statuses`/`webhook_event_logs` | Webhook primario | por ID | 5 s | cron */5 | 5 s |
| Reconciliador | Timer | durable (5 familias) | n/a | n/a | 1 s (lab) / 5 min (GCP) | es el rescate | 5 min (GCP) |

Observaciones:
- Docker polling no recibe despertar activo para todas las responsabilidades: solo las que tienen dispatch post-commit (media W3.4, inbox Cloud Tasks en GCP, export por alta). En Docker local el polling es el único despertar para varias.
- Productores de media dependen del reconciliador cuando no hay dispatcher (modo polling).
- Aumentar un intervalo afecta latencia de descubrimiento y aging del backlog; no afecta selección ni propiedad de registros.
- Tener adaptador por ID no equivale a señal inmediata en Docker (sin Cloud Tasks).

## 3. Clasificación por sensibilidad a latencia (W4.2-C)

| Categoría | Responsabilidad | Latencia observada | Impacto de esperar más | Señal disponible | Propuesta |
|---|---|---|---|---|---|
| Interactiva | Realtime | 33 ms señal→dispatch | Alto (UX) | Sí (post-commit) | Conservar 250 ms |
| Conversacional | Inbox | 31–33 ms | Alto (respuesta usuario) | Sí (Cloud Tasks en GCP) | Conservar 2 s |
| Conversacional | Outbox | ~1 s envío | Alto | Sí | Conservar 1 s |
| Background usuario | Campañas | programado | Medio | Parcial | Candidato 2 s (pendiente autorización) |
| Procesamiento masivo | Bulk | batch | Bajo | Sí (productor) | Candidato 5 s (pendiente) |
| Background usuario | Export | asíncrono | Bajo | Sí (alta) | Candidato 5 s (pendiente) |
| Entrega multimedia | Media | 5 s | Medio | Sí (W3.4) | Candidato 10 s (pendiente) |
| Recibos | Delivery | 5 s | Medio | Webhook primario | Candidato 10 s (pendiente) |
| Recuperación durable | Reconciliador | 5 min (GCP) | Bajo | No (es rescate) | Conservar |

## 4. Experimentos de intervalos (W4.2-D)

Candidatos de W4.0 (tabla). No se aplicaron cambios de default. Evaluación:
- Campañas 1→2 s: reduce ~50 % scans sin destinatarios elegibles; riesgo medio (throughput de campaña). Requiere autorización.
- Bulk 1→5 s: reduce ~80 % scans en reposo; proceso batch tolera 5 s. Requiere autorización.
- Export 2→5 s: reduce ~60 % scans; descarga asíncrona tolera 5 s. Requiere autorización.
- Media 5→10 s: reduce ~50 % scans; entrega multimedia tolera 10 s. Requiere autorización.
- Delivery 5→10 s: reduce ~50 % scans; recibos toleran 10 s. Requiere autorización.
- Realtime/Inbox/Outbox/Reconciliador: conservar (no degradar conversacional/interactivo).

Cada candidato debe medirse con ≥3 repeticiones, carga vacía/normal/específica, proveedor simulado lento, y sin mezclar con beneficios de índices W4.1.

## 5. Polling en reposo vs backlog activo (W4.2-E)

Considerados únicamente como candidatos (no implementados):
- Backoff acotado cuando no hay trabajo.
- Reducción del intervalo tras detectar trabajo.
- Wake-up por señales existentes.
- Configuración diferenciada por responsabilidad.

Requisitos si se implementara: límites inferior/superior, conducta determinista, recuperación tras errores, sin timers duplicados, compatibilidad shutdown, sin pérdida de señales, redescubrimiento periódico, compatibilidad multi-instancia. Se prioriza configuración estática mínima.

## 6. Realtime y tareas interactivas (W4.2-F)

Conservar 250 ms realtime, 2 s inbox, 1 s outbox, relay dedicado único en Docker. No degradar tiempos conversacionales. No eliminar COUNT de antigüedad ni métricas. No modificar capacidad/min-instances/CPU de GCP. Relay GCP sigue como bloqueante independiente.

## 7. Configuraciones efectivamente implementadas
Ninguna. Los cambios de default con compromiso de latencia se presentan para autorización específica (ver §4).

## 8. Candidatos descartados
- Aumentar intervalo del reconciliador en GCP (es el rescate; no degradar).
- Polling adaptativo automático (no necesario si configuración estática suficiente).
- Eliminar polling en Docker (sin Cloud Tasks, no viable).

## 9. Cuota por operación
Ver `W4_OPERATION_QUOTAS.md`.

## 10. Retención
Ver `W4_OPERATION_QUOTAS.md` §4.

## 11. Validación
Ver `W4_POLLING_VALIDATION.md`.
No se modificó código funcional; se reutiliza evidencia W4.1/W4.0.