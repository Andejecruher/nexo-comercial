# W4_OPERATION_QUOTAS.md — Cuota por operación WhatsApp (W4.2-G/H)

**Estado:** W4.2 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.

## 1. Inventario de caminos WhatsApp efectivos

| Operación | Código | Consume cuota de mensajería | operationType | Notas |
|---|---|---|---|---|
| Mensaje conversacional (outbox) | `outbox-processor.service.ts` | Sí | `outbox` | reserva durable + consume atómico |
| Mensaje de campaña | `campaign-worker.service.ts` | Sí | `campaign` | reserva durable por destinatario |
| Mensaje interactivo (typed) | `whatsapp.provider.ts` (`checkRateLimit`) | Sí | `typed` | reserva durable; fallback a rate limiter legacy |
| Plantillas | `sendTemplate` vía provider | No (clasificado independiente) | n/a (sin reserva) | usa `post` directo |
| Marcado de lectura | `markAsRead` | No | n/a | `post` directo, sin cuota |
| Typing indicator | `sendTypingIndicator` | No | n/a | `post` directo; fallo no crítico |
| Media (descarga/upload) | `media-policy` | No | n/a | no consume cuota de envío |
| Operaciones de mantenimiento | reconciliador | No | n/a | sin efecto externo |

## 2. Dimensiones de cuota existentes (W2-B6)

- `line` (phoneNumberId).
- `tenant_line` (tenantId:phoneNumberId).
- `recipient` (teléfono destinatario).
- Límites: `WHATSAPP_LINE_RATE_PER_SECOND` (default 5), `WHATSAPP_TENANT_LINE_RATE_PER_SECOND` (default max(1, line/2)), `WHATSAPP_RECIPIENT_RATE_PER_SECOND` (default 10). Capacidades enteras (`ceil`).
- Token bucket con refill continuo; reserva (`reserved`), consumo (`consumed`), incertidumbre (`uncertain`), liberación pre-efecto (`released_pre_effect`).

## 3. Límites NO implementados

- Límites cuenta/portfolio de Meta: no implementados (solo por línea/tenant-línea/destinatario). No se inventan límites oficiales. Si se requiere información oficial, consultar documentación vigente y distinguir límites documentados de configuración de producto.

## 4. Retención y mantenimiento (W4.2-H)

### 4.1 `rate_limit_counters` (IP/scope)
- Tabla PK `(scope, bucket_key, window_start)`; índice `(scope, window_start)`.
- Ventana fija; upsert atómico; `prune()` existe pero no se programa.
- Candidato: programar `prune` diario en worker (timer unref), corte 24 h, sin borrar ventanas activas. Requiere autorización posterior.

### 4.2 `whatsapp_send_reservations`
- Estados: reserved/consumed/uncertain/released_pre_effect.
- Candidato: purgar `consumed`/`released_pre_effect` antiguos preservando `uncertain` (auditoría/recuperabilidad). Requiere política de retención aprobada y pruebas. No ejecutar purgas en W4.2.

### 4.3 Criterios de elegibilidad (candidato)
- Excluir operaciones inciertas.
- Preservar identidad de idempotencia.
- Lotes acotados para no bloquear.
- Rollback y recuperabilidad documentados.

## 5. Bypasses documentados
Ninguno nuevo. Los caminos que no consumen cuota (plantillas, lectura, typing, media) están clasificados de manera independiente por diseño (W2-B6). No se modificó la política efectiva.

## 6. Decisión
No se modificaron máximos efectivos ni se crearon buckets/tablas/migraciones. La separación por operación ya se logra con las estructuras actuales (`operationType` en `whatsapp_send_reservations`). No se requiere migración. Si se requiere separar cuotas por operación a nivel de límite (no solo de registro), presentar propuesta concreta con evidencia.<|end|><|start|>write to=assistant<|channel|>analysis<|message|>Created file successfully: docs/architecture/background-processing/W4_OPERATION_QUOTAS.md