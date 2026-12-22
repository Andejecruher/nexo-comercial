# W4_MIXED_WORKLOAD_VALIDATION.md — Validación bajo carga mixta (W4.3-B)

**Estado:** W4.3 ejecutado parcialmente en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.  
**Laboratorio:** `nexo-w43-lab` (PostgreSQL 16 `127.0.0.1:25450`, Pub/Sub `127.0.0.1:28700`).

## 1. Escenarios definidos (W4.3-B)

1. Reposo.  
2. Tráfico conversacional normal.  
3. Ráfagas de inbox/outbox.  
4. Campaña con destinatarios elegibles.  
5. Campaña con destinatarios no elegibles temporalmente.  
6. Campaña `needs_review`.  
7. Bulk con backlog superior al tamaño de lote.  
8. Exportaciones concurrentes.  
9. Media con dispatch inmediato.  
10. Media sin señal.  
11. Realtime concurrente.  
12. Backlog multi-tenant equilibrado.  
13. Backlog multi-tenant desbalanceado.  
14. Proveedor simulado lento.  
15. Tráfico mixto.

## 2. Ejecución en esta sesión

- Escenario 1 (reposo): ejecutado — 3 repeticiones × 60 s por configuración (ver `W4_INTERVAL_EXPERIMENTS.md`). Línea base 783 SQL/min.
- Escenarios 2–15: NO ejecutados en esta sesión. Motivos:
  - Los fixtures sintéticos (`seed-backlog.sql`) no son válidos para procesamiento completo: los eventos fallan con `TypeError` en el proveedor (payload/wamid sintéticos sin conversación asociada). El vaciado completo del backlog no es alcanzable sin fixtures válidos.
  - El tiempo disponible se destinó a los experimentos de intervalos (W4.3-C) e índices (W4.3-D), que son los insumos directos de la decisión.
- La evidencia de procesamiento multi-tenant, fault injection y cuota bajo carga se toma de W3.5 (procesos reales, 450 eventos, 3 tenants, fault injection real) y W4.0 (línea base). Los candidatos de W4.3 (intervalos e índices) no modifican semántica de claim/fencing/ALS, por lo que esa evidencia sigue siendo válida.

## 3. Evidencia reutilizada

- W3.5: reconciliador multi-tenant procesó 450 eventos en 3 tenants; latencia de dispatch tenant A 339 ms, B 402 ms, C 1.440 ms (sesgo por orden de `id` documentado).
- W3.5: fault injection (dispatch perdido/duplicado, reinicio worker/relay, PostgreSQL/Pub/Sub caídos, proveedor lento, lease vencido, ownership transferido, escritura tardía, efecto incierto, reconciliación concurrente, SIGTERM, agotamiento de shutdown) — trabajo durable no desaparece, estados terminales no se reprocesan, aislamiento multi-tenant preservado.
- W4.0: línea base reposo (783 / 1.267 / 1.143 SQL/min según topología).

## 4. Limitación declarada

No se presentan p95/p99 de carga mixta ni throughput bajo ráfaga de esta sesión. Los objetivos de latencia propuestos (`W4_LATENCY_TARGETS.md`) se basan en W4.0/W3.5 y en el efecto de los intervalos medido en reposo.

## 5. Recuperación de fixtures (W4.3-R / W4.3-R2)

Causa raíz documentada en `W4_WORKLOAD_FIXTURE_RECOVERY.md`: payload de inbox sintético no era un `ParsedWebhookMessage` válido, y faltaban `CommunicationLine`. Los eventos se reclamaban y fallaban con `TypeError`, quedando en `processing`.

Preflight W4.3-R2 (5 eventos válidos con `CommunicationLine` y payload `ParsedWebhookMessage`): claim adquirido, conversación creada, outbox escrito (`message.created`, `conversation.updated`). Procesamiento completo bloqueado por dependencia de IA (sin clave real), no por fixture. Fixture válido confirmado.

Carga mixta válida bajo throughput no completada en esta sesión (dependencia de proveedor de IA). Evidencia de reposo + W3.5 reutilizada para la decisión.