# W5.1-B1 — Política de autorización diferida

**Estado:** Implementada (código + documentación).
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Política

Operaciones comerciales diferidas verifican permisos vigentes del actor original antes de iniciar nuevos efectos.

Implementación:
- Bulk: ya revalidaba `BULK_PERMISSIONS` por item (conservado).
- Campañas: revalida `campanas_whatsapp.create` del `createdBy`.
- Exportaciones: revalida scope admin (`SUPER_ADMIN`/`CAPTURISTA`) del `requestedByUserId`.
- Outbox: no tiene actor persistido; se bloquea por suspensión de tenant.
- IA: herramientas de escritura bloqueadas si tenant suspendido.

## 2. Preservado

- Operaciones legítimas del sistema no pasan por gates humanos.
- No se crearon permisos nuevos.
- No se cambió duración de JWT.
- Efectos ya iniciados se persisten con mecanismos existentes.
