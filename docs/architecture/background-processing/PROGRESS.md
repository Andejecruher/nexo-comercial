# Punto de recuperación · W2 cerrado y checkpoint local creado

**W2-B0–B8 completados en alcance local/versionado. W2 técnicamente completado (local). Checkpoint local creado en `develop`.** Base anterior: `1b3ebdafc7be52abf8bb9eacf5e56860e159e696`; checkpoint: `441a199bc9378183ee5e6b4ba288243a96017feb` (`refactor(worker): implement durable background processing and execution safety`). Sin push, merge, despliegues ni cambios posteriores a W2. W3–W6 no autorizados. Próximo paso: autorización explícita para W3 o resolución de bloqueantes GCP en bloque autorizado (W6).

## Avance por bloque

| Bloque | Estado | Evidencia |
|---|---|---|
| W2-A.0 Reconciliación W1 | Completado; totales reconciliados en B0 | [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md), [TESTING.md](TESTING.md) |
| W2-A.1 Matriz de efectos externos | Completado documentalmente | [EXTERNAL_EFFECTS_MATRIX.md](EXTERNAL_EFFECTS_MATRIX.md) |
| W2-A.2 Política de incertidumbre | Completado documentalmente; decisiones de negocio pendientes de aprobación | [IDEMPOTENCY_AND_RECOVERY.md](IDEMPOTENCY_AND_RECOVERY.md) |
| W2-A.3 Fencing | Completado documentalmente; sin migraciones creadas | [FENCING_DESIGN.md](FENCING_DESIGN.md) |
| W2-A.4 Presupuesto y apagado | Completado documentalmente; B1 alinea solo la gracia Docker, B5 sigue pendiente | [EXECUTION_BUDGET.md](EXECUTION_BUDGET.md) |
| W2-A.5 Límite WhatsApp | Completado documentalmente; límites oficiales Meta no inventados | [WHATSAPP_RATE_LIMITING.md](WHATSAPP_RATE_LIMITING.md) |
| W2-A.6 Plan incremental y pruebas | Completado documentalmente | [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md), [TESTING.md](TESTING.md), [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md) |
| W2-B0 Cierre de evidencia W1 | Completado en laboratorio aislado | [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md#2-b0--evidencia-de-laboratorio) |
| W2-B1 Propiedad, configuración y presupuesto de entorno | Completado; sin desplegar a GCP real | [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md#3-b1--propiedad-realtime-health-y-gracia), [EXECUTION_MODES.md](EXECUTION_MODES.md) |
| W2-B2 · Fencing con columnas existentes | **Completado en laboratorio aislado** (B2.0–B2.9 validación integral con emulador) | [W2_B2_OWNERSHIP_MATRIX.md](W2_B2_OWNERSHIP_MATRIX.md), [W2_B2_FENCING_VALIDATION.md](W2_B2_FENCING_VALIDATION.md) |
| W2-B3 · Fencing de Bulk y Exportaciones | **Completado en laboratorio aislado** (migración aditiva 66, fencing implementado y validado) | [W2_B3_FENCING_MIGRATION_VALIDATION.md](W2_B3_FENCING_MIGRATION_VALIDATION.md) |
| W2-B4 · External Effects & Uncertainty | **B4-R6 validado: fault injection con procesos independientes y reinicios reales, recuperación ante pérdida de PostgreSQL posterior a efecto externo, exclusión concurrente por advisory lock, identidad lógica verificada, recuperación segura de WhatsApp/media/exportaciones/GCS/Drive, benchmark 1.233 SQL/min. Clasificación final: COMPLETADO.** | [W2_B4_R6_FINAL_VALIDATION.md](W2_B4_R6_FINAL_VALIDATION.md), [W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md](W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md), [W2_B4_R4_AI_EXECUTION_VALIDATION.md](W2_B4_R4_AI_EXECUTION_VALIDATION.md) |
| W2-B5 · Graceful shutdown, admission control y drenado | **Completado en laboratorio** (lifecycle, admission gate, /ready draining, presupuesto global, orden de cierre, smoke SIGTERM real) | [W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md](W2_B5_GRACEFUL_SHUTDOWN_VALIDATION.md) |
| W2-B6 · Cuota centralizada WhatsApp | **B6.4 implementado en laboratorio: migración aditiva 67 (68 total), cuota durable GCRA/token bucket en PostgreSQL, frontera común en outbox/campañas/typed, reservas atómicas, fairness por tenant, 8 pruebas PostgreSQL nuevas (95 total) + 201 suites unit (1958 tests). Clasificación: COMPLETADO (laboratorio).** | [W2_B6_WHATSAPP_QUOTA_VALIDATION.md](W2_B6_WHATSAPP_QUOTA_VALIDATION.md) |
| W2-B7 · Scheduled execution & reconciliación durable | **B7 completado en alcance local/versionado: gate B5/B6 focalizado, inventario de rutas programables, matriz de entornos, cron versionados para 6 responsabilidades, autenticación documentada, reconciliación durable verificada, decisión realtime GCP documentada como bloqueo de capacidad. Unit 200 suites/1956 tests (2 omitidos sin emulador), postgres 15/94 (1 omitido), frontend 111/675.** | [W2_B7_SCHEDULED_EXECUTION_VALIDATION.md](W2_B7_SCHEDULED_EXECUTION_VALIDATION.md) |
| W2-B7 | **Completado** (versionado) | [W2_B7_SCHEDULED_EXECUTION_VALIDATION.md](W2_B7_SCHEDULED_EXECUTION_VALIDATION.md) |
| W2-B8 | **Completado** (local/versionado) | [W2_FINAL_VALIDATION.md](W2_FINAL_VALIDATION.md), [W2_RELEASE_READINESS.md](W2_RELEASE_READINESS.md) |

## Hallazgos reconciliados en B0/B1

- **Pruebas:** la cifra autoritativa final es **198 suites / 1.931 tests unit** + **14 suites / 87 tests PostgreSQL** = **212 suites / 2.018 tests**, 0 fallos, 0 omitidas con el emulador Pub/Sub activo. B0, antes de sumar los 35 tests unitarios de B1, había medido 197 suites / 1.896 unit + 14 suites / 87 PostgreSQL = 211 suites / 1.983 tests. Las cifras históricas de W1/W1.1 quedan como no consolidadas.
- **Doble escáner realtime confirmado:** B0 midió 120 SQL/min realtime con el worker autónomo (solo relay embebido), ≈480–481/min con el relay dedicado como único escáner y ≈600/min con ambos activos, consistente con la cifra W1.1 de 602. B1 lo reconfirmó en benchmark post-corrección: worker-only 120/879, doble escáner 602/1.365, embebido desactivado 480/1.243 (mediana SQL/min). La hipótesis deja de ser inferencia.
- **Propiedad realtime corregida en Docker dev/QA/prod:** el worker consume con `REALTIME_EMBEDDED_RELAY_ENABLED=false`; el relay dedicado queda como único escáner continuo. El modo autónomo conserva el relay embebido por defecto (`true`).
- **Entrypoint dedicado:** `realtime-relay.ts` rechaza `WORKERS_ENABLED=false` o `REALTIME_DURABLE_ENABLED=false` con salida 1 y log `realtime_relay.incompatible_config`; con flags válidos registra `realtime_relay.started` con puerto e intervalo.
- **Healthchecks:** Compose dev/QA/prod fijan `PORT=8000` en API, worker y relay, coincidiendo con healthchecks/Caddy. El worker registra el puerto efectivo y el estado real del relay embebido en `worker.started`.
- **Gracia Docker:** `stop_grace_period: 20s` en API, worker y relay > `SHUTDOWN_TIMEOUT_MS=15s`. Esto no implementa B5: el worker todavía no drena la mayoría de las promesas activas ni `/ready` refleja draining.
- **GCP:** sin cambios funcionales ni de infraestructura; `docs/deploy/deploy-gcp.yml` y `Makefile` conservan sus flags y el relay dedicado en GCP sigue con `min-instances=0` y `--cpu-throttling`, contradicción documentada que B1 no alteró.

## Hallazgos que siguen abiertos

- `noop`/`processed` en 200 suprimen reintento de Cloud Tasks, incluido error manejado de media (B4).
- Escrituras tardías sin token/generación en outbox, inbox individual, campaña, bulk, export y media (B2/B3).
- Worker sin drenado de promesas activas ni `/ready` draining (B5).
- Límite WhatsApp sin compuerta común y límites oficiales Meta sin verificar (B6).
- Cron versionados para 6 responsabilidades en GCP (B7); verificación real pendiente.
- p50/p95/p99 reales, gracia efectiva Cloud Run/Cloud Tasks deadline y estado real de GCP: **Desconocidos**.
- Laboratorio B0/B1 con Node en host contra PostgreSQL 16 + emulador en contenedores aislados; no se ejecutó la imagen Docker completa ni Compose en runtime.
- **W2-B4 correctivo (B4-R):** auditoría y contención HTTP 200 aplicadas; gate de persistencia durable clasifica B4 como BLOQUEADO. Validación: 198 suites / 1933 tests unit (0 fallos, 0 omitidos con emulador), lint/typecheck/build OK, compose config OK, prisma validate/generate OK. Se solicita autorización solo para resolver el bloqueo de B4 (migración mínima propuesta), no para B5.

Detalle completo, comandos reproducibles, matriz de configuración efectiva y benchmark: [W2_B0_B1_VALIDATION.md](W2_B0_B1_VALIDATION.md).
