# W3.2 · Coordinación de inicialización y ciclo de vida

**Estado:** Implementado en alcance local/versionado. Sin cambios de esquema, dependencias ni despliegues.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`

## 1. Objetivo

Separar la coordinación de inicialización, activación, arranque y apagado de los
procesadores respecto de los entrypoints (`server.ts`, `worker.ts`,
`realtime-relay.ts`), reutilizando:

- `resolveActivationPlan` (política central de W3.1).
- `ProcessLifecycle` (admission control, registro de operaciones activas, presupuesto monotónico).
- Servicios y factories existentes.
- Configuración efectiva actual.
- Mecanismos de admission control y cuota.

No se sustituyó `ProcessLifecycle` por otra máquina de estados ni se introdujo
framework, plugin, contenedor DI ni jerarquía genérica.

## 2. Artefacto nuevo

- `backend/src/utils/early-signal-capture.ts` — `createEarlySignalCapture(lifecycle)`.
  Captura `SIGTERM`/`SIGINT` antes de que exista el runner real de shutdown,
  cierra admisión tempranamente y permite reproducir la señal una vez
  completado el arranque. Elimina la duplicación del patrón "early handler"
  entre entrypoints y garantiza que ninguna señal durante `starting` se pierda.

## 3. Gate W3.1 (correcciones focalizadas)

- Se verificó una única implementación efectiva de `resolveActivationPlan` en
  `backend/src/config/activation-policy.ts`.
- Se eliminaron los alias innecesarios (sin consumidores): `config/activation.ts`,
  `config/process-activation.ts`, `config/execution-activation.ts`,
  `utils/activation-policy.ts`, `utils/process-activation.ts`,
  `services/activation-policy.service.ts`, `services/process-activation.service.ts`,
  `activation-policy.ts` (raíz `src/`).
- Los entrypoints consumen la ruta canónica `./config/activation-policy`.
- La política solo informa (`hazards`, `duplicateOwners`, `unownedResponsibilities`);
  no deshabilita responsabilidades por sí sola ni garantiza exclusión distribuida.

## 4. Orden efectivo de arranque (después de W3.2)

### API (`server.ts`)
1. Init `ProcessLifecycle` + captura temprana de señales (antes de cualquier recurso).
2. `prisma.connect()`.
3. Reconciliación inicial de tareas pendientes.
4. Construcción de transporte Pub/Sub (solo si `REALTIME_DURABLE_ENABLED`).
5. Registro de rutas HTTP y middleware Pub/Sub.
6. Arranque de WebSocket gateway (si `activation.webSocketGateway`).
7. Arranque de subscriber realtime durable.
8. `httpServer.listen`.
9. `lifecycle.markReady()` + replay de señal capturada.

### Worker (`worker.ts`)
1. Init `ProcessLifecycle` + captura temprana de señales.
2. `prisma.connect()`.
3. Construcción de dependencias (dispatcher, quota, procesadores).
4. Cálculo de `activation = resolveActivationPlan('worker', env)`.
5. Arranque condicional de pollers/procesadores según `activation`.
6. Relay embebido solo si `activation.embeddedRealtimeRelay`.
7. Reconciliación inicial si `activation.startupReconciliation`.
8. `app.listen` (health server).
9. `lifecycle.markReady()` + replay.

### Realtime relay (`realtime-relay.ts`)
1. Init `ProcessLifecycle` + captura temprana de señales.
2. Validación de hazards (fail-fast si incompatibles).
3. `prisma.connect()`.
4. Construcción de transporte y relay.
5. Timer de escaneo + tick inicial.
6. `app.listen` (health/ready).
7. `lifecycle.markReady()` + replay.

## 5. Orden de apagado (reutiliza W2-B5)

1. Cerrar admisión (`lifecycle` → draining, `/ready` 503).
2. Detener timers/pollers.
3. Cerrar servidor HTTP.
4. Drenar operaciones activas dentro del presupuesto monotónico.
5. Disponer transporte Pub/Sub.
6. Desconectar Prisma/PostgreSQL (al final).
7. `process.exit(0)`; timeout forzado → `process.exit(1)`.

Segunda señal no inicia shutdown concurrente; si el presupuesto se agota,
`process.exit(1)`.

## 6. Propiedad de recursos

| Recurso | Propietario | Cierre |
|---|---|---|
| `ProcessLifecycle` | entrypoint (singleton por proceso) | implícito al salir |
| Prisma/PostgreSQL | entrypoint | último, tras drenado |
| Pub/Sub transport | entrypoint (API/worker/relay) | antes de Prisma |
| WebSocket gateway | API | en shutdown, antes de HTTP close |
| Realtime subscriber | API | tras HTTP close |
| Pollers (inbox/outbox/media/delivery/etc.) | worker | al inicio del shutdown |
| Bulk worker | worker | durante drenado |
| Health/HTTP server | cada entrypoint | antes de Prisma |
| Timer de relay | relay dedicado / worker embebido | en shutdown |

## 7. Invariantes de arranque verificadas

- Señales registradas antes de `prisma.connect()` en los tres entrypoints.
- Ningún poller arranca antes de sus dependencias (activation + construcción previa).
- Readiness solo tras `markReady()`.
- Inicialización fallida no deja el proceso ready (`.catch` → `process.exit(1)`).
- Señal durante `starting` cierra admisión y no permite arranque posterior de procesadores.

## 8. Riesgos residuales

- Relay GCP `min-instances=0` + throttling (decisión pendiente, no tocada).
- Gracia efectiva de Cloud Run no verificada.
- Cleanup de artefactos sin fencing previo (fuera de scope).
- p50/p95/p99 de apagado no medidos con N operaciones activas.
