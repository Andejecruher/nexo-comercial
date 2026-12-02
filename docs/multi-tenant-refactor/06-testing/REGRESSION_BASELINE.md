# Línea base de regresión

Evidencia del commit `147edece2dcd7f7b22e9b62979e4434436ef9d9e`. Las validaciones siguientes se ejecutaron sobre el checkout, con entorno heredado depurado mediante `env -i`, Node 24.22.3 y dependencias instaladas. Las suites backend seleccionadas usan el mock de Prisma configurado por Jest y dobles de las integraciones que ejercitan. El frontend corre en jsdom. Las pruebas no requieren conexiones reales a Meta, GCS, Drive, proveedores de IA, Cloud Tasks o Pub/Sub. [Jest](../../../backend/jest.config.js) · [Vitest](../../../frontend/vitest.config.ts)

| Validación ejecutada | Resultado |
|---|---|
| `prisma validate --schema prisma/schema.prisma`, con una URL sintética de loopback inaccesible | Salida 0, esquema válido. Valida el datamodel, sin crear ni consultar una base de aplicación. |
| Jest `--runInBand --runTestsByPath` | Salida 0, 18 suites y 207 pruebas pasaron. |
| Vitest `run` sobre seis archivos seleccionados | Salida 0, 6 suites y 73 pruebas pasaron. Vite avisó que su API CJS está deprecada. |
| Inventario estático del schema y 60 SQL activos, y recuento histórico con Git | 58 modelos/58 tablas, 196 índices explícitos, 58 PK, 68 FK, 49 índices únicos explícitos y 1 restricción UNIQUE adicional. 78 archivos SQL en el commit anterior de referencia. [Inventario](../01-database/TABLE_CLASSIFICATION.md) |
| Entregables | 32 Markdown verificados contra la lista solicitada, referencias relativas y anclas comprobadas, 58 filas de matriz cotejadas por modelo y migración. Git registró cambios solo en `docs/multi-tenant-refactor/`. [Índice](../README.md) |

### Archivos ejecutados

- Backend, bajo `backend/src/__tests__/unit`: `webhook-parser`, `webhook-controller`, `template-webhook`, `hmac-validator`, `message-batching.service`, `outbox-processor.service`, `campaigns`, `campaign-media`, `conversation-repository`, `delivery-status-recovery`, `postgres-advisory-lock`, `bulk-actions`, `private-media.store`, `fsm/fsm-transitions`, `fsm/fsm-router-v2`, `fsm/fsm-guards-attendance`, `realtime/socket-subscribe-auth`, `realtime/realtime-outbox-relay.service`. Todos con extensión `.test.ts`. [Pruebas unitarias](../../../backend/src/__tests__/unit)
- Frontend, bajo `frontend/tests/shared`: `lib/campaign-csv.test.ts`, `lib/auth-guards-scope.test.ts`, `components/brand-logo.test.tsx`, `components/realtime-provider.test.tsx`, `lib/realtime/realtime-manager.test.ts`, `lib/realtime/event-router.test.ts`. [Pruebas frontend](../../../frontend/tests/shared)

### Cobertura existente pendiente de ejecución durante la implementación

Las suites PostgreSQL de línea, conversación/ciclo, batching, locks, campañas, historial, media, bulk y realtime están identificadas. Algunas aprovisionan y eliminan una base temporal y aplican `migrate deploy` mediante `baseline-schema.ts`. No se lanzaron suites PostgreSQL en Fase 00 por la restricción sobre ejecución de migraciones. Los resultados de catálogo y de tests de la consolidación anterior se conservan como evidencia histórica. Tampoco se ejecutaron workflows completos, despliegues, campañas reales ni E2E con proveedores. [Pruebas PostgreSQL](../../../backend/src/__tests__/postgres) · [Helper](../../../backend/src/__tests__/postgres/baseline-schema.ts) · [Validación anterior](../../database-refactor/DATABASE_VALIDATION.md)

Faltan las pruebas de comportamiento multi-tenant y pruebas de acceso fuera de DB del diseño objetivo. El resultado de una prueba con mocks no acredita comportamiento concurrente de PostgreSQL, entrega remota ni RLS. [Regresión WhatsApp propuesta](WHATSAPP_REGRESSION_TESTS.md) · [Aislamiento propuesto](TENANT_ISOLATION_TESTS.md)
