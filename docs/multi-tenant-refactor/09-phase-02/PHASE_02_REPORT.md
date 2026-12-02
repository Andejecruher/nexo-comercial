# Informe de cierre · WhatsApp Foundation, Fase 02

**GO técnico para iniciar la Fase 03 sólo con autorización explícita.** La Fase 02 entrega administración empresarial multilínea y un resolver de webhooks no montado. No inicia la Fase 03, no autoriza despliegue y no activa mensajería SaaS.

## Qué se entregó

- **Propiedad y migración:** la jerarquía tenant → integración Meta → WABA → línea se materializa en cinco tablas SaaS. Sólo se registran activos preasignados. Los IDs externos son únicos incluso tras desactivar; FKs compuestas y RLS impiden cruzar empresas. Una WABA puede tener varias líneas y una app puede reunir varias WABA de la misma empresa.
- **Acceso y capacidad:** permisos separados de lectura, administración y rotación, exigidos en servidor y SQL. El plan limita líneas activas con protección concurrente. La predeterminada es única por empresa y canal; desactivar no libera el ID de Meta.
- **Credenciales y resolver:** sobres autenticados AES-256-GCM por campo, rotación de escritura sin exposición y auditoría sin secretos. El resolver valida HMAC sobre los bytes originales antes de interpretar cambios, resuelve WABA y línea bajo una sola autoridad y devuelve únicamente contexto no operativo. Los casos de Meta fueron fixtures, no una prueba real del proveedor.
- **Frontend:** panel dentro del espacio SaaS branded para configurar integraciones, registrar y gestionar líneas, consultar cuota y rotar secretos. El cambio de empresa descarta respuestas tardías. La interfaz distingue entre configuración, estado de línea y mensajería no disponible.

## Resultados

| Verificación | Resultado |
| --- | --- |
| Backend | 1.730 pruebas aprobadas y las 2 omisiones heredadas. Tipado, lint (14 advertencias preexistentes, sin errores) y build aprobados. |
| Frontend | 663 pruebas en 108 archivos, 4 controles estructurales, tipado, lint y build aprobados. Dos workers; no se aumentaron timeouts. |
| PostgreSQL 16 | 75 pruebas legacy con Pub/Sub emulado y 22 HTTP SaaS aprobadas. Núcleo, RLS runtime, pool, branding y CRM verificados. |
| Migraciones | Validación y generación de ambos clientes. 60 migraciones legacy y 6 SaaS desde cero, más el upgrade del checkpoint poblado. Cinco migraciones SaaS anteriores y 60 legacy intactas. |
| Seguridad | Revisión independiente sin HIGH ni CRITICAL dentro del alcance habilitado. H1 sigue contenido; las regresiones heredadas de H2–H4 pasaron. Daybreak no se reintentó y la revisión adicional por recibos no produjo recibo. |

El perfil legacy conserva sus componentes y contratos. En SaaS siguen bloqueados ingreso y envío operativos, conversaciones, batching, workers de mensajería, WebSocket de conversaciones, campañas y agentes IA sobre conversaciones. El alta pública insegura continúa deshabilitada. Antes de cualquier corte siguen pendientes la conciliación de IDs entre perfiles, un adaptador Meta de privilegios mínimos y el ciclo de vida de claves. Véanse [riesgos](REMAINING_RISKS.md).

## Estado de Git e inventario

Rama `feature/whatsapp-multi-tenant`, HEAD `2fc52dd3e364b2f7d26591bcb6423a6f7b9afaab`. La etiqueta `saas-phase-01-validated-v2` apunta a ese commit; los **59 archivos del checkpoint** son Fase 01. Los **10 cambios preexistentes** quedan separados de este inventario y con SHA-256 originales: `.atl/.skill-registry.cache.json`, `.atl/skill-registry.md`, `.env.example`, `backend/.env.example`, `backend/prisma/seed/dev/ai-module.seed.ts`, `docker-compose.prod.yml`, `docker-compose.qa.yml`, `docs/multi-tenant-refactor/07-implementation/PENDING_DECISIONS.md`, `docs/multi-tenant-refactor/07-implementation/ROADMAP.md` y `frontend/next-env.d.ts`. El índice permanece vacío. No hubo commits, push, cambios a main ni acceso a producción.

| Grupo | Archivos de Fase 02 |
| --- | --- |
| Datos SaaS | `backend/prisma/saas/schema.prisma`, `seed-catalog.sql` y `migrations/00000000000005_whatsapp_foundation/migration.sql` en el mismo directorio. |
| HTTP y servicios | `backend/src/saas/app.ts`, `server.ts`, `whatsapp-admin.ts`, `whatsapp-credentials.ts` y `whatsapp-webhook.ts` en el mismo directorio. |
| Pruebas backend | `backend/src/__tests__/saas/whatsapp-foundation.postgres.test.ts`, `backend/src/__tests__/unit/saas-whatsapp-credentials.test.ts` y `backend/src/__tests__/unit/saas-whatsapp-webhook.test.ts`. |
| Frontend | `frontend/app/saas/workbench.css`, `frontend/features/saas/workbench.tsx`, `frontend/features/saas/whatsapp-admin.tsx` y `frontend/tests/shared/saas/whatsapp-admin.test.tsx`. |
| Seguimiento | `odd/tasks/nexo-whatsapp-phase-02.md`. |

### Documentación de Fase 02

- [Registro](IMPLEMENTATION_LOG.md), [diseño](WHATSAPP_FOUNDATION_DESIGN.md), [base de datos](DATABASE_CHANGES.md) y [preasignación WABA](WABA_AND_INTEGRATIONS.md).
- [Aislamiento](COMMUNICATION_LINE_ISOLATION.md), [credenciales](CREDENTIALS_SECURITY.md), [autorización](LINE_AUTHORIZATION.md) y [resolver](WEBHOOK_CONTEXT_RESOLUTION.md).
- [Frontend](FRONTEND_IMPLEMENTATION.md), [API](API_CONTRACTS.md) y [compatibilidad legacy](LEGACY_COMPATIBILITY.md).
- [Migraciones](MIGRATION_VALIDATION.md), [pruebas](TEST_RESULTS.md), [seguridad](SECURITY_VALIDATION.md), [riesgos](REMAINING_RISKS.md) y [suplemento del roadmap](ROADMAP_PHASE_02.md). El roadmap general tenía cambios locales protegidos y no se modificó.
