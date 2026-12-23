# W5.2 — Política de retención

**Estado:** W5.2 ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Estructuras de persistencia

### rate_limit_counters
- **Finalidad:** contadores de ventana fija para rate limiting (auth, public IP, lockout, outbound phone, campaign-send).
- **Identificador lógico:** (scope, bucketKey, windowStart).
- **Tenant/scope:** global (sin tenantId). Scope por tipo de operación.
- **Timestamp relevante:** windowStart.
- **Estados:** activo (ventana en curso) o expirado (ventana pasada).
- **Consumidores:** PostgresRateLimiter.increment(), remainingSeconds().
- **Ventanas temporales:** máx. ~15 min (auth), típicamente 1-60 s.
- **Idempotencia:** upsert atómico por (scope, bucketKey, windowStart).
- **Riesgo de eliminación prematura:** bajo si cutoff >> ventana máxima.

### whatsapp_rate_buckets
- **Finalidad:** bucket durable de capacidad WhatsApp (GCRA/token bucket). Coordina procesos y sobrevive reinicios.
- **Identificador lógico:** (scope, bucketKey).
- **Tenant/scope:** global (sin tenantId). Scope por dimensión (line, tenant_line, recipient).
- **Timestamp relevante:** lastUpdated, nextEligibleAt.
- **Estados:** siempre activo (no terminal).
- **Riesgo de eliminación:** alto. No purgar.

### whatsapp_send_reservations
- **Finalidad:** reserva durable por operación/intento de envío WhatsApp. Protege contra dobles descuentos.
- **Identificador lógico:** id (UUID). UNIQUE (tenantId, operationType, operationId, attemptKey).
- **Estados:** reserved, consumed, released_pre_effect, uncertain.
- **Riesgo de eliminación:** alto para todos los estados. No purgar.

### IdentityLockout
- **Finalidad:** lockout progresivo por identidad.
- **Riesgo de eliminación:** alto. No purgar.

## 2. Política de retención

- **rate_limit_counters:** purga automática con cutoff de 24 h, en lotes acotados (1000), usando reloj de DB. Implementado en `PostgresRateLimiter.pruneAll()`.
- **whatsapp_rate_buckets:** sin purga automática. Estado siempre activo.
- **whatsapp_send_reservations:** sin purga automática. Todos los estados protegidos.
- **IdentityLockout:** sin purga automática.

## 3. Registros protegidos

Todos los registros de whatsapp_rate_buckets, whatsapp_send_reservations e IdentityLockout son protegidos. No se purgan.