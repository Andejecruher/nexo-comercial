# W5.1-A6 — Matriz de validación de seguridad (S01–S20)

**Estado:** W5.1-A (auditoría + documentación; sin cambios de código).
**Rama:** `develop` · **HEAD:** `4997a89`.

| ID | Escenario | Cobertura existente | Observado/Clasificación |
|---|---|---|---|
| S01 | Consulta raw tenant A sobre registro B | Parcial (tenant-isolation PG para Prisma) | Sin prueba dedicada de raw SQL; predicados presentes en código |
| S02 | Claim cross-tenant | Parcial (bulk PG) | Bulk claim por tenant; falta matriz completa |
| S03 | Escritura con ownership ajeno | Parcial (W3 fault injection) | Fencing verificado en outbox |
| S04 | Relación persistida inconsistente | Parcial (conversation-line-isolation) | Falta export/media/campaign |
| S05 | Tenant suspendido antes de enqueue | No | Decisión pendiente: estado no verificado |
| S06 | Suspensión antes del claim | No | Decisión pendiente |
| S07 | Suspensión con efecto en curso | No | Decisión pendiente |
| S08 | Permiso revocado antes de enqueue | Parcial (RBAC) | Bulk revalida; campañas/export no |
| S09 | Permiso revocado después de enqueue | No | Riesgo residual documentado |
| S10 | Membresía revocada | Parcial (resolver tests) | Falta flujos diferidos |
| S11 | Token anterior a la revocación | Parcial (auth tests) | Ventana de access token |
| S12 | Owner sin permisos operativos | Parcial (owner tests) | Por diseño |
| S13 | Exportación fuera del scope | No | Scope persistido; falta prueba negativa |
| S14 | Artefacto de otro tenant | No | Path verificado por diseño |
| S15 | Path de almacenamiento inconsistente | No | Pendiente |
| S16 | Reserva WhatsApp cross-tenant | Sí (whatsapp-quota PG) | PASS |
| S17 | Evento realtime cross-tenant | Parcial | Aislamiento por fila; falta prueba dedicada |
| S18 | Duplicado realtime post-reinicio | Parcial (W3) | Dedupe en memoria; tolerado por contrato |
| S19 | Reconciliación system legítima | Sí (W3) | PASS |
| S20 | Operación incierta durante suspensión | No | Decisión pendiente |

No se declaran garantías universales a partir de pruebas limitadas.

## W5.1-B1
- Políticas de suspensión y autorización diferida implementadas. Ver `W5_TENANT_SUSPENSION_POLICY.md` y `W5_DEFERRED_AUTHORIZATION_POLICY.md`.

## W5.1-B2-A
- Matriz S01–S20 ejecutada con PostgreSQL real. Ver `W5_SECURITY_ACCEPTANCE_RESULTS.md`.
- Suspensión y reactivación validadas. Autorización diferida verificada. Sin defectos críticos sin resolver.
