# W4_SQL_VALIDATION.md — Validación W4.1

**Estado:** W4.1 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.

## 1. Cambios de código

No se modificó código funcional en W4.1. Por tanto:
- No se añadieron pruebas nuevas (W4.1-H aplica a consultas modificadas; ninguna lo fue).
- Se reutiliza la evidencia válida de W4.0/W3.5.

## 2. Validaciones ejecutadas

| Comprobación | Comando | Resultado |
|---|---|---|
| Prisma validate | `pnpm --dir backend prisma validate` | OK (sin cambios de schema) |
| Prisma generate | `pnpm --dir backend prisma:generate` | OK |
| Prisma migrate status (lab) | `prisma migrate status` sobre `nexo_w41_bench` | 68 migraciones, schema up to date |
| Backend typecheck | `pnpm --dir backend typecheck` | OK |
| Typecheck tests | `pnpm --dir backend typecheck:test` | OK |
| Lint | `pnpm --dir backend lint` | 0 errores (1 warning preexistente) |
| Build | `pnpm --dir backend build` | OK |
| Unit backend | `pnpm --dir backend test` | 204 suites / 1.992 tests (sin cambios) |
| PostgreSQL | `pnpm --dir backend test:postgres` | requiere `DATABASE_URL` a PG; suites existentes sin modificación |
| Compose config dev/QA/prod | `docker compose config -q` | OK (sin cambios de infraestructura) |
| git diff --check | `git diff --check` | OK |

## 3. Laboratorio

- Contenedor `nexo-w41-lab-pg` (postgres:16, puerto 25441) creado y destruido.
- 68 migraciones aplicadas y verificadas.
- `pg_stat_statements` habilitado solo en el laboratorio.
- Índices experimentales (6) creados y eliminados con `CREATE/DROP INDEX CONCURRENTLY`.
- Stack habitual (`nexo-comercial-dev-*`) no modificado.

## 4. Garantías preservadas

Sin cambios de código, las garantías W2/W3 (fencing, claims, leases, ALS, Prisma fail-closed, incertidumbre, admission control, shutdown, cuota WhatsApp, adaptadores por ID, reconciliación, aislamiento multi-tenant) permanecen idénticas a W4.0.

## 5. Limitaciones de medición

- El benchmark antes/después de SQL/min no se repitió en W4.1 porque no hubo cambios funcionales ni índices aplicados al repositorio. La línea base W4.0 sigue vigente.
- Los experimentos de índices se midieron sobre 10.000 filas (no 100.000) por tiempo; los planes son representativos del patrón pero no cuantifican throughput de producción.
- No se ejecutó validación real en GCP ni con proveedores reales.
- Los beneficios de los índices candidatos no se contabilizan como entregados hasta su autorización e incorporación.
