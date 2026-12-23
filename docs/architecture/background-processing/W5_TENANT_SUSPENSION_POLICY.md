# W5.1-B1 — Política de suspensión de tenant

**Estado:** Implementada (código + documentación).
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Política

Un tenant `suspended` no inicia nuevas operaciones comerciales ordinarias.

Implementación:
- Resolución de tenant para operaciones comerciales rechaza `suspended` (`TENANT_ACCESS_DENIED`).
- Outbox no envía mensajes nuevos (retorna `noop`, deja fila durable).
- Campañas no envían nuevos destinatarios (retorna `noop`).
- Bulk libera claim y deja items pendientes.
- Exportaciones no procesan (retorna `noop`).
- IA no ejecuta herramientas de escritura (lanza `TENANT_ACCESS_DENIED`).
- Inbound y mantenimiento legítimos se preservan (no bloqueados globalmente).

## 2. Preservado

- Auditoría, reconciliación, fencing, incertidumbre, recuperación, inbound.
- No se eliminó trabajo pendiente ni se inventaron estados.
- Reactivación no reactiva automáticamente operaciones inciertas.
