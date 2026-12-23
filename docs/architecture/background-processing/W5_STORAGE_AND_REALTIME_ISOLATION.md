# W5.1-A4/A5 — Storage paths y realtime

**Estado:** W5.1-A (auditoría + documentación; sin cambios de código).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Storage paths

- Export: `buildTenantObjectPath(tenantId, 'exports', module, filename)` y `assertTenantObjectPath` verifican prefijo al marcar ready.
- Media: path derivado por tenant/línea; proveedor simulado disponible.
- Campañas: adjuntos por tenant.
- No se ejecutaron eliminaciones destructivas.
- Coherencia de paths validada por diseño; pruebas negativas (path manipulado) quedan para W5.1-B.

## 2. Realtime y deduplicación

- Eventos durables: `RealtimeOutboxEvent` con `eventId`, `tenantId`, claim token.
- Publicación cross-tenant por fila, ejecución en `runWithTenant`.
- Dedupe en consumidor: memoria 60 s (se pierde al reiniciar).
- Contrato de entrega tolera duplicados; no se considera vulnerabilidad por sí sola.
- No se implementó dedupe durable (requiere autorización).
