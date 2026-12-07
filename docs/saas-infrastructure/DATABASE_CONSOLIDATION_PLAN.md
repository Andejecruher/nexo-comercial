# Plan de consolidación de base de datos: una sola base, schema `saas` autoritativo

> Plan histórico de consolidación. La cadena SaaS aditiva y el ensayo offline del candidato se registran en el runbook y en la evidencia. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: diseño/auditoría estática, sin ejecución.** **Veredicto: NO-GO para implementar o cortar ahora; GO condicional únicamente para ensayos sintéticos 0–1 autorizados** (no es aceptación de runtime). No se levantó Docker/PostgreSQL, no se ejecutaron migraciones/seeds, no se inspeccionaron credenciales ni `.env`, y no se contactó QA/prod. Toda decisión se respalda con evidencia estática del repositorio en `main@3eea6266d5aa22b8cfbfdd1e860e09e2967941a4`.

Lectura: [matriz de tablas](TABLE_CONSOLIDATION_MATRIX.md) → [dependencias legacy](LEGACY_DEPENDENCY_MATRIX.md) → [plan funcional por etapas](FUNCTIONAL_MIGRATION_PLAN.md). Complementa, no sustituye, a [arquitectura](TARGET_ARCHITECTURE.md), [etapas](IMPLEMENTATION_PLAN.md), [seeds](SEED_STRATEGY.md), [validación](VALIDATION_PLAN.md) y [reversión](ROLLBACK_PLAN.md).

## 1. Objetivo de la estrategia

Una única instancia PostgreSQL 16 y una única base de datos de aplicación para el SaaS. El schema `saas` es **autoritativo**: se conserva su historial de 21 migraciones como base inmutable y se evoluciona con una cola **aditiva** (22, 23, …). Las 60 migraciones legacy quedan como **fuente offline exclusivamente de lectura** (catálogo de objetos y datos históricos), nunca desplegadas tal cual junto a `saas`. Dos runtimes o dos bases solo son aceptables como mecanismo temporal de transición, no como arquitectura definitiva.

## 2. Inventario de historiales

