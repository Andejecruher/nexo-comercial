# Una cadena lógica de seeders SaaS, sin efectos reales

> Estrategia histórica. El runbook del candidato describe la cadena concreta de catálogos, identidades, CRM, integración, campañas e ingreso simulado. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: diseño, sin ejecución.** `make dev-db-seed` coordina una sola cadena lógica sobre la única base SaaS, aunque internamente use varios jobs especializados y credenciales separadas. Legacy no integra el camino oficial; es referencia para portar catálogos o fixtures necesarios. Cada job apunta al esquema `saas` con una credencial limitada a su trabajo; un rerun no restaura ni destruye filas editadas por un operador. No se habilitan envíos, webhooks, credenciales o egress reales.

Lectura previa: [auditoría](AUDIT_REPORT.md) · [arquitectura](TARGET_ARCHITECTURE.md) · [etapas](IMPLEMENTATION_PLAN.md). Verificación de esta estrategia en [validación](VALIDATION_PLAN.md) (V03, V05, V10) y su reversión en [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md).

## Quick path (orden de operación consolidado)

1. **Precondición, no parte del seed:** bootstrap identitario y 21 migraciones SaaS intactas más cola aditiva al día. El seed rechaza destinos no dev, incompletos o atrasados.
2. Catálogo SaaS: [`seed-catalog.sql`](../../backend/prisma/saas/seed-catalog.sql) como `nexo_migrator`.
3. Usuarios/identidades → empresas y suscripción a plan → membresías, roles/permisos y branding. Reusar el contrato verificado de [`seed-dev.sql`](../../deploy/saas-local/seed-dev.sql), no ejecutarlo tal cual en una topología nueva ni volver el admin de bootstrap un rol de runtime. Cinco contraseñas generadas y distintas.
4. Contactos y etiquetas: [`seed-contacts.sql`](../../deploy/saas-local/seed-contacts.sql) como `nexo_migrator`.
5. Simulación WhatsApp: [`seed-simulation.sql`](../../deploy/saas-local/seed-simulation.sql) como `nexo_migrator`; en el candidato, el entorno predeterminado usa exclusivamente este modo local.
6. Materializar conversaciones y mensajes con eventos sintéticos estables por tenant/línea. Crear tickets mediante el flujo SaaS autorizado cuando esté disponible; que existan tablas no prueba ese flujo.
7. Sembrar campañas WhatsApp únicamente cuando exista el port SaaS validado, con audiencia, adjuntos y estados simulados, sin encolar envíos reales.
8. Verificar doble corrida, edición/revocación preservada, reinicio tras fallo parcial y ausencia de efectos externos.

## Inventario de seeders y qué hace cada uno

| Seed | Rol que exige | Alcance | Operación idempotente | No hace |
|---|---|---|---|---|
| [`backend/prisma/seed/index.ts`](../../backend/prisma/seed/index.ts) | `PrismaClient` legacy (`public`) | `core` (default) → `neighborhoods` → `roles` → `permissions` → `role-permissions` → `departments`; `dev` → `superadmin` → `ai-module` | Inserciones/upserts por clave. Rechaza `NODE_ENV=production`. | No genera IA real; `ai-module` solo habilita el módulo. |
| [`backend/prisma/saas/seed-catalog.sql`](../../backend/prisma/saas/seed-catalog.sql) | `nexo_migrator` | `saas`: `modules`, `permissions`, `plans`, `plan_modules`, `plan_limits` | `ON CONFLICT DO NOTHING` en cada tabla. | No sobrescribe disponibilidad publicada; `whatsapp.campaigns` queda `technically_available = false` aunque figure en Business+. |
| [`deploy/saas-local/seed-dev.sql`](../../deploy/saas-local/seed-dev.sql) | `nexo_local_admin` | `saas`: cinco usuarios, `platform_admins`, tenants, membresías, roles y branding | Guard sobre base `nexo_phase01_saas_dev`, cluster `nexo-saas-local`, PG 16 y usuario/sesión `nexo_local_admin`. Usuarios `ON CONFLICT (id) DO NOTHING`; tenants solo si el slug no existe; membresías/roles `ON CONFLICT DO NOTHING`; branding solo `UPDATE` condicional sobre `app_name = 'Nexo Comercial'`. | No resetea contraseñas de cuentas existentes; no reabastece tenants ya existentes ni reescribe branding editado. |
| [`deploy/saas-local/seed-contacts.sql`](../../deploy/saas-local/seed-contacts.sql) | `nexo_migrator` | `saas`: `citizens`, `tags`, `citizen_tags` por tenant | Guard de base/cluster/usuario; contactos con `NOT EXISTS`; tags/links `ON CONFLICT DO NOTHING`. | No inserta fuera de `company-a`/`company-b`. |
| [`deploy/saas-local/seed-simulation.sql`](../../deploy/saas-local/seed-simulation.sql) | `nexo_migrator` | `saas`: claims de assets, integración, WABA, líneas, membresías de línea y gates de simulación | Guard estricto de rol no privilegiado; `lock_quota`; `ON CONFLICT DO NOTHING`; gates solo si la integración es **nueva**; colisiones de assets fuera del fixture rechazan. Expone `saas.local_simulation_directory()` solo a `nexo_runtime`. | No re-otorga gates en rerun, no recrea membresías revocadas ni resetea `revoked_at`, no toca credenciales ni pilotos. |

