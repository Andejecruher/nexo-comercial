# W5.0-J/H — Propuesta de implementación W5.1 (sin código)

**Estado:** W5.0 (propuesta, sin implementación).
**Rama:** `develop` · **HEAD:** `4997a89`.

## 1. Prioridades W5.1

1. **Verificación cross-tenant de raw SQL** (inbox, outbox, realtime, media, campaigns, bulk, cuota).
2. **Suspensión de tenant**: verificar bloqueo de efectos en todos los flujos; añadir pruebas.
3. **Revocación de permisos**: definir si se requiere invalidación inmediata de access tokens o aceptar ventana de 15 min.
4. **Export scope**: verificar alcance persistido vs permisos vigentes.
5. **Storage paths**: verificar coherencia tenant/línea antes de upload/delete.
6. **Realtime dedupe durable**: evaluar dedupe por `eventId` persistido vs memoria.
7. **Fairness**: evaluar selección equitativa por tenant sin persistencia nueva (round-robin en memoria + orden por tenant).

## 2. Migraciones potenciales (solo si indispensables)

| Propuesta | Motivo | Autorización requerida |
| --- | --- | --- |
| Cursor durable de fairness por tenant+línea | Round-robin persistente | Sí (nueva tabla/índice) |
| Tabla de auditoría de `runAsSystem` | Auditoría durable de bypass | Sí |
| Columna `suspendedAt`/`suspensionReason` en Tenant | Trazabilidad de suspensión | Sí (aditiva) |
| Índices de raw SQL (inbox/outbox/realtime) | Performance bajo backlog | Sí (migración) |

No se crearon migraciones en W5.0.

## 3. Retención e idempotencia (propuesta W5.2)

| Registro | Puede purgarse | Condición |
| --- | --- | --- |
| `rate_limit_counters` | Sí (ventanas > 24 h) | No borrar ventanas activas |
| `whatsapp_rate_buckets` | No purgar estado (solo reset por política) | Mantener capacidad actual |
| `whatsapp_send_reservations` consumed/released_pre_effect | Sí (antiguos) | Preservar `uncertain` |
| `whatsapp_send_reservations` uncertain | No (auditoría) | Requiere revisión humana |
| Operation identities (outbox/campaign/bulk) | No (idempotencia) | Preservar para dedupe |
| Efectos inciertos | No | Política de retención aprobada |

## 4. Matriz de pruebas (cobertura existente vs pendiente)

| Escenario | Test existente | Cobertura |
| --- | --- | --- |
| Actor sin permiso | Parcial (RBAC tests) | Falta por flujo diferido |
| Actor con permiso revocado | No | Pendiente (bulk revalida; otros no) |
| Owner sin permisos operativos | Parcial (owner tests) | Falta matriz completa |
| Capability deshabilitada | N/A (no hay capabilities) | N/A |
| Tenant suspendido | No | Pendiente |
| Tenant incorrecto | Sí (tenant-isolation PG) | Cubierto (A/B) |
| Scope histórico indebido | No | N/A (no existe) |
| CommunicationLine de otro tenant | Parcial (conversation-line-isolation) | Cubierto parcial |
| Attachment de otro tenant | Parcial | Pendiente |
| Claim concurrente | Sí (bulk PG) | Cubierto (bulk) |
| Escritura tardía | Sí (W3 fault injection) | Cubierto (outbox) |
| Reserva WhatsApp cruzada | Sí (whatsapp-quota PG) | Cubierto (fairness) |
| Reutilización de identidad incierta | Sí (bulk PG uncertain) | Cubierto (bulk) |
| Trabajo durable pre-revocación | No | Pendiente |
| Descubrimiento system limitado | Parcial | Pendiente |
| Backlog desbalanceado | Sí (W3 benchmark) | Cubierto (medición) |
| Llegada continua | No | Pendiente |
| Ausencia de starvation | No | Pendiente |
| Recuperación post-reinicio | Sí (W3) | Cubierto |

## 5. Resultados de validación W5.0

- Prisma validate: OK.
- Prisma migrate status: 68/68 up to date (lab PG 16).
- Backend typecheck: OK.
- Backend typecheck:test: OK.
- Frontend typecheck: OK.
- Bulk postgres tests: 3/3 PASS.
- Tenant isolation postgres tests: PASS.
- Conversation-line isolation: PASS.
- WhatsApp quota postgres tests: 8/8 PASS.
- `git diff --check`: OK.
- No se modificó código funcional ni schema.

## 6. Defectos y riesgos residuales

1. Raw SQL sin cobertura de extensión Prisma (riesgo de filtro incorrecto).
2. Suspensión de tenant no verificada end-to-end.
3. Revocación de permisos no inmediata (ventana de access token).
4. Export scope vs permisos vigentes no verificado.
5. Storage paths: coherencia no verificada en todos los flujos.
6. Realtime dedupe en memoria (se pierde al reiniciar).
7. Fairness por `id` (sesgo documentado).
8. Owners sin permisos operativos (por diseño, pero no documentado como capability).

## 7. Autorización siguiente requerida

Se solicita autorización exclusiva para **W5.1** (implementación de verificaciones y, solo si es indispensable, migraciones aditivas). No iniciar W5.2–W5.4 ni W6.

## 8. W5.1-A

Validación documentada en `W5_RAW_SQL_ISOLATION_VALIDATION.md`, `W5_DEFERRED_AUTHORIZATION_VALIDATION.md`, `W5_STORAGE_AND_REALTIME_ISOLATION.md` y `W5_SECURITY_VALIDATION.md`. No se implementaron correcciones por falta de política inequívoca.

## 9. W5.1-B2

B2-A: validación de seguridad completada. Ver `W5_SECURITY_ACCEPTANCE_RESULTS.md`.
B2-B: fairness evaluada, comportamiento actual conservado. Ver `W5_FAIRNESS_DESIGN.md`, `W5_FAIRNESS_VALIDATION.md`, `W5_FAIRNESS_BENCHMARK.md`.

## 10. W5.2

Retención de rate_limit_counters implementada con cutoff 24 h. Reservas WhatsApp protegidas. Ver `W5_RETENTION_POLICY.md`, `W5_RATE_LIMIT_MAINTENANCE.md`, `W5_RESERVATION_RETENTION_ANALYSIS.md`, `W5_RETENTION_VALIDATION.md`.
