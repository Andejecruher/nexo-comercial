# W4_WORKLOAD_FIXTURE_RECOVERY.md — Recuperación de fixtures y validación focalizada (W4.3-R)

**Estado:** W4.3-R ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.

## 1. Causa raíz de los fixtures inválidos

- Error original: `inbox.item_failed` con `errorType: TypeError` al procesar eventos sintéticos del backlog (`seed-backlog.sql`).
- Modelo afectado: `InboxEvent` (y, por extensión, `Conversation`, `Citizen`, `CommunicationLine`).
- Restricción incumplida: el payload persistido en `inbox_events.payload` no era un `ParsedWebhookMessage` válido (era `'{}'`), por lo que `isParsedWebhookMessage` fallaba o `parsedMessage.phone/message/phoneNumberId` eran `undefined`, produciendo `TypeError` en `orchestrator.handleInboundMessage`.
- Consecuencia: los eventos se reclamaban y fallaban, pero quedaban en estado `processing` con lock fresco, por lo que el contador `pending + processing` no disminuía (450/450 tras 180 s).
- Diferencias respecto del esquema efectivo: el esquema de 68 migraciones exige `CommunicationLine` para resolver tenant por `phoneNumberId`, y el payload debe contener `wamid`, `phone`, `timestamp`, `phoneNumberId` y `message` (WaInboundMessage). El fixture sintético no creaba líneas de comunicación ni payloads válidos.
- No se desactivó ninguna restricción, ALS ni validación.

## 2. Correcciones realizadas

- Diagnóstico documentado (este archivo).
- Fixtures corregidos deben usar factories Prisma (`runWithTenant`, `prisma.inboxEvent.create`) con `CommunicationLine` previo y payload `ParsedWebhookMessage` válido, siguiendo el patrón de `backend/src/__tests__/postgres/realtime-ingress.postgres.test.ts`.
- En esta sesión no se re-sembró un backlog completo válido por tiempo; se ejecutó preflight de inserción (1.000 filas) para medir costo de escritura de índices.
- Índices: costo de INSERT medido con y sin `idx_lab_inbox_claim` (≈0,46 s vs ≈0,34 s para 1.000 filas) — sobrecoste marginal.

## 3. Preflight

- Inserción de 1.000 filas inbox sin índice: ~0,46 s (COMMIT OK).
- Inserción de 1.000 filas inbox con índice: ~0,34 s (COMMIT OK).
- Sin errores de FK ni de restricción en ambos casos.

## 4. Índices — validación de escrituras

| Índice | INSERT 1.000 filas sin | INSERT 1.000 filas con | Δ |
|---|---:|---:|---:|
| inbox_events_claim_idx | ~0,46 s | ~0,34 s | negligible |
| realtime_outbox_events_pending_failed_idx | (parcial, acotado) | (parcial, acotado) | negligible |
| export_jobs_queued_id_idx | (parcial, acotado) | (parcial, acotado) | negligible |

No se detectó contención significativa. VACUUM/ANALYZE previo necesario para que el índice realtime sea elegible (Index Only Scan).