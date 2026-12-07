# Plan funcional por etapas: SaaS como entorno oficial de desarrollo

> Plan histórico de paridad. La rama candidata implementa campañas simuladas y conserva las brechas funcionales del inventario para seguimiento. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: diseño/planificación, sin autorización de implementación.** **Veredicto: NO-GO para implementar o cortar ahora; GO condicional únicamente para ensayos sintéticos 0–1 autorizados** (evidencia aislada y de diseño, no aceptación de runtime). El corte, tocar QA/prod, activar WhatsApp real o declarar aceptación manual requieren autorización explícita posterior. Evidencia estática en `main@3eea6266d5aa22b8cfbfdd1e860e09e2967941a4`.

Lectura: [estrategia de BD](DATABASE_CONSOLIDATION_PLAN.md) · [matriz de tablas](TABLE_CONSOLIDATION_MATRIX.md) · [dependencias legacy](LEGACY_DEPENDENCY_MATRIX.md). Complementa [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), [TARGET_ARCHITECTURE.md](TARGET_ARCHITECTURE.md), [SEED_STRATEGY.md](SEED_STRATEGY.md), [VALIDATION_PLAN.md](VALIDATION_PLAN.md) y [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md).

## 1. Objetivo definitivo (corregido)

El SaaS es el producto principal y se convierte en el entorno oficial de desarrollo de Nexo Comercial. No se busca “convivir dos apps y dos bases en un mismo Docker”: se busca **una única instancia PostgreSQL 16, una única base de aplicación, un único backend consolidado y el frontend SaaS como entrada predeterminada**. Dos runtimes o dos bases solo son aceptables como transición temporal, nunca como arquitectura definitiva.

