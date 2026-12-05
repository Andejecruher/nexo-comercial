# Preparación del piloto · NO-GO para ejecución real

**Preparación documental completa; habilitación no autorizada.** La validación del checkpoint `saas-phase-04-simulation-validated` solo acredita el perfil aislado de simulación. Ningún envío, registro de callback, validación con Meta ni aprovisionamiento externo forma parte de esta fase. Producción y Fase 05 siguen en NO-GO.

| Condición | Estado | Evidencia para levantar el bloqueo |
| --- | --- | --- |
| Base reproducible | Simulación acreditada, separada de Meta. | [Informe de Fase 04](../PHASE_04_REPORT.md) y verificación del commit exacto consignada allí. |
| Proveedor y rutas | Bloqueante: el perfil implementado exige simulación y origen de loopback; no hay composición de piloto real validada. | Adaptador y perfil aislados, nunca una conversión por simple bandera; denegación de rutas alternativas, defaults y ausencia de acceso al legacy/productivo. |
| Autorización y presupuesto | Bloqueante: lista, cuotas y habilitación temporal del piloto son propuestas, no controles comprobados para tráfico real. | Pruebas negativas de cada gate con consulta de estado durable; carreras de revocación y cuota con más de un worker. |
| Operabilidad | Bloqueante: límites de admisión de webhook, entrega de alarmas y kill-switch integral aún no comprobados para el piloto. | Resolver AV-03 según [evaluación de disponibilidad](AVAILABILITY_RISK_ASSESSMENT.md), probar fallo de PostgreSQL y drenaje, y ensayar [suspensión y rollback](PILOT_ROLLBACK_PLAN.md). AV-01/AV-02 exigen mitigación verificable y procedimiento de pausa. |
| Infraestructura y credenciales | Solo diseño. | [Inventario de prueba](META_TEST_ENVIRONMENT.md) validado por custodio, segundas credenciales y servicios independientes. Nada productivo; prohibida la creación de recursos con costos sin autorización. |
| Meta real y matriz de validación | Pendiente; **0/24 casos ejecutados como piloto real**. | Autorizar primero recepción, luego una ventana explícita de respuesta humana. Respetar las coberturas de una línea y ampliaciones independientes de la [matriz](LIVE_TEST_MATRIX.md). |

## Condiciones de una futura autorización

Delimitar entorno, App/WABA/línea y lista privada de participantes; precisar operación autorizada, identidad/credencial de prueba (sin comunicar su valor), ventana UTC, presupuesto y responsables. Verificar evidencias de [seguridad](PILOT_SECURITY_REQUIREMENTS.md) y [observabilidad](OBSERVABILITY_AND_KILL_SWITCH.md). Pedir autorización explícita solo al completar los bloqueos técnicos y antes del primer cambio externo. Una respuesta afirmativa no sustituye evidencia faltante ni habilita producción.

**Checkpoint local exacto:** `e384978f0589886242c41dd7125abdb87db09de8` (`saas-phase-04-simulation-validated`); ver [validación aislada](../PHASE_04_REPORT.md#fase-042--checkpoint-local-y-preparación-del-piloto).

## Actualización de Fase 04.3

La evidencia de Fase 04.3 se registra en el informe enlazado; no confiere autorización para ejecutar el piloto real. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

**Veredicto de Fase 04.3: NO-GO para solicitar autorización.** Las pruebas de simulación no cierran los riesgos de instantánea de PostgreSQL (cuotas y cambio de alcance) ni la recuperación de la autoridad de suspensión tras pérdida de estado del operador. Véanse [P43-R01, P43-R02 y P43-R03](PILOT_HARDENING_REPORT.md#revisión-adversarial-independiente--ronda-1).

## Actualización de Fase 04.3.1

La calificación de 04.3.1 y sus límites se registran en la evidencia de concurrencia. No se autoriza ejecutar el piloto real. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

**Veredicto 04.3.1:** GO técnico para solicitar autorización, después de corregir y verificar P43-R01/02/03. El piloto real no está autorizado ni ejecutado. La siguiente autorización debe seguir identificando activos, ventana, operaciones y responsables; no se puede inferir de esta verificación seca.
