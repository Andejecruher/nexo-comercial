# W4_POLLING_VALIDATION.md — Validación W4.2

**Estado:** W4.2 ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af` · **Migraciones:** 68.

## 1. Cambios de código
No se modificó código funcional ni configuración de intervalos. No se añadieron pruebas nuevas (W4.2-J aplica a cambios de frecuencia; ninguno se implementó). Se reutiliza la evidencia válida de W4.1/W4.0/W3.5.

## 2. Validaciones ejecutadas
| Comprobación | Resultado |
|---|---|
| Prisma validate | OK |
| Prisma generate | OK |
| Prisma migrate status (lab) | 68 migraciones, up to date |
| Backend typecheck | OK |
| Typecheck tests | OK |
| Lint | 0 errores, 1 warning preexistente |
| Build | OK |
| Compose config dev/QA/prod | OK |
| git diff --check | OK |

## 3. Laboratorio
Contenedor `nexo-w42-lab-pg` (postgres:16, puerto 25442), 68 migraciones, `pg_stat_statements` solo en lab. Retirado al cierre. Stack habitual no modificado.

## 4. Garantías preservadas
Sin cambios de código; garantías W2/W3/W4.1 idénticas. Fencing, leases, ownership, incertidumbre, aislamiento, cuota WhatsApp intactos.

## 5. Limitaciones
- No se ejecutaron experimentos de intervalos con medición real (sin cambios de default; candidatos presentados para autorización).
- No se ejecutó validación real en GCP ni con proveedores reales.
- Los beneficios de intervalos candidatos no se contabilizan como entregados.