| Meta | Estado actual (estático) |
|---|---|
| Levantar SaaS con `docker-compose.dev.yml` | Hoy es el Compose dev **legacy** (`postgres`, `migrator` legacy, `api`, `worker`, `frontend`, `pubsub-*`); ver [`docker-compose.dev.yml`](../../docker-compose.dev.yml). |
| Conservar puerto de desarrollo | Frontend `3000`, API `8000`, PG `5432`, Pub/Sub `8680` (defaults en [`docker-compose.dev.yml`](../../docker-compose.dev.yml#L29), L96, L192, L231). |
| `make dev-*` sobre SaaS | Hoy `dev-up`/`dev-up-first`/`dev-down`/`dev-db-seed`/`dev-logs`/`dev-migrate` apuntan al stack legacy ([`Makefile`](../../Makefile#L98-L167)); `dev-db-migrate` y `dev-status` **no existen aún**. |
| Única PG + única base | No demostrado: colisión `pgcrypto` probada (ver [BD](DATABASE_CONSOLIDATION_PLAN.md#3-colisión-crítica-probada-pgcrypto-bloquea-la-coexistencia-directa)); hoy hay dos historiales (`public` 60, `saas` 21). |
| Backend consolidado | Hoy conviven `backend/src/**` legacy y `backend/src/saas/**` con `legacy-only.ts` ([`backend/src/saas/legacy-only.ts`](../../backend/src/saas/legacy-only.ts)). |
| Frontend SaaS por defecto | Hoy `/` redirige a `/admin`; la UI SaaS vive en [`frontend/app/saas/`](../../frontend/app/saas/). |
| Sin entorno legacy independiente | Pendiente; se conserva un camino de compatibilidad temporal explícito. |
| Campañas WhatsApp multi-tenant | Legacy global sin `tenant_id`/RLS; SaaS sin tabla de campañas aún (catálogo `whatsapp.campaigns` `technically_available=false`). |
| Eliminación progresiva de dependencias legacy | Solo tras reemplazos funcionales validados. |

## 2. Coordinación por etapas

| Etapa | Alcance (solo tras autorizar) | Evidencia para avanzar |
|---|---|---|
| **0. Evidencia aislada** | Registro de baseline Git/recursos protegidos, preflight que rechaza selectores peligrosos, inventario sin secretos, aprobación de la matriz de compatibilidad inicial (este documento + [TABLAS](TABLE_CONSOLIDATION_MATRIX.md)). Sin Docker/DB/red/credenciales/`.env`. | Preflight rechaza sin tocar DB/daemon; inventario verificable. |
| **1. DB, roles y ensayo** | Aplicar 21 SaaS y 60 legacy **por separado** en destinos descartables; medir `migrate status`, checksums, catálogo, grants, RLS, drift; validar roles `nexo_*` y un job de datos offline/rehearsal sintético. | V02, V07–V08 ([VALIDATION_PLAN.md](VALIDATION_PLAN.md)); migraciones intactas; colisión `pgcrypto` caracterizada en runtime sintético. |
| **2. Compose canónico + seeds candidato** | Un solo `docker-compose.dev.yml` con entrada SaaS, puertos conservados, jobs encapsulados, seeds deterministas, health y simulador; prueba de comandos sin reorientar aún el Makefile tradicional. | V01, V03–V05, V10–V11; doble corrida sin egress. |
| **3. Ports funcionales y paridad** | Portar a `saas` (cola aditiva) los módulos confirmados por producto: campañas WhatsApp multi-tenant, y los que producto confirme vigentes. Un baseline legacy separado es opcional para comparar resultados; no atiende peticiones SaaS ni satisface paridad. | V06–V10; campañas conservadas sin tráfico real; ningún módulo eliminado; sin funcionalidad electoral. |
| **4. Ensayo de corte + manual + rollback** | Contrato de los 7 targets `make dev-*`, aliases, hot reload, suites, build, lint, reversión; comparar callers no modificados. | V12–V14 y [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md) ensayado; aprobación explícita del corte. |
| **5. Corte autorizado y compuertas de retiro** | Hacer SaaS predeterminado de los 7 targets, actualizar ayuda/docs, mantener camino legacy explícito; retirar dependencias legacy solo con reemplazo validado. | Repetir criterios sobre el commit/diff exacto del corte, con manual firmado; revertir si se rompe un contrato o frontera. |

Las etapas 0–1 son las únicas candidatas a autorización inmediata y **no** habilitan cambiar el default ni ejecutar sobre datos persistentes.

## 3. Infraestructura de desarrollo definitiva

- **Punto de entrada:** `docker-compose.dev.yml` como Compose oficial de desarrollo; `make` renderiza archivo, `-p` y env de desarrollo explícitos sin fallback a QA/prod y sin dejar que `COMPOSE_FILE`/`COMPOSE_PROJECT_NAME`/`.env` heredado elijan destino.
- **Puerto conservado de entrada:** `FRONTEND_PUBLIC_PORT:-3000`. API `8000` se conserva para callers que la necesiten; PG `5432` y Pub/Sub `8680` quedan internos por defecto. Exposición opcional a localhost solo con evidencia de dependencia y sin cruzar los destinos protegidos. Ver [arquitectura](TARGET_ARCHITECTURE.md).
- **Hot reload y auxiliares:** bind mounts de código y `develop.watch` existentes ([`docker-compose.dev.yml`](../../docker-compose.dev.yml#L120-L121)), emulador Pub/Sub, simulador WhatsApp y dobles locales para transporte/tareas/medios (sin Cloud Tasks/GCS reales, sin ADC del host).
- **Persistencia:** volumen nuevo del candidato, sin adoptar volúmenes históricos; `make dev-down` sin `-v`.
- **Controles de seguridad:** `nexo_migrator`/`nexo_runtime`/`nexo_worker`/`nexo_platform`/`nexo_receive` separados, `FORCE RLS`, sin `BYPASSRLS`, contexto de tenant por transacción ([`context.ts`](../../backend/src/saas/context.ts)), verificación de privilegios en [`server.ts`](../../backend/src/saas/server.ts#L44).
- **Simuladores externos:** solo simulación local de WhatsApp/Pub/Sub; sin integraciones reales.

### Contrato `make dev-*`

| Target | Comportamiento objetivo (igual al contrato de [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)) |
|---|---|
| `make dev-up-first` | Preflight → provisión nueva → build → PG/broker sanos → 21 migraciones SaaS intactas + cola aditiva sobre una sola DB → seeds → runtimes/edge sanos. Reinvocación segura. |
| `make dev-up` | Arranca instalación existente sin migrar/seed ni crear volumen; aborta si falta instalación o hay pendientes. |
| `make dev-down` | `down` sin `-v`, acotado al proyecto resuelto. |
| `make dev-db-seed` | Fixtures sobre la base SaaS al día; no migra ni resetea. |
| `make dev-db-migrate` | Aplica solo pendientes (`migrate deploy`) del único historial activo SaaS; `migrate status` al final; sin `db push`/`reset`/`resolve`. **Target nuevo a crear.** |
| `make dev-logs` | Seguimiento `--tail=200`; `SERVICE` opcional; no arranca. |
| `make dev-status` | Consulta estado/salud/jobs sin iniciar/migrar/imprimir secretos. **Target nuevo a crear.** |

No mapear los targets destructivos `docker-reset-dev-volumes`/`dev-db-reset-seed` al candidato. Si se necesita un baseline ejecutable legacy, se ensaya por separado, nunca como dependencia de los siete targets.

## 4. Seeders consolidados (cadena lógica única, idempotente)

Una sola cadena lógica (internamente varios seeders especializados), reproducible e idempotente, en orden:

1. **Catálogo global** (`modules`, `permissions`, `plans`, `plan_modules`, `plan_limits`) — [`seed-catalog.sql`](../../backend/prisma/saas/seed-catalog.sql) como `nexo_migrator`.
2. **Usuarios e identidades** — [`deploy/saas-local/seed-dev.sql`](../../deploy/saas-local/seed-dev.sql) con contraseñas por env (no el fixture histórico de contraseña compartida).
3. **Empresas** (`tenants`) y **branding** (`tenant_branding`/`tenant_branding_assets`).
4. **Membresías, roles y permisos** (`tenant_memberships`, `roles`, `role_permissions`, `tenant_member_roles`) respetando el invariante de `owner` activo.
5. **Planes y módulos** ya activos por catálogo (paso 1).
6. **Contactos y etiquetas** — [`deploy/saas-local/seed-contacts.sql`](../../deploy/saas-local/seed-contacts.sql).
7. **Integraciones y líneas WhatsApp simuladas** — [`deploy/saas-local/seed-simulation.sql`](../../deploy/saas-local/seed-simulation.sql) (claims de assets, WABA, líneas, membresías, gates).
8. **Conversaciones y mensajes** sintéticos por el simulador, con ID de evento estable y sin duplicación (no bypass SQL de auth/RLS).
9. **Tickets** sintéticos a través de un flujo SaaS autorizado; no asumir que el simulador actual los genera.
10. **Campañas WhatsApp** solo cuando la implementación SaaS esté disponible y con cobertura de compatibilidad (nunca antes; sin campaña electoral).

Cada job usa su credencial limitada, `ON CONFLICT`/`NOT EXISTS`/guards, y una doble corrida debe producir **cero cambios netos** y no revertir ediciones de operador (compuerta V03). Detalle y prohibiciones en [SEED_STRATEGY.md](SEED_STRATEGY.md).

## 5. Criterios de aceptación definitivos → evidencia

| # | Criterio | Compuerta/evidencia |
|---|---|---|
| 1 | `make dev-up-first` levanta SaaS desde cero | V01, etapa 2 |
| 2 | Usa `docker-compose.dev.yml` | V13 (contratos Make/Compose) |
| 3 | Puerto de desarrollo existente conservado | V05/V13 (`FRONTEND_PUBLIC_PORT`, default 3000) |
| 4 | Única base de aplicación | [BD](DATABASE_CONSOLIDATION_PLAN.md) + V02 (una base `saas`, legacy offline) |
| 5 | Migraciones reproducibles | V02 (checksums/status/drift) y V15 para datos existentes |
| 6 | Seeders idempotentes | V03 |
| 7 | Funcionalidades vigentes disponibles | V06 + confirmación de producto ([LEGACY_DEPENDENCY_MATRIX.md](LEGACY_DEPENDENCY_MATRIX.md)) |
| 8 | Campañas WhatsApp conservadas | V06 |
| 9 | Sin dependencia obligatoria de legacy independiente | V16 (todos los flujos confirmados disponibles sin legacy) |
| 10 | Aislamiento entre empresas | V07/V08 |
| 11 | Pruebas técnicas y funcionales satisfactorias | V12 |
| 12 | Aceptación manual | V14 |

## 6. Restricciones inamovibles

No modificar QA persistente ni producción; no eliminar volúmenes existentes; no activar WhatsApp real; no debilitar RLS; no usar privilegios elevados para ocultar problemas de autorización; no sobrescribir cambios locales preexistentes; no commits/merges/pushes; no declarar aprobada la aceptación manual pendiente. Toda ejecución de DB/Compose en destino descartable sintético; scripts estáticos de scratch solo en `/tmp`.

## 7. Veredicto

**NO-GO para iniciar implementación o corte.** Falta demostrar la base única (colisión `pgcrypto`, catálogo/drift reales), la confirmación de producto de los módulos vigentes y la cadena de seeds/Compose en runtime. **GO condicional** exclusivamente para los ensayos sintéticos aislados de las etapas 0–1: aplicar los dos historiales por separado, medir objetos/roles/RLS y validar un job de datos offline. No es aceptación de runtime, no toca QA/prod, no cambia el default y no habilita Meta.
