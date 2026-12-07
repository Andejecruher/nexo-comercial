# Un SaaS, una base y un punto de entrada de desarrollo

> Diseño histórico. La arquitectura implementada en la rama candidata y su validación se registran en el informe. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Decisión de diseño, sin implementar:** `docker-compose.dev.yml` será el Compose oficial. `/` abrirá el frontend SaaS en el puerto configurable `FRONTEND_PUBLIC_PORT` (default **3000**). Una instancia PostgreSQL 16 alojará una sola base de aplicación, con `saas` como esquema autoritativo. No habrá dependencia de una API, worker, frontend o base legacy para usar funcionalidades vigentes.

```text
Navegador :3000 → edge local → frontend común (entrada SaaS)
                            └→ API SaaS → PostgreSQL 16 (una DB, schema saas)
                                         ↑
     simulador WhatsApp ↔ broker local ↔ workers SaaS / procesamiento asíncrono

Jobs explícitos de instalación, migración y seed → misma DB, credenciales propias
Fuente legacy → transformación offline y auditada → misma DB SaaS (nunca en runtime)
```

`docker-compose.saas-local.yml` conserva su contrato histórico/runbook de QA persistente, no es requisito del flujo oficial. `docker-compose.qa.yml`, `docker-compose.prod.yml` y sus despliegues quedan fuera de alcance. El candidato usa proyecto, env, imágenes y volumen nuevos e identificables: cambiar solo `-p` no aísla volúmenes explícitos.

## Fronteras y contratos

| Componente | Decisión y evidencia |
|---|---|
| Entrada y puertos | Conservar `FRONTEND_PUBLIC_PORT:-3000` de [Compose dev](../../docker-compose.dev.yml#L183-L196) y la interfaz API `API_PUBLIC_PORT:-8000` si el inventario de callers la necesita, servida por el mismo edge local. En el navegador, API bajo el mismo origen por defecto; edge e interfaces de diagnóstico únicamente loopback. PG `5432` y broker `8680` mantienen puertos internos de servicio; su publicación al host no es requisito del flujo y solo se ofrece explícitamente en loopback si se valida un caller existente. Los puertos de QA SaaS `13000/18001/18002` no pasan a ser los del flujo dev. Cualquier cambio de exposición se prueba y documenta, no se presenta como ya implementado. |
| Frontend | Un build dev con `/` como entrada SaaS, `/saas` preservado y sin fallback privilegiado a `/admin`. Hoy [`app/page.tsx`](../../frontend/app/page.tsx) redirige a legacy. Cambiar el selector de entrada solo en el candidato dev, sin alterar contratos de QA/prod; verificar cookies, CSRF, SSE y websocket donde corresponda. |
| Backend y workers | Una implementación de producto basada en [`backend/src/saas/`](../../backend/src/saas/); procesos/workers distintos son válidos con pools y funciones acotados, no equivalen a dos backends. No importar entrypoints legacy (`legacy-only.ts`) en el proceso SaaS. Portar casos vigentes de forma aditiva con auth, RLS y regresión. |
| DB y población | Una instancia, un volumen persistente y una base de aplicación. Aplicar solo las 21 originales SaaS más la cola aditiva; no instalar las 60 legacy sobre ella. Los jobs separados no crean una segunda base ni arrancan implícitamente en `dev-up`. Ver [base única](DATABASE_CONSOLIDATION_PLAN.md) y [una cadena de seeds](SEED_STRATEGY.md). |
| Hot reload | Conservar el mecanismo dev: bind mounts de código, volúmenes separados de dependencias/cache y polling donde aplique; `develop.watch` para cambios de lockfile/manifiesto/Dockerfile. Ver [API/worker](../../docker-compose.dev.yml#L60-L181) y [frontend](../../docker-compose.dev.yml#L183-L216). El SaaS actual usa backend compilado; validar nuevo entrypoint reload, rebuild de clientes e HMR de Next a través del edge. |
| Auxiliares | Mantener broker e inicialización idempotente, readiness y, donde haga falta, relay/consumidores equivalentes en SaaS. El broker SaaS actual comparte namespace con simulación ([Compose SaaS](../../docker-compose.saas-local.yml#L112-L143)); no fusionar endpoints/proyectos o topics sin probar el contrato de red y eventos. |
| WhatsApp | Transporte, colas, callbacks y medios simulados. No montar ADC ni llaves cloud del host, no usar piloto/Meta ni endpoints de proveedor reales; no activar campañas SaaS hasta demostrar authz, tenant/línea/plantilla, dispatch y recibos. No hay campaña electoral en el destino. |
| Compatibilidad transitoria | Permitir ensayos legacy explícitos y aislados o comparación histórica con fixtures propios si un flujo aún no tiene paridad; sin dispararlos desde los siete targets, sin compartir DB, pools, sesiones ni origen privilegiado. Tiene responsable, flujos cubiertos y condición de retiro por paridad. Nunca cuenta como aceptación del estado definitivo. |

## Controles y compuertas pendientes

- `make` resuelve explícitamente archivo/proyecto/env sin confiar en `COMPOSE_FILE`, `.env` heredado, DSN exportado o contexto Docker remoto. Identidad de proyecto/volumen/servidor/base/rol antes de escribir; rechazar recursos desconocidos y diagnosticar sin secretos. Red de runtime interna sin egress a integraciones; pulls/builds son fases distintas.
- Mantener `nexo_migrator`, `nexo_runtime`, `nexo_worker`, `nexo_platform` y `nexo_receive` separados; admin de bootstrap no sirve peticiones. Validar ACL/ownership, `FORCE ROW LEVEL SECURITY` donde corresponde, `SECURITY DEFINER` acotado, `search_path` y membresías efectivas. No compartir pool de tenant con plataforma ni usar roles elevados como atajo.
- Resolver tenant a partir de sesión y membresía vigentes, no de una cabecera/slug/ID aislado. Contexto de tenant, usuario, sesión, membresía y request limitado a la misma transacción y conexión; probar el pool tras commit/rollback, cambio de tenant y concurrencia. Campañas y sus medios/eventos deben preservar ese alcance también en workers y callbacks.
- Primer arranque espera PG, jobs exitosos y readiness de API/UI/broker/simulador/edge. `dev-up` no reprovisiona tras `dev-down`; `live` no demuestra instalación. Probar identidad del candidato y puertos, regresiones de callers, RLS, no egress y reversión antes de cambiar el default.
- Antes del corte: acordar inventario de flujos con producto, comprobar simulación de campañas, asignar responsables y obtener aceptación manual nueva por candidato. El QA histórico no se traslada.

[Auditoría](AUDIT_REPORT.md) · [Contrato Make y etapas](IMPLEMENTATION_PLAN.md) · [Ports funcionales](FUNCTIONAL_MIGRATION_PLAN.md) · [Compuertas](VALIDATION_PLAN.md) · [Reversión](ROLLBACK_PLAN.md)
