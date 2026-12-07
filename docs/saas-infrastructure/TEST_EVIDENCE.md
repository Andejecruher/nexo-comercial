# Evidencia técnica

La rama candidata deriva de `origin/main@ba785aa297eafdd109716d465e833a3a084df2ff`. Los ensayos usaron datos sintéticos. Se distinguen abajo las pruebas nativas y las pruebas Docker.

## Datos y roles

| Comando o ensayo | Resultado |
|---|---|
| `prisma validate` y `prisma generate` para `prisma/schema.prisma` y `prisma/saas/schema.prisma` | Ambos esquemas validados y ambos clientes generados con Prisma 5.22.0. |
| `prisma migrate deploy` con el schema legacy | 60 migraciones aplicadas en la base sintética de origen. |
| `prisma migrate deploy` con el schema SaaS | 24 migraciones aplicadas en PostgreSQL 16.16 en limpio. Segunda ejecución con cero migraciones pendientes. |
| `prisma migrate diff --from-schema-datasource prisma/saas/schema.prisma --to-schema-datamodel prisma/saas/schema.prisma --exit-code` | Sin diferencias de Prisma. Las políticas, grants y CHECKs también se revisaron en los SQL. |
| `node deploy/saas-dev/transfer-legacy.cjs --dry-run manifiesto.json` | Siete registros transferibles y dos recursos vinculados. Cero rechazos. Transacción revertida. |
| `node deploy/saas-dev/transfer-legacy.cjs --apply manifiesto.json` | Siete filas transferidas y dos recursos vinculados, total nueve entradas en la bitácora. Reejecución omitió las nueve por coincidencia y no duplicó filas. Un origen sintético ampliado con datos sin mapeo rechazó 82 filas, omitió las nueve reconocidas y revirtió el lote. |
| Seeders en el orden Compose con `psql -X -v ON_ERROR_STOP=1` | Cadena limpia y doble corrida. El puerto de worker admitió dos eventos sintéticos en la primera ejecución y cero en la segunda. Otra pasada verificó que el seed no reactivó el módulo deshabilitado por el operador. |
| `node --test deploy/saas-dev/smoke-campaigns.cjs` con el perfil simulado y PostgreSQL | 1 prueba compuesta superada. Sin contexto, `nexo_runtime` consultó cero campañas. El flujo autorizó creación, idempotencia, edición, adjunto, programación, pausa, reanudación, proyección, recibo duplicado y cancelación tras logout. Se rechazaron cambio de empresa, recurso de otro tenant y adjunto inválido. |
| Catálogo de roles y extensiones | `nexo_runtime` y `nexo_worker` sin superusuario ni `BYPASSRLS`. `pgcrypto` en `public` del origen y `saas` del destino. |

## Suites y navegador

| Comando | Resultado observado |
|---|---|
| `PUBSUB_EMULATOR_HOST=127.0.0.1:8680 pnpm --dir backend test` | 186 suites y 1,792 pruebas satisfactorias con el emulador oficial Pub/Sub 0.8.38. |
| `pnpm --dir backend test:postgres` | 12 suites satisfactorias. 75 pruebas aprobadas en la repetición con el emulador oficial. La pasada previa registró 74 aprobadas y una omitida por falta de emulador. |
| `PUBSUB_EMULATOR_HOST=127.0.0.1:8680 pnpm --dir backend test:saas --testTimeout=20000` | 14 suites y 126 pruebas satisfactorias, sin omisiones. PostgreSQL real y logins separados para runtime, worker, plataforma, migración y recepción. |
| `pnpm --dir frontend exec vitest run --maxWorkers=2 --minWorkers=1` | 110 archivos y 675 pruebas satisfactorias. Se acotaron los workers por los errores ENOSPC de ejecución predeterminada. |
| Pruebas estructurales del frontend con `test:structure` | Cuatro pruebas de rutas y límites de código aprobadas. |
| Chromium headless con `smoke-browser.cjs` y apps nativas detrás del edge | Un flujo aprobado. Raíz → SaaS, login, formulario y guardado de borrador, cambio de empresa sin datos residuales y logout. El puerto de ensayo fue 3100. |
| `pnpm --dir backend typecheck`, `pnpm --dir frontend typecheck`, `pnpm lint` | Typechecks y lint terminaron sin errores. El backend registró 14 advertencias preexistentes. |
| `pnpm --dir backend build`, `pnpm --dir frontend build` | Ambos builds nativos terminaron también con el lockfile actualizado. |
| `sh deploy/saas-local/test-bootstrap.sh` y `node --test deploy/saas-local/test-simulation.cjs deploy/saas-local/test-recovery-docs.cjs` | Controles históricos de bootstrap, simulación y recuperación ejecutados. |

La pasada SaaS inicial falló al anunciar campañas en el perfil de solo recepción y al preparar el emulador. El catálogo se corrigió y la pasada de 126 pruebas usó el emulador oficial, con todas las variables de test. Con el lockfile final, una corrida concurrente agotó el plazo de preparación de fixtures y otra encontró datos repetidos de un ensayo anterior. Se reconstruyeron ambas bases de regresión y la corrida final pasó las 126 pruebas. La primera prueba de legado se ejecutó sobre una fuente ya sembrada y falló en tres expectativas de conversación canónica. La misma suite pasó sobre su base limpia de regresión. Ninguna aserción de esas suites se cambió.

## Infraestructura

| Comando | Resultado observado |
|---|---|
| `make dev-up-first` | BLOCKED. La imagen PostgreSQL se construyó. VFS agotó espacio en la instalación de paquetes de frontend y backend, incluso tras agrupar capas de PostgreSQL, usar imágenes de desarrollo más pequeñas y liberar caché del ensayo. |
| `make dev-up` | BLOCKED por las imágenes de aplicación. Se comprobó que el preflight final detiene el arranque si falta una imagen local. |
| `make dev-down` | PASS. Se retiraron los contenedores y la red del proyecto. El volumen conservó la etiqueta del proyecto. Después de reiniciar PostgreSQL se contaron las mismas nueve filas de bitácora. |
| `make dev-db-seed` | BLOCKED por la imagen backend que comprueba Prisma. La cadena equivalente en PostgreSQL se ejecutó por separado. |
| `make dev-db-migrate` | BLOCKED en el build de imagen. Prisma completó ambas corridas fuera de la imagen. |
| `make dev-logs SERVICE=postgres` | PASS. Mostró los logs de PostgreSQL del proyecto. |
| `make dev-status` | PASS. Informó PostgreSQL saludable. |
| `make smoke` y `docker compose config` | PASS de sintaxis y configuración. Se comprobó la publicación loopback y se renderizaron los puertos personalizados 3900 y 3901. |

El arranque conjunto, puerto publicado atendido por Compose, HMR completo, prueba de red externa y persistencia con los runtimes levantados quedan pendientes. Se mantuvieron los volúmenes anteriores y el nuevo volumen de prueba.

## Dependencias

`pnpm audit --prod --json` del lockfile inicial registró 7 avisos críticos y 58 altos. Tras actualizar Next, Express, Zod, PostCSS, Sharp y el árbol de transporte HTTP/WebSocket, la misma revisión registró **0 críticos y 28 altos**. Quedan avisos de dependencias heredadas y transitivas. Su resolución completa sigue siendo una condición de integración.
