# Auditoría de seeders — Phase 7.2

La auditoría se hizo sobre `develop` con cambios locales de otras fases. El esquema efectivo
incluye 112 migraciones (`00000` a `00111`) y la reconciliación de capabilities de Phase 7.1.
Las rutas históricas se conservarán hasta validar sus reemplazos.

| Archivo anterior | Responsabilidad / clasificación | Decisión | Reemplazo | Evidencia |
| --- | --- | --- | --- | --- |
| `backend/prisma/seed/index.ts` | Orquestación `core`, `dev`, `all`; cualquier argumento desconocido ejecutaba `core` | Reemplazar en el mismo archivo | CLI cerrada con perfiles explícitos | `backend/package.json`, Compose local, Makefile y script local |
| `backend/prisma/seed/core/{roles,permissions,role-permissions}.seed.ts` | Catálogos indispensables de RBAC y matriz global legada | Conservar | `core`, sin grants masivos a tenants | Las pruebas de RBAC importan el catálogo; las migraciones también instalan permisos tenant |
| `backend/prisma/seed/core/neighborhoods.seed.ts` | Catálogo geográfico público, usado para resolver barrios legados | Conservar; no reescribir datos existentes | `core` | `NeighborhoodRepository`, `update-neighborhoods-geo.ts` |
| `backend/prisma/seed/core/departments.seed.ts` | Catálogo global de enrutamiento y horarios; excepciones demo opcionales | Conservar el catálogo base, omitir excepciones demo en `core` | `core`; departamentos privados en `demo` | Rutas legacy de departamentos y documentación de tickets |
| `backend/prisma/seed/dev/superadmin.seed.ts` | Bootstrap dev: correo por defecto y grant a cualquier cuenta con ese correo | **Eliminado**; no tenía consumidores en código ni pruebas | `accounts.seedAdmin`, con hash de la utilidad de autenticación y sin promocionar cuentas existentes | `prisma:seed:dev` retirado; el historial permanece en Git |
| `backend/prisma/seed/dev/ai-module.seed.ts` | Script histórico de smoke legado: agentes activos, credenciales de línea y herramientas | Desconectar del flujo SaaS; preservar como referencia mientras haya documentación del smoke legado | Las suites mantienen sus propios fixtures | `docs/ia-module-infrastructure.md`, `backend/src/ai/README.md`, inventario AI; no import directo desde pruebas |
| `backend/prisma/seed/dev/tenant-workspace.seed.ts` | Demo inicial Alfa/Beta; reescribía passwords y estados, activaba líneas y concedía ejecución de campañas | Sustituir sin modificar datos existentes | Perfiles `demo` y `scenarios` | Solo lo invocaba el orquestador; Beta vencida era un caso de smoke |
| `backend/prisma/seed/dev/billing.seed.ts` | Demo comercial; actualizaba versiones publicadas | Sustituir | Snapshots comerciales sintéticos y reconciliación efectiva de Phase 7.1 | Orquestador y evidencia histórica de Phase 4 |
| `backend/prisma/seed/dev/inventory.seed.ts` y `catalog.seed.ts` | Demo inicial; escribían overrides de capability y republicaban datos en replay | Sustituir | Servicios de inventario, almacenamiento local y contratos de publicación | Orquestador y evidencia histórica de Phases 5/6 |
| `backend/prisma/seed/shared/utils.ts` | Helper de hash/normalización | Consolidar con autenticación cuando corresponda | Utilidad de aplicación `src/utils/password.util.ts` | Los consumidores históricos pueden conservar el helper hasta su retiro |
| `backend/src/__tests__/fixtures/`, `backend/src/__tests__/postgres/fixtures/`, `backend/src/__tests__/setup/postgres-*` | Fixtures automatizados, probes, aislamiento y migraciones | Conservar | Suites existentes; no cargar `demo` globalmente | Configuraciones Jest y workflow `backend-ci.yml` |
| `backend/prisma/scripts/update-neighborhoods-geo.ts`, `backend/scripts/migrations/` y `backend/scripts/diagnostics/` | Correcciones, backfills y diagnóstico | Conservar fuera del seeding | Comandos especializados | Scripts en `backend/package.json`; mantenimiento explícito |
| `scripts/local/saas-local.sh`, `docker-compose.saas-local.yml`, `Makefile`, `backend/scripts/prod-migrate.sh` | Inicialización local o entradas de operación históricas | Actualizar las rutas vigentes; bloquear aliases cloud de demo | CLI central y PostgreSQL local dedicado | Búsqueda de `prisma:seed`, `prisma db seed` y `SEED_TENANT_WORKSPACE` |

CI invoca sus suites y migradores; no toma el dataset demo. Las menciones en reportes de aceptación
históricos documentan la ejecución de su momento y no son instrucciones vigentes.

## Inventario final

| Ubicación | Clase | Estado |
| --- | --- | --- |
| `backend/prisma/seed/index.ts`, `policy.ts`, `dataset.ts`, `accounts.ts`, `billing.ts`, `workspace.ts`, `inventory.ts`, `catalog.ts`, `verify.ts` | Entrypoint central y módulos de datos | Activos; perfiles `core`, `demo`, `scenarios`, `test`, `all`, `verify`, `status` |
| `backend/prisma/seed/core/*.ts` | Catálogos indispensables | Activos en `core`; `neighborhoods` y `departments` dejaron de sobrescribir filas existentes |
| `backend/prisma/seed/shared/utils.ts` | Helper heredado de hash/normalización | Conservado por consumidores históricos; el flujo nuevo usa `src/utils/password.util.ts` |
| `backend/prisma/seed/dev/ai-module.seed.ts` | Script histórico de smoke del módulo AI | Conservado, sin entrada desde el CLI SaaS |
| `backend/prisma/seed/dev/{tenant-workspace,billing,inventory,catalog}.seed.ts` | Implementación demo anterior, sin consumidores tras el cambio | Conservados como trabajo no rastreado de otras fases; no se invocan |
| `backend/prisma/seed/dev/superadmin.seed.ts` | Bootstrap duplicado | Eliminado tras comprobar que no tenía consumidores |
| `backend/src/__tests__/fixtures/`, `backend/src/__tests__/postgres/fixtures/`, `backend/src/__tests__/setup/postgres-*` | Fixtures y aislamiento de pruebas | Conservados; las suites siguen creando sus bases desechables |

No quedan rutas de ejecución antiguas expuestas: `prisma:seed:dev` y `prisma:seed:ai` se retiraron,
y los objetivos GCP de seed y reset-seed del `Makefile` ahora se niegan explícitamente en lugar de
desplegar jobs. Las únicas entradas contradictorias posibles son las menciones históricas de
documentación, que no ejecutan código.
