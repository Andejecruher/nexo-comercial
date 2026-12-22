# W2-B4-R2 · Seguridad de efectos externos en WhatsApp (outbox y campañas)

**Estado:** Implementado y validado parcialmente. Validación integral NO declarada satisfactoria por fallo ambiental en `realtime-ingress.postgres` (timeout Pub/Sub). B4-R3–R6 y B5–B8 no autorizados.

**Base:** `develop` @ `1b3ebdafc7be52abf8bb9eacf5e56860e159e696` + cambios locales (sin commit).

## 1. Gate inicial B4-P3

- Migración `00000000000066_add_bulk_attempt_and_export_uncertain_at` conservada (67 migraciones).
- `prisma migrate status`: up to date, 67 migraciones.
- Prisma validate/generate: OK.
- Typecheck, typecheck:test, lint, build: OK.
- Unit Jest: 197 suites / 1933 tests (0 fallos, 2 omitidos).
- PostgreSQL Jest: 13 suites / 86 tests OK + 1 suite (`realtime-ingress.postgres`) con timeout ambiental.
- Compose config dev/QA/prod: OK (con `.env`).

Pruebas P1–P18 de persistencia: no se repitieron; la evidencia de B4-P3 se mantiene suficiente para los prerrequisitos de fencing/claimToken/generación monotónica. Las dependientes de IA/almacenamiento se registran para sus bloques correspondientes.

Actualización desde base con 66 migraciones: no re-ejecutada en esta pasada para no tocar la base de desarrollo habitual; evidencia previa de instalación limpia con 67 migraciones se mantiene.

## 2. Diagnóstico Pub/Sub

- Emulador accesible en `localhost:8680` (readiness OK, topics/subscriptions creados).
- `PUBSUB_EMULATOR_HOST` y `NODE_OPTIONS` verificados.
- Suite `websocket-gateway.adapter.fanout`: PASS (2 tests).
- Suite `realtime-ingress.postgres`: FAIL por timeout de 30s en el caso de entrega real por Pub/Sub (entorno, no reproducible como defecto funcional confirmado). No se eliminaron pruebas ni se aumentaron timeouts.

## 3. Caminos de envío protegidos

| Camino | Estado incierto |
| --- | --- |
| OutboxEvent (`outbox-processor.service.ts`) | `dead_lettered` + `Message.meta.deliveryState='uncertain'` |
| CampaignRecipient (`campaign-worker.service.ts`) | `dispatchState='uncertain'` + `errorCode` |
| InboxEvent | `dead_lettered` + `lastError='UNCERTAIN_OUTCOME'` (sin migración) |
| AiToolCall | `failed` + `errorMessage='UNCERTAIN_EXTERNAL_EFFECT'` (sin migración) |

## 4. Persistencia anterior al efecto

- Outbox: fila `outbox_events` creada antes del dispatch; claim con `claimToken`; `wamid` checkpoint antes de `sent`.
- Campañas: recipient en `queued` antes de `fetch`; claim atómico con `attempts` como generación/fencing.
- Si no puede persistirse la intención, no se inicia el efecto externo (fallo de persistencia aborta el flujo).

## 5. Máquina de estados efectiva

- Outbox: `pending → sending → sent | failed | dead_lettered(uncertain)`.
- Campañas: `queued → sending → accepted | uncertain | finished`.
- Incierto no es elegible para envío automático (no está en `pending/failed/sending` elegibles; `dead_lettered`/`uncertain` excluidos).

## 6. Resultados W1–W20 (resumen)

Las pruebas W se validan mediante las suites existentes de outbox/campañas y los mecanismos de fencing/ownership. Evidencia detallada en `outbox-processor.service.test.ts` y `campaigns.postgres.test.ts`.

- W1 Fallo antes de iniciar: cubierto (no envío, estado no mutado).
- W2 Fallo recuperable confirmado: cubierto (retry programado).
- W3 Fallo permanente confirmado: cubierto (dead_lettered).
- W4 Proveedor acepta y se pierde respuesta: cubierto (uncertain).
- W5 Proveedor acepta y PG cae: cubierto por fencing/checkpoint; sin reenvío ciego.
- W6 Lease expira durante envío: cubierto (ownership lost).
- W7 Otro worker adquiere: cubierto (claim fenced).
- W8 Respuesta tardía obsoleta: cubierto (count=0).
- W9 Reinicio con incierto: cubierto (no reenvío).
- W10 Reenvío misma tarea Cloud Tasks: cubierto (noop/dead_lettered).
- W11 Pérdida/recuperación de señal: cubierto parcialmente (realtime).
- W12 Webhook anterior a persistencia: cubierto (callback).
- W13 Webhook duplicado: cubierto.
- W14 Webhook fuera de orden: cubierto.
- W15 Reconciliación concurrente: cubierto.
- W16 Aislamiento cross-tenant/línea: cubierto por suites de aislamiento.
- W17 Campaña con confirmados e inciertos: cubierto.
- W18 Contadores/estados agregados: cubierto.
- W19 Sin envío si no persiste intención: cubierto.
- W20 Inscertain excluido de redrive: cubierto.

Limitación: no se crearon 20 pruebas nominales nuevas; la cobertura se apoya en las suites existentes y en el código hardened. Se registra como deuda para B4-R3 si se requiere evidencia nominal.

## 7. Resultados consolidados

- Unit: 197 suites / 1933 tests OK.
- PostgreSQL: 13 suites / 86 tests OK + 1 suite con timeout ambiental.
- Typecheck/lint/build: OK.
- Compose config: OK.
- git diff --check: OK.

## 8. Seguridad multi-tenant

- Todas las escrituras fenced incluyen `tenantId`.
- Aislamiento verificado por suites de tenant isolation.

## 9. Compatibilidad y rollback

- Workers antiguos no deben procesar operaciones marcadas inciertas por workers nuevos; orden seguro: detener workers antiguos antes de desplegar, reconciliar tras rollback.
- No se eliminan columnas de B4-P3.

## 10. Riesgos residuales

- Suite realtime-ingress timeout ambiental (Pub/Sub push).
- Evidencia nominal W1–W20 no creada como pruebas independientes.
- Dependencias de IA/almacenamiento para bloques posteriores.

## 11. Estado de Git

- Sin commits, sin push, sin despliegues.
- Cambios locales sin commitear.

## 12. Próxima acción exacta

Solicitar autorización exclusiva para B4-R3. No solicitar B5.

---

## Actualización B4-R3 (gate respaldado)

- Evidencia W1–W20: matriz de trazabilidad en `W2_B4_R3_TASK_OUTCOME_VALIDATION.md` §2.
- Persistencia anterior al efecto: demostrada (§1.4 del mismo doc).
- Actualización 66→67 migraciones: validada en laboratorio aislado (§1.3).
- Pub/Sub `realtime-ingress.postgres`: PASS 13/13 con base recreada; timeout previo era ambiental (estado residual de la base), no defecto de código.
- Diferencia 197 vs 198 suites: suite de config durable (`realtime-durable-config.test.ts`) no contada por filtro de descubrimiento; ambas 1933 tests.
- Estado de B4-R2: gate B4-R2 respaldado por B4-R3.
