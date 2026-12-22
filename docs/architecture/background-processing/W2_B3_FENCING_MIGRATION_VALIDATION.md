# W2-B3 · Validación de migración y fencing de Bulk/Exportaciones

**Base:** `develop@1b3ebdaf...` + cambios locales W0/W1/W1.1/W2-A/B0/B1/B2/B3. **Alcance:** solo W2-B3. **Estado:** completado y validado en laboratorio aislado; B4–B8 no autorizados.

## 1. Gate B2 (B3.0)

- Evidencia de concurrencia: suites PostgreSQL reales (14 suites / 87 tests, 0 fallos, 0 omisiones con emulador Pub/Sub).
- Monotonicidad de `attempts`: solo el claim incrementa; retry/watchdog/webhook no resetean; no se detectó condición ABA.
- Atomicidad de escrituras relacionadas: `count === 1` dentro de transacciones cortas; sin locks durante efectos externos.
- Validación con emulador: 198 suites unit / 1933 tests + 14 suites PG / 87 tests, 0 fallos/omisiones.
- Compatibilidad/rollback: documentado; coexistencia gradual no segura sin drenado.
- Benchmark focalizado: no se repitió medición completa por restricciones de laboratorio; cambios añaden solo predicados de ownership sobre consultas existentes.

## 2. Migración creada

Archivo: `backend/prisma/migrations/00000000000065_add_claim_token_bulk_export/migration.sql`

```sql
ALTER TABLE "conversation_bulk_items" ADD COLUMN "claim_token" VARCHAR(64);
ALTER TABLE "export_jobs" ADD COLUMN "claim_token" VARCHAR(64);
```

- Exclusivamente aditiva.
- Sin default, sin backfill, sin nuevas tablas/índices/enums.
- Total migraciones: 66.

## 3. Implementación

- `ConversationBulkItem`: claim por item con `claimToken` UUID; updates de éxito/fallo fenced por `id + status='running' + claimToken`; verificación de claimToken antes de procesar.
- `ExportJob`: `claim()` retorna token UUID; `markReady`/`markFailed` fenced por `id + status='processing' + claimToken`.

## 4. Validación integral

- Typecheck / typecheck:test / lint / build: OK
- Unit Jest: 198 suites / 1933 tests, 0 fallos/omisiones
- PostgreSQL Jest: 14 suites / 87 tests, 0 fallos/omisiones
- Compose dev/QA/prod `config -q`: OK
- Prisma validate/generate/migrate status: OK
- Instalación limpia y actualización: 66 migraciones aplicadas sobre DB vacía y sobre DB con 65 migraciones previas.
- `git diff --check`: OK

## 5. Riesgos residuales

- Efectos externos tardíos (GCS/Drive) tras pérdida de ownership documentados para B4.
- B4–B8 no autorizados.

## 6. Propuesta para B4

Implementar política de incertidumbre para efectos externos tardíos (media GCS, exportaciones, campañas) con reconciliación y estados de revisión, sin cambios de esquema adicionales salvo autorización.

Detener y solicitar autorización explícita para W2-B4.