La identidad de fixture dev **correcta** es la de [`deploy/saas-local/seed-dev.sql`](../../deploy/saas-local/seed-dev.sql): cinco usuarios con IDs fijos (`…0001` plataforma, `…0002` owner-a, `…0003` owner-b, `…0004` shared, `…0005` restricted) y cinco contraseñas distintas (1–72 bytes) provistas por env `NEXO_LOCAL_FIXTURE_*_PASSWORD`. El archivo histórico [`backend/prisma/saas/seed-dev.sql`](../../backend/prisma/saas/seed-dev.sql) contiene una contraseña compartida fija y **no se monta ni se recomienda**; tampoco se fusiona con el fixture nuevo.

## Reglas de idempotencia y no-destrucción

- **Fallo acotado por job, no atomicidad global:** encadenar con error inmediato y lock de dev. Usar una transacción por unidad cuando el código y el rol lo permitan; los jobs usan sesiones y credenciales distintas, por lo que un error no revierte etapas ya confirmadas. Registrar la última etapa terminada, impedir el primer arranque de runtimes sobre fixtures parciales y probar reanudación sin duplicados. No ejecutar estos jobs implícitamente en `dev-up`.
- **Comparación canónica:** comparar IDs, relaciones, conteos y valores de negocio por tenant, sin exponer secretos. Los upserts legacy y el branding condicional SaaS no garantizan preservar toda edición. Si un seeder histórico sobreescribe valores que el contrato nuevo debe respetar, reutilizar su lógica con un adaptador dev no destructivo y fijar el caso en una prueba antes de habilitar el rerun.
- **Doble corrida no destructiva:** la segunda ejecución debe devolver cero cambios de negocio sobre fixtures intactos y no debe revertir ediciones (membresías revocadas, branding cambiado, gates deshabilitados). Ante colisión con un registro ajeno, rechazar sin adoptarlo ni reemplazarlo.
- **Gates y estado de tenant:** la simulación solo inserta gates sobre integración recién creada; un rerun no repone gates ni altera el estado de tenant, plan o piloto.

## Simulación y datos de conversación pendientes

- Los seeds existentes **no materializan** por completo `tickets`, `conversations` ni `messages`. Proponer un camino **sintético por el simulador** con ID de evento estable (determinista por tenant/instancia) y sin duplicación al reintentar; no es un bypass SQL de autenticación ni de las políticas RLS.
- La campaña SaaS simulada se agrega **solo después** de validar su implementación y paridad; no se ejecuta la cadena legacy ni se habilita el módulo para poder sembrar. No se reintroduce campaña electoral.
- Fixtures de integración locales: `company-a` (`starter`, app `99000101`, waba `99000102`, línea `99000103`) y `company-b` (`pro`, app `99000201`, waba `99000202`, líneas `99000203`/`99000204`).

## Límites y prohibiciones

- Sin webhooks reales, sin envíos reales de WhatsApp, sin credenciales ni ADC/cloud tokens del host, sin egress.
- Ningún dato legacy se introduce por los seeders del producto; importar datos existentes es otro flujo offline con reconciliación, no un fixture. No se crean credenciales de transporte real ni se siembran tokens/sesiones vivas.
- No se reutiliza el fixture viejo de contraseña compartida; no se reescribe ningún SQL de migración; no se tocan `docker-compose.saas-local.yml`, QA persistente ni prod.

## Checklist de aceptación

- [ ] Solo el historial SaaS íntegro y al día es precondición para sembrar; una sola cadena oficial y una sola base.
- [ ] Doble corrida: cero cambios netos y sin revertir ediciones de operador.
- [ ] Gates solo sobre integración nueva; una repetición no los repone ni los reactiva.
- [ ] Directorio de simulación expuesto solo a `nexo_runtime`, sin credenciales.
- [ ] Conversaciones/mensajes y tickets nacen de caminos SaaS autorizados con IDs estables; campañas solo tras paridad, sin reencolar trabajos en rerun.
- [ ] Ningún job activa envío, webhook, credencial o egress real.

## Próximo paso

Autorizar solo los ensayos aislados de la etapa 0–1 de [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md); esta estrategia no habilita por sí sola ningún cambio de default ni ejecución sobre datos persistentes.
