# W3_CONCURRENCY_VALIDATION.md — Concurrencia, fairidad, paginación y fault injection (W3.5-E/F/G)

**Estado:** W3.5 COMPLETADO en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Checkpoint W2:** `441a199bc9378183ee5e6b4ba288243a96017feb`
**Fecha:** 2026-12-22.

## 1. Entorno

- PostgreSQL 16 aislado `nexo-w35-9f3a-lab-postgres-1` (`127.0.0.1:25432`; bases `nexo_w35`, `nexo_w35_tests`, `nexo_w35_fault`), 68 migraciones.
- Emulador Pub/Sub aislado `127.0.0.1:28680`; proveedor WhatsApp simulado localmente mediante preload `/tmp/opencode/w35lab/fault-preload.js` que intercepta el fetch al host de prueba; sin llamadas reales.
- Evidencia cruda (no versionada): `/tmp/opencode/w35lab/fault-reports/fault-injection.json`, `/tmp/opencode/w35lab/fault-reports/worker-*.log`, `/tmp/opencode/w35lab/fault-stderr.log`, `/tmp/opencode/w35lab/reports/w35-extra-all.json`, `/tmp/opencode/w35lab/logs/*`. Arneses: `/tmp/opencode/w35lab/fault-injection.js`, `/tmp/opencode/w35lab/bench-extra.js`.

## 2. W3.5-E · Media post-commit en PostgreSQL real

Pruebas nuevas:

- `backend/src/__tests__/postgres/message-media-post-commit.postgres.test.ts` — 5 tests PostgreSQL reales:
  1. `commits attachment, message and outbox before invoking the media dispatcher`.
  2. `rolls back attachment and outbox and emits no dispatch when the transaction fails`.
  3. `keeps the attachment durable when media dispatch fails and lets the reconciler recover it`.
  4. `claims a pending attachment once when two processing signals race`.
  5. `persistMessageWithOutbox keeps the pending attachment recoverable by the reconciler`.
- `backend/src/__tests__/unit/message-service-media-dispatch.test.ts` — 5 tests unitarios (dispatch tras commit, fallo de dispatcher conserva attachment, modo polling sin dispatcher, rollback sin dispatch, replay por idempotencia sin re-despacho).

Criterios demostrados:

| Criterio | Evidencia |
|---|---|
| Attachment durable antes del dispatch | Test PostgreSQL 1 y unitario 1: fila creada y visible antes de invocar dispatcher |
| Transacción exterior terminada antes de despachar | Test PostgreSQL 1 verifica commit/estado persistido; dispatcher recibe el ID tras el commit |
| Transacción revertida no produce dispatch | Test PostgreSQL 2 y unitario 4: rollback deja tablas vacías y dispatcher no llamado |
| Fallo del dispatcher no elimina attachment | Test PostgreSQL 3 y unitario 2: attachment sigue `pending`; `reconcile` lo despacha/recupera |
| Reconciliador recupera señal perdida | Test PostgreSQL 3: `recovery.calls.media` incluye el attachment; `failed=0` |
| Dos señales no duplican efecto | Test PostgreSQL 4: claim condicional deja una señal `processed` y la otra no procesa de nuevo |
| Claim y fencing preservados con polling/dispatch inmediato | Test PostgreSQL 4 y tests de generación/lock existentes |
| Dispatcher opcional compatible con polling | Test unitario 3: sin dispatcher no falla y queda recuperable por reconciliador |
| Contrato público de `sendMedia` intacto | Tests unitarios/PostgreSQL compilan contra la firma existente; sin cambios de contrato |
| `persistMessageWithOutbox` sigue recuperable | Test PostgreSQL 5: attachment pendiente recuperado por reconciliador |

`persistMessageWithOutbox` conserva la estrategia reconciliador-only documentada en `W3_RECONCILIATION_DESIGN.md`; no se añadió un segundo outbox ni dependencias.

## 3. W3.5-F · Fairidad, concurrencia y paginación con 3 tenants

Pruebas PostgreSQL nuevas (`backend/src/__tests__/postgres/background-task-reconciler.postgres.test.ts`, 10 tests):

- Paginación de inbox por `id` ascendente con `maxPerType` y exclusión de leases activos.
- Descubrimiento multi-tenant y progreso de cada tenant entre ejecuciones.
- Aislamiento de fallos por señal conservando trabajo durable.
- Dos reconciliadores concurrentes sin deadlocks y orden por `id` en export.
- Paginación de batch windows por keyset (cambios de elegibilidad durante dispatch no saltan filas).
- No starvation de ventanas batch posteriores cuando aparecen filas elegibles nuevas al inicio.
- Progreso de 3 tenants por encima de `maxPerType`, registrando el sesgo de orden por `id`.
- Límite de falta de fairidad con backlog desbalanceado de un tenant entre ejecuciones capped.
- Contención de cambios de estado y adiciones continuas durante paginación keyset de inbox.
- Coordinación de dos reconciliadores concurrentes con un claim de polling activo entre tenants.

### Defecto corregido en W3.5-F

- **Antes:** `reconcileType` usaba `cursor: { id: cursor }, skip: 1` de Prisma. Si la fila del cursor cambiaba de estado durante el dispatch, el keyset podía omitir la siguiente fila elegible en la misma ejecución y dejarla para una ejecución posterior; los batch windows usaban `OFFSET` sobre conjunto ordenado.
- **Después:** keyset real por `id: { gt: cursor }` en todos los tipos del reconciliador (campaign, inbox, outbox, realtime, export, bulk, media) y keyset por tupla `(ready_at, phone, tenant_id, generation) > (...)` en batch windows (sin `OFFSET`).
- **Resultado:** cambios de estado/adiciones durante paginación no producen omisión permanente; filas no despachadas siguen eligibles y se redescubren. Los 10 tests PostgreSQL nuevos y la suite completa pasan.

### Mediciones reales de fairidad (extra benchmark)

- **Backlog multi-tenant:** 450 eventos de inbox (150 por tenant A/B/C), 60 ciclos, 1 ciclo capped, 450 intentos/efectos, 0 pendientes; SQL 1921/min, `totalExecMs=141,45`; latencia de ciclo mediana 5 ms, máx 101 ms; startup 165 ms, connect 34 ms, shutdown 27 ms, RSS 100568→118864 KiB, `cpuTicksDelta=89`.
- **Primer dispatch por tenant (relativo al inicio):** A 28 ms, B 82 ms, C 1122 ms (latencias desde semilla: 287/341/1381 ms). El sesgo por `id` entero es visible: no se garantiza fairidad por tenant; el límite `maxPerType` acota el progreso y la idempotencia/claims evitan duplicar efectos.
- **Backlog vacío:** 61 ciclos, 581 SQL/min, `totalExecMs=22,21`, latencia mediana 4 ms/máx 30 ms, 0 efectos, startup 152 ms, connect 32 ms, shutdown 24 ms, RSS 98380→112784 KiB, `cpuTicksDelta=60`.

No se introdujo scheduler complejo, liderazgo nuevo ni persistencia nueva; no se confunde `maxPerType=250` con fairidad demostrada.

## 4. W3.5-G · Fault injection con procesos reales

Evidencia: `/tmp/opencode/w35lab/fault-reports/fault-injection.json`; invariantes finales todos `true`:

- `durable_work_never_disappears`
- `uncertain_effects_not_auto_resent`
- `old_owner_writes_rejected`
- `terminal_rows_not_rerun`
- `recovery_rediscovers_eligible_work`
- `multitenant_isolation_preserved`

| Escenario | Observación real | Resultado |
|---|---|---|
| Señal de despacho perdida + reinicio | Fila outbox `pending` y inbox `pending` con polling deshabilitado; al reiniciar worker, reconciliador descubre y ejecuta; outbox `sent`, inbox `processed`; latencia descubrimiento 1032 ms; 1 llamada a proveedor; reintento terminal `/tasks/process-outbox` e `/tasks/process-inbox` devuelven `{"status":"noop"}` sin nueva llamada | Conforme |
| Dispatch duplicado | Dos solicitudes concurrentes: una 200 `processed`, otra 500 `processing_failed`; outbox `sent`; exactamente 1 llamada a proveedor; tercera llamada terminal 200 `noop`, sigue 1 llamada | Efecto único; respuesta 500 en duplicado anotada como límite observado |
| Claim vencido + multi-tenant | Outbox `sending` e inbox `processing` vencidos recuperados; outbox fallido con `next_retry_at` vencido de tenant B enviado; filas actualizadas bajo su propio tenant; 2 destinos telefónicos distintos | Conforme; aislamiento preservado |
| Reinicio de relay + Pub/Sub temporalmente caído | Relay 1 publica r1 y para limpio; con proxy caído r2 queda `publishing` con `attempts:0`; relay 2 sale con código 1 a los 10.021 ms sin `realtime_relay.stopped`; al restaurar proxy y adelantar `next_retry_at`, relay 3 publica r2 (`published`) y para limpio | Recuperación durable conforme; timeout de apagado del relay bajo fallo anotado como riesgo residual |
| PostgreSQL temporalmente no disponible (proxy) | Worker `/ready` 200; request devuelve 500 `processing_failed`; fila permanece `pending` con `retry_count:0`; al restaurar proxy, un intento de recuperación devuelve 200 `processed` y fila `sent`; 1 llamada a proveedor | Conforme |
| Transferencia de ownership | Transferencia a `transfer-owner-w35` en vuelo; dueño antiguo termina 200 `processed` pero su escritura tardía afecta 0 filas; fila permanece `sending` con `wamid:null,sent_at:null` y owner nuevo; log `outbox.ownership_lost`; 1 llamada externa ocurrida antes de la transferencia | Fencing de escritura tardía conforme |
| Operación externa incierta | TypeError del proveedor simulado → primera respuesta 500 `processing_failed`; outbox `dead_lettered`, `retry_count:1`, `last_error:"TypeError"`; meta del mensaje `deliveryState:"uncertain"`, `deliveryErrorCode:"TypeError"`; segunda solicitud 200 `noop`; exactamente 1 llamada total | Sin reenvío automático conforme |

## 5. Riesgos y límites observados

- El duplicado concurrente de `/tasks/process-outbox` puede devolver 500 `processing_failed` en el segundo request aunque el efecto se haya aplicado una sola vez; es una respuesta no ideal para Cloud Tasks, no una duplicación de efecto.
- El relay dedicado con Pub/Sub caído no completó apagado limpio dentro del plazo y salió por timeout (código 1); el trabajo durable se recuperó al volver el broker. Se documenta como anomalía de apagado, no como pérdida de trabajo.
- La recuperación de la señal perdida depende de la frecuencia del reconciliador (observado ~1 s en el laboratorio con polling deshabilitado y reconciliación periódica); no es una garantía de latencia de producción.
- La prueba de billing/efectos externos usa proveedor simulado; no se llamó a WhatsApp/GCP real.

## 6. Clasificación

**W3.5-E, W3.5-F y W3.5-G: COMPLETADOS** en alcance local/versionado. Se corrigió el defecto de paginación keyset y se conservan las garantías W2 de fencing, incertidumbre, idempotencia y aislamiento multi-tenant. **W3.5: COMPLETADO en alcance local/versionado**.