| Historial | Archivos SQL | Esquema | Tablas (`CREATE TABLE`) | Objetos no-tabla medidos estáticamente |
|---|---|---|---|---|
| Legacy [`backend/prisma/migrations/`](../../backend/prisma/migrations/) | 60 (`000…000`–`000…059`) | `public` | **58** | 38 tipos `ENUM`; 196 índices; 1 función/trigger (`public.sync_conversation_line_scope`, [`…059_add_shared_constraints/migration.sql:11`](../../backend/prisma/migrations/00000000000059_add_shared_constraints/migration.sql#L11)); 3 extensiones (`pg_trgm`, `pgcrypto`, `unaccent`); **0 RLS/0 políticas**. |
| SaaS [`backend/prisma/saas/migrations/`](../../backend/prisma/saas/migrations/) | 21 (`000…000`–`000…020`) | `saas` | **52** | 130 declaraciones de función (incluye reemplazos); 28 declaraciones de trigger; 29 apariciones de `CREATE POLICY` (19 sentencias directas + 10 expresiones de SQL dinámico; no es el total efectivo de catálogo); 46 índices; 40 `GRANT`; `FORCE ROW LEVEL SECURITY` en tablas de tenant/WhatsApp; `CREATE EXTENSION pgcrypto WITH SCHEMA saas`. |

Catálogo completo tabla a tabla (migración, `@@map` de Prisma, ciclo de vida, consumidor real o “ninguno encontrado”) en [TABLE_CONSOLIDATION_MATRIX.md](TABLE_CONSOLIDATION_MATRIX.md). Los metadatos de migración (`public._prisma_migrations` y `saas._prisma_migrations`) se tratan aparte (sección 9).

## 3. Colisión crítica probada: `pgcrypto` (bloquea la coexistencia directa)

Los dos baselines crean la misma extensión con cláusulas incompatibles:

| Baseline | Sentencia exacta | Efecto |
|---|---|---|
| Legacy [`…000_init_shared_objects/migration.sql:6`](../../backend/prisma/migrations/00000000000000_init_shared_objects/migration.sql#L6) | `CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;` | Idempotente; no falla si ya existe, pero **no reubica** una extensión existente. |
| SaaS [`…000_saas_core/migration.sql:19`](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L19) | `CREATE EXTENSION pgcrypto WITH SCHEMA saas;` | Sin `IF NOT EXISTS`; falla si `pgcrypto` ya existe en cualquier schema. |

**Caso SaaS primero → legacy después:** `000` SaaS instala `pgcrypto` en `saas`. El `000` legacy, si pudiera ejecutarse con sus permisos y guardas, omite crear la extensión y **no la reubica a `public`**. Eso no demuestra fallo de `gen_random_uuid()` sin calificar: PG16 tiene `pg_catalog.gen_random_uuid()`. El orden inverso incumple la ubicación declarada por legacy y requiere revisar catálogo y consumidores; no es una ruta de consolidación aprobada.

**Caso legacy primero → SaaS después:** el `000` legacy crea `pgcrypto` en `public`. El `000` SaaS ejecuta `CREATE EXTENSION pgcrypto WITH SCHEMA saas` **sin guard** → la creación encuentra la extensión ya instalada y falla si llega a esa sentencia (los guards de [roles](../../backend/prisma/saas/roles.sql#L7) y del [baseline](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L3) son controles independientes; no se presume atomicidad global ni se ha ejecutado el caso).

**Consecuencia:** no se aplican ambas cadenas “tal cual” en la **misma base**. Una extensión se instala por base; compartir PGDATA con dos bases no causa por sí solo esa colisión, pero sí comparte roles/clúster, contradice el bootstrap actual como flujo canónico y no satisface el objetivo. Cualquier plan que pretenda convivir debe **analizar por separado**:
- referencias calificadas reales: [`saas.crypt` y `saas.gen_salt`](../../backend/prisma/saas/migrations/00000000000001_tenant_authorization/migration.sql#L274) y [`saas.digest`](../../backend/prisma/saas/migrations/00000000000007_whatsapp_simulated_inbox/migration.sql#L123); distinguirlas de `gen_random_uuid()` sin calificar;
- los **guards** de cada baseline (`IF NOT EXISTS` legacy vs preflight estricto SaaS) y el orden de aplicación;
- el **bootstrap** de roles/clúster, que hoy rechaza una base con objetos previos ([`roles.sql`](../../backend/prisma/saas/roles.sql#L10-L13) y [`…000_saas_core` preflight](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L3)).

Mientras ese análisis no esté demostrado en ensayo sintético, la única estrategia segura es **historiales aplicados por separado sobre destinos distintos** (ver sección 5). Las extensiones legacy adicionales `pg_trgm` y `unaccent` ([`…000:2`](../../backend/prisma/migrations/00000000000000_init_shared_objects/migration.sql#L2) y [`…000:10`](../../backend/prisma/migrations/00000000000000_init_shared_objects/migration.sql#L10)) también son objetos de schema que hay que re-homologar antes de compartir clúster.

## 4. Compatibilidad de historiales y colisiones de objetos

- **Tablas de historial separadas.** Ambos `migration_lock.toml` declaran `provider = "postgresql"`; cada cadena escribe su propia `_prisma_migrations` en su schema (`public`/`saas`). No hay un historial combinado ni fusión versionada: una “cola aditiva” solo puede continuar **uno** de los dos (se elige `saas`).
- **Duplicación de entidades por nombre.** `users`, `roles`, `permissions`, `role_permissions`, `citizens`, `tags`, `citizen_tags`, `conversations`, `messages`, `conversation_meta`, `conversation_reads`, `message_statuses`, `tickets`, `ticket_messages`, `assignments`, `attachments`, `refresh_sessions`, `password_resets`, `audit_logs`/`*_audit_events` existen en ambos esquemas con formas distintas. No colisionan mientras las referencias estén calificadas, pero **cualquier referencia no calificada con `search_path` mixto es una colisión latente**.
- **Tipos vs restricciones.** Legacy modela estado con **38 tipos ENUM** y `public.*`; SaaS modela el mismo dominio con `varchar` + `CHECK` (0 tipos ENUM). Esto impide reutilizar las columnas ENUM legacy en `saas` sin conversión y obliga a mapear cada dominio en la migración de datos.
- **RLS/seguridad.** Legacy no tiene RLS ni políticas (aislamiento solo a nivel de aplicación). SaaS usa `FORCE ROW LEVEL SECURITY` en las tablas de tenant y de WhatsApp con políticas por rol (`nexo_runtime`, `nexo_worker`, `nexo_platform`, `nexo_receive`, `nexo_migrator`). Consolidar en `saas` **hereda** ese modelo fail-closed; copiar tablas legacy a `saas` sin diseñar `tenant_id`, políticas y grants rompería el aislamiento.
- **Funciones y triggers privilegiados.** SaaS expone ~130 funciones, varias `SECURITY DEFINER` con `search_path` fijado (`saas.assert_active_owner`, `saas.provision_tenant`, `saas.guard_owner_change`, …). Legacy solo aporta `public.sync_conversation_line_scope()`. Cualquier port debe re-auditar `search_path`, `SECURITY DEFINER`, `BYPASSRLS` y `GRANT` antes de desplegar.

## 5. Decisión de estrategia (conservadora)

| Opción | Veredicto | Justificación |
|---|---|---|
| Conservar **un historial base** y aplicar migraciones aditivas | **Sí: historial `saas` como base** | Ya es autoritativo, fail-closed y versionado. La cola aditiva 22… porta los ports funcionales sin tocar las 21 inmutables. |
| Construir una **línea base nueva** (squash/rebaseline) para instalaciones limpias | No en esta etapa | Reescribir/rebaselinar historial contradice “no reescribir historiales aplicados” y la regla de no tocar los 81 SQL; requiere decisión y batería aparte. |
| Desplegar **ambos historiales as-is** en la misma base/clúster | **No en una misma base** | Incompatibilidad `pgcrypto` por orden y ubicación (sección 3), duplicación de entidades, guardas y riesgo de `search_path`. Dos bases tampoco cumplen el destino final. |
| **Una base con `public` y `saas`** como destino definitivo | No para esquemas operativos duplicados | La base puede contener esquemas de sistema y `public` por defecto, pero el único esquema de producto es `saas`; no se llevan tablas operativas legacy ni se crea dependencia cruzada. |

**Regla de frontera:** las 60 migraciones legacy permanecen **inmutables y solo como fuente offline** (catálogo, contratos y datos). No se eliminan tablas ni migraciones. Los trabajos de migración de datos legacy→`saas` son **jobs separados, offline y de ensayo/rehearsal**, nunca parte del arranque ni del runtime (sección 8).

## 6. Separación de roles: migración vs runtime

El bootstrap [`roles.sql`](../../backend/prisma/saas/roles.sql) fija la separación y se mantiene:

| Rol | Función | Restricciones impuestas |
|---|---|---|
| `nexo_migrator` | Aplica migraciones y fixtures; dueño de `saas`. | `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`; único con `CONNECT, CREATE` sobre la base ([`roles.sql:49`](../../backend/prisma/saas/roles.sql#L49)). |
| `nexo_runtime` | API de tenant; RLS con contexto de transacción. | Solo `CONNECT`; sin privilegios elevados. |
| `nexo_worker` | Procesamiento asíncrono/dispatch. | Solo `CONNECT`; sin `BYPASSRLS`. |
| `nexo_platform` | Provisionar tenants/planes. | Solo `CONNECT`; `GRANT EXECUTE` puntual de `provision_tenant` ([`…000_saas_core/migration.sql:342`](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L342)). |
| `nexo_receive` | Recepción entrante (migración 020). | `NOINHERIT`, sin autoridad de dispatch/media/simulación/lectura de tablas; se crea idempotentemente en [`prepare-receive-role.sql`](../../backend/prisma/saas/prepare-receive-role.sql#L10-L11). |
| `nexo_local_admin` (fixture) | Siembra identidades dev sintéticas. | Solo en el destino dev aislado; no es rol de runtime. |

Los datos legacy, si se migran, deben entrar por un **job de migración con credencial propia y offline**, no por `nexo_runtime` ni con privilegios elevados que oculten problemas de autorización. `PUBLIC` queda sin `CONNECT/CREATE/TEMP` y sin privilegios sobre `public`/`saas` ([`roles.sql:48`](../../backend/prisma/saas/roles.sql#L48), [`roles.sql:54`](../../backend/prisma/saas/roles.sql#L54)).

## 7. Integridad referencial y dependencias circulares

- SaaS usa FKs compuestas `(tenant_id, id)` para que cada relación quede anclada al tenant (p. ej. [`…000_saas_core` `role_permissions`, `tenant_member_roles`, `tenant_invitations`](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L124-L165)). Un port legacy debe introducir `tenant_id` en la PK/FK o quedar fuera del modelo aislado.
- **Dependencia circular intencional:** los triggers `protect_*` de [`…000_saas_core/migration.sql:283-293`](../../backend/prisma/saas/migrations/00000000000000_saas_core/migration.sql#L283) protegen que un tenant conserve un `owner` activo (vía `assert_active_owner`). La migración de datos debe respetar ese invariante (no se puede insertar `tenants`/`memberships`/`roles` en orden arbitrario; se requiere el mismo orden que `provision_tenant`).
- No existen FKs entre esquemas (`public`↔`saas`). La consolidación no crea dependencias cruzadas: los datos se transforman y se insertan dentro de `saas`; no se enlazan filas legacy vivas.

## 8. Migración de datos: offline/rehearsal, separada del runtime

- Jobs **offline** (scripts estáticos ejecutables fuera del grafo de arranque; se permite scratch en `/tmp`), con credencial de migración dedicada, sobre destino sintético de ensayo. Nunca contra QA persistente ni producción.
- Orden por invariante: (1) catálogo (`modules`/`permissions`/`plans`/`plan_modules`/`plan_limits`) → (2) `users` → (3) `tenants` + `tenant_settings` + `tenant_branding` → (4) `tenant_memberships` + `roles` + `role_permissions` + `tenant_member_roles` → (5) `citizens`/`tags`/`citizen_tags` → (6) claims/integraciones/WABA/líneas + membresías de línea → (7) conversaciones, mensajes/adjuntos/estados, tickets y sus enlaces, asignaciones/lecturas según FKs. Este orden respeta la [FK compuesta línea–conversación](../../backend/prisma/saas/migrations/00000000000006_conversation_isolation/migration.sql#L34-L57). El estado operativo de colas, leases, media grants y webhooks no se activa ni se importa como trabajo pendiente. Las campañas WhatsApp se migran **después** de disponer de cobertura de compatibilidad, nunca antes, y sin reintroducir campaña electoral.
- **Ensayo/rehearsal:** cada job se ejecuta primero en un clon desechable, se compara conteo/IDs/invariantes por tenant y se registra la deriva antes de repetir sobre otro destino. No se reescriben historiales aplicados ni se modifican bases existentes.
- Generar un manifiesto idempotente por fuente y tenant (clave de origen → ID destino), sin inferir tenant por nombre, teléfono o email. Resolver previamente propiedad con evidencia; conflictos, huérfanos, estados desconocidos y cuentas duplicadas a cuarentena, sin redirigir hilos ni reutilizar sesiones/tokens/credenciales de proveedor. Separar lectura de fuente, validación y escritura controlada; comparar conteos por entidad/tenant/estado, claves, referencias y totales aceptados + cuarentena = origen. Repetir y comparar sin duplicados.
- Mapeo de dominios ENUM legacy → `varchar`+`CHECK` SaaS y normalización de `tenant_id` quedan como pasos explícitos del job, no como SQL de migración de historial.

## 9. Modos de instalación (distinción obligatoria)

| Modo | Estrategia |
|---|---|
| **Desarrollo desde cero** | Bootstrap nuevo → `roles.sql` → 21 migraciones `saas` (inmutables) → cola aditiva → seeds idempotentes. Legacy **no se despliega** como historial: se consulta offline y, si un módulo lo requiere, se porta por la cola aditiva. |
| **Migración de bases existentes** | No se aplica el historial legacy sobre la base SaaS. Se lee la fuente legacy (dump/read-only) y se transforma por los jobs de la sección 8 sobre un destino nuevo de ensayo. Nunca se modifica la base origen. |
| **QA y producción futuros** | Fuera de alcance de ejecución. Tras paridad y autorización separada: instalación nueva con mismo historial y migrador temporal, sin fixtures dev; upgrade solo por adiciones probadas sobre una copia autorizada y saneada, con backup/restore ensayado, ventana de escritura, reconciliación y rollback/roll-forward por versión. Roles/secretos/red segregados por ambiente; no adoptar ni tocar QA persistente o producción en este trabajo. |

## 10. Prohibiciones

- No eliminar tablas ni migraciones; no reescribir/rebaselinar los 81 SQL.
- No debilitar RLS, no usar roles elevados (`SUPERUSER`/`BYPASSRLS`) para ocultar problemas de autorización, no compartir pool/propietario/DSN/sesión entre tenant y plataforma.
- No modificar QA persistente, producción ni volúmenes existentes; no activar integraciones reales de WhatsApp.
- No inspeccionar credenciales/`.env`; no commits/merges/pushes; no sobrescribir cambios locales preexistentes.

## 11. Veredicto

**NO-GO para implementar o cortar ahora.** La colisión `pgcrypto` y la duplicación de entidades demuestran que “una sola base” no se obtiene ejecutando los dos historiales juntos. **GO condicional** únicamente para los ensayos sintéticos 0–1 autorizados por separado (ver [FUNCTIONAL_MIGRATION_PLAN.md](FUNCTIONAL_MIGRATION_PLAN.md)): aplicar 21 y 60 por separado en destinos descartables, medir catálogo/grants/RLS/drift y demostrar el port de datos offline. Eso no autoriza el corte, tocar QA, ni declarar aceptación de runtime.
