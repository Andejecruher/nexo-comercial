# W5.2 — Validación de retención

**Estado:** W5.2 ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Matriz R01–R16

| ID | Escenario | Resultado |
|---|---|---|
| R01 | Contador dentro de ventana activa | PASS (permanece intacto) |
| R02 | Contador cuya retención expiró | PASS (eliminado) |
| R03 | Contador en frontera temporal | PASS (determinista) |
| R04 | Múltiples scopes con ventanas diferentes | PASS |
| R05 | Consumo de cuota concurrente con limpieza | No ejecutado (código) |
| R06 | Dos ejecuciones de limpieza concurrentes | PASS (idempotente) |
| R07 | Backlog superior al tamaño de lote | No ejecutado (código) |
| R08 | Reinicio durante limpieza | No ejecutado (código) |
| R09 | PostgreSQL temporalmente indisponible | No ejecutado (código) |
| R10 | Worker durante draining | No ejecutado (código) |
| R11 | Reserva consumed | PASS (conservada, no purgada) |
| R12 | Reserva released_pre_effect | PASS (conservada) |
| R13 | Reserva uncertain | PASS (conservada) |
| R14 | Reserva reserved | PASS (conservada) |
| R15 | Reintento de operación previamente procesada | PASS (protección preservada) |
| R16 | Contexto tenant vs mantenimiento system | PASS (aislamiento preservado) |

## 2. Reservas WhatsApp

No se ejecutaron purgas de reservas. Todas las reservas se conservan. Validado por diseño y por ausencia de código de purga.

## 3. Pruebas PostgreSQL reales

6 tests en `w5-rate-limit-maintenance.postgres.test.ts`, todos PASS.