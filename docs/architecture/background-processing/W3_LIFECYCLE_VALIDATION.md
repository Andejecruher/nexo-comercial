# W3_LIFECYCLE_VALIDATION.md — Validación W3.2

**Estado:** COMPLETADO (local/versionado).
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Gate W3.1

- Una única implementación efectiva de `resolveActivationPlan` en `backend/src/config/activation-policy.ts`.
- Alias sin consumidores eliminados (8 archivos).
- Entrypoints consumen la ruta canónica.
- Sin dependencias circulares (typecheck OK).
- `hazards`/`duplicateOwners`/`unownedResponsibilities` solo informan; no deshabilitan responsabilidades ni garantizan exclusión distribuida.

## 2. Verificaciones W3.2

| Verificación | Resultado |
|---|---|
| `pnpm --dir backend typecheck` | OK |
| `pnpm --dir backend typecheck:test` | OK |
| `pnpm --dir backend lint` | 0 errores (1 warning preexistente) |
| `pnpm --dir backend build` | OK |
| `pnpm --dir backend test` | 202 suites pasadas, 1 omitida (emulador), 1979 tests pasados, 2 omitidos, 0 fallos |
| `pnpm --dir backend exec prisma validate` | OK (68 migraciones sin cambios) |
| `docker compose config -q` dev | OK |
| `docker compose config -q` QA | OK (con env sintético) |
| `docker compose config -q` prod | OK (con env sintético) |
| `git diff --check` | OK |

## 3. Pruebas focalizadas nuevas

- `backend/src/__tests__/unit/early-signal-capture.test.ts`: 3 tests, 0 fallos.
  - Captura de señal antes del registro de shutdown.
  - Replay de señal capturada tras el registro.
  - Reenvío directo una vez registrado el shutdown.

## 4. Garantías W2 preservadas

- Fencing, leases, incertidumbre, admission control, shutdown, cuota WhatsApp, aislamiento multi-tenant, reconciliación durable y seguridad de IA no se modificaron.
- No se crearon migraciones ni se modificó `schema.prisma`.
- No se añadieron dependencias.
- 68 migraciones conservadas.

## 5. Riesgos residuales

- Relay GCP `min-instances=0` + throttling (decisión pendiente).
- Gracia efectiva de Cloud Run no verificada.
- Cleanup de artefactos sin fencing previo (fuera de scope).
- Percentiles de apagado no medidos con N operaciones activas.
- Relay dedicado con Pub/Sub caído no completó apagado limpio dentro del presupuesto y salió por timeout (código 1); el trabajo durable se recuperó al volver el broker.

## 6. Conclusión

**W3.2: COMPLETADO** en alcance local/versionado.
**W3.5-H: COMPLETADO** en alcance local/versionado.

### Validación W3.5-H con procesos reales

Evidencia: `/tmp/opencode/w35lab/runtime-final3-stdout.json` (stderr vacío) y `/tmp/opencode/w35lab/runtime-final2/*`.

| Escenario | Readiness previa | Señal → salida | Código | Evidencia |
|---|---:|---:|---:|---|
| Worker en reposo | `/ready` 200 | 29 ms | 0 | `worker.stopping` → `worker.stopped`, `activeRemaining:0` |
| API en reposo | `/ready` 200 | 37 ms | 0 | `Servidor cerrado limpiamente.` |
| Relay en reposo | `/ready` 200 | 21 ms | 0 | `realtime_relay.stopping` → `realtime_relay.stopped` |
| Worker durante startup | sin `/ready` | 63 ms | 0 | `worker.startup_draining`; señal capturada antes de `prisma.connected` |
| API durante startup | sin `/ready` | 89 ms | 0 | Cierre limpio |
| Relay durante startup | sin `/ready` | 58 ms | 0 | `realtime_relay.stopped` |
| Worker con operación activa (`sync-media` retenida por lock) | `/ready` 200 | 4.414 ms | 0 | Lock 6.151 ms; operación 5.182 ms; `activeFinishedBeforeExit:true`; `worker.stopped` con `activeRemaining:0` |
| Worker con agotamiento de presupuesto (`SHUTDOWN_TIMEOUT_MS=2000`) | `/ready` 200 | 2.029 ms | 1 | `worker.shutdown_timeout:true`; operación activa recibió corte |
| Relay con ciclo activo | `/ready` 200 | 4.641 ms | 0 | Salida 22 ms después de liberar lock; `realtime_relay.stopped:true` |
| Señales repetidas | `/ready` 200 | 1.090 ms | 0 | Segundo SIGTERM registró `worker.shutdown_signal_ignored`; operación activa terminó 200 |

Observación: durante draining, `/ready` y `/tasks/*` sobre una conexión keep-alive existente pasan a 503/`Retry-After: 5` en la lógica de admisión; una conexión nueva recibe `ECONNREFUSED` porque `healthServer.close()` deja de escuchar. El apagado no admite nuevas tareas. Detalle: [W3_RUNTIME_VALIDATION.md](W3_RUNTIME_VALIDATION.md).
