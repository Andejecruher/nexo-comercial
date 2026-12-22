# W3_RECONCILIATION_BENCHMARK.md — Benchmark W3.4

**Estado:** W3.4 completado en alcance local/versionado.
**Rama:** `develop` · **HEAD:** `170116a5fb8a1ecf1f44e6d411d5c687384b22ab`
**Fecha:** 2026-12-21.

## 1. Alcance

No se modificaron consultas de descubrimiento ni frecuencias en W3.4. El único cambio funcional es el dispatch post-commit de media en `sendMedia`. Por lo tanto, no se requiere benchmark comparativo de reconciliación; se registra la línea base W2/W3.3 como referencia.

## 2. Condiciones reproducibles (línea base)

1. Backlog vacío.
2. Backlog de un tenant.
3. Backlog de múltiples tenants.
4. Backlog desbalanceado.
5. Backlog superior a los límites de paginación.

## 3. Métricas de referencia (W2)

- Realtime worker-only: ~120 SQL/min; doble escáner: ~600 SQL/min; embebido desactivado: ~480 SQL/min (mediana).
- Benchmark W2-B4: 1.233 SQL/min (referencia).

## 4. Observaciones W3.4 / W3.5

- Las consultas de descubrimiento no se modificaron por frecuencia; el único cambio funcional de W3.4 fue el dispatch post-commit de media en `sendMedia`.
- W3.5-I ejecutó benchmark real con procesos Node, PostgreSQL 16 aislado y tablas vacías: worker solo 782 SQL/min mediana, worker + relay con embebido activo 1.266 SQL/min (diagnóstico), worker + relay con embebido desactivado 1.146 SQL/min.
- Reconciliador vacío: 581 SQL/min, 61 ciclos, latencia mediana 4 ms; multi-tenant: 1.921 SQL/min, 450 intentos/efectos, 0 pendientes; media inmediata 31 ms y recuperación 19 ms.
- La diferencia frente a W2 no se declara como mejora ni como regresión nueva; la comparación no es estrictamente equivalente por cambios previos de fencing/forma de consulta.
- Dispatch post-commit de media añade a lo sumo una llamada a Cloud Tasks por mensaje multimedia enviado (solo en modo `cloud_tasks`), fuera de transacción. En modo polling no hay efecto.
- No se declaran mejoras artificiales ni escalabilidad absoluta.

## 5. Conclusión

Benchmark comparativo aplicable en W3.5-I con procesos reales y líneas base históricas. Detalle completo y limitaciones en [W3_RUNTIME_BENCHMARK.md](W3_RUNTIME_BENCHMARK.md). Línea base W2/W3.3 preservada como referencia.