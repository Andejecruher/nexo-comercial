# W5.0-E — Auditoría de fairness

**Estado:** W5.0 (solo lectura, sin implementación).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Unidades de concurrencia y orden por procesador

| Procesador | Descubrimiento | Lote máximo | Concurrencia | Orden | Locks | Fairness actual |
| --- | --- | --- | --- | --- | --- | --- |
| Inbox | `SKIP LOCKED` / claim condicional por ID | 10 eventos (batch 30) | Secuencial por lote | Por `id` asc | Advisory por tenant+phone | Sesgo por `id` entre tenants |
| Outbox | Claim SQL/por ID | 20 eventos | 20 concurrentes por lote | Por `id` | Claim por fila | Sesgo por `id` |
| Campañas | `processBatch` | 10 campañas, 25 destinatarios/campaña, grupos de 5 | Hasta 5 envíos paralelos por campaña | Por `id`/campaign | `queued→sending` por attempts | Throttle por phoneNumberId |
| Bulk | Advisory lock global + cooldown | 10 items (worker), 100 (cron) | Secuencial | `job.createdAt asc, id asc` | Advisory global `74623981` | Global serialization; sesgo por job/tenant |
| Export | `queued→processing` condicional | 1 por tick | Secuencial | Por `id` | Sin lock exclusivo de limpieza | Por `id` |
| Media | Claim condicional con intentos | 5 (worker), 30 (cron) | Secuencial | Por `id` | `lockedAt`/intentos | Por `id` |
| Realtime | Claim SQL/por ID | 20 eventos | 4 publicaciones paralelas | Por `id` | Token por claim, 30 s | Por `id` |
| Reconciliador | Páginas de 50, tope 250 por tipo | 250 por tipo | Dispatch paralelo por tipo | Por `id` asc | Sin lease propio | Sesgo por `id` |
| Cuota WhatsApp | Reserva atómica por operación | N/A (por operación) | Transacción corta | N/A | Locks de fila por dimensión | Fair-share por tenant via bucket `tenant_line` |

## 2. Dimensiones de fairness

1. **Descubrimiento**: qué filas se encuentran primero. Hoy por `id` asc; bajo IDs bajos por tenant, un tenant con IDs bajos progresa primero.
2. **Despacho**: qué se envía a procesar. `maxPerType` acota por ciclo pero no equilibra por tenant.
3. **Ejecución**: cuánto trabajo paralelo por tenant/línea. Campañas paralelizan hasta 5; bulk serializa globalmente.
4. **Cuota**: reparto de capacidad de línea entre tenants. Implementado via bucket `tenant_line` con tasa configurable, pero sin borrowing de capacidad ociosa.
5. **Entre líneas compartidas**: buckets por `phoneNumberId` compartido; fair-share por tenant dentro de la línea.
6. **Entre tenants**: sin round-robin durable ni cursores por tenant; orden por `id`.

## 3. Evidencia W3

- Backlog finito de 450 eventos (150 por tenant A/B/C): se vacía en 60 ciclos, 450 intentos/efectos, 0 pendientes.
- Sesgo observable: primer dispatch por tenant A 28 ms, B 82 ms, C 1122 ms (relativo al inicio).
- Sin garantía formal de progreso bajo llegada continua arbitraria.
- `maxPerType=250` acota progreso por ciclo pero no demuestra equidad estricta.

## 4. Escenarios reproducibles para W5.1

1. Backlog desbalanceado: tenant A con 1000 items, tenant B con 10 items; medir tiempo hasta primer progreso de B.
2. Llegada continua: insertar nuevos items mientras se procesa; verificar ausencia de starvation.
3. Noisy neighbor: un tenant con campaña masiva mientras otro envía transaccional; medir p95 de inbound/outbound.
4. Multi-línea: dos tenants compartiendo `phoneNumberId`; verificar fair-share.
5. Reinicio durante procesamiento: verificar recuperación sin duplicación.

## 5. Alternativas de fairness (sin persistencia nueva)

1. Selección equitativa por tenant dentro de cada ciclo (round-robin por `tenantId`).
2. Orden determinista por `(tenantId, id)` en lugar de solo `id`.
3. Límite por tenant por ciclo (maxPerTenant).
4. Rotación de selección con puntero en memoria (no durable).
5. Uso de cuotas existentes (`tenant_line` bucket) para throttling, no para orden.
6. Mecanismo durable (cursor persistido) solo si resulta indispensable (requiere autorización).

## 6. No implementado en W5.0

No se implementó round-robin, weighted fairness, cursores durables ni schedulers nuevos. La auditoría solo documenta el estado y prepara escenarios.
