# Seeding local: perfiles, autorización y recuperación

El único punto de entrada es `backend/prisma/seed/index.ts`. Aplicá primero las migraciones.
`db:seed:all` instala `core → demo → scenarios`; se puede repetir sin volver a publicar, activar
cuentas existentes, normalizar saldos ni reemplazar las contraseñas.

Para el entorno local completo usá el asistente de la raíz: `pnpm saas:doctor` valida requisitos
sin imprimir valores y `pnpm saas:setup` ejecuta migraciones, seeding y verificación, y muestra las
URLs y cuentas sintéticas. El asistente toma las claves de `.env.saas-dev` con los nombres
`NEXO_SEED_*` o, si no existen, los históricos `NEXO_LOCAL_FIXTURE_*`; nunca las imprime ni las
reescribe.

| Comando (`corepack pnpm --dir backend run …`) | Función |
| --- | --- |
| `db:seed:core` | RBAC global establecido, catálogo de permisos, ruteo y geografía base. Los catálogos cerrados de operaciones de proveedor se instalan por migraciones. |
| `db:seed:demo` | Plataformas y planes de prueba, Alfa/Beta operativas, workspace, inventario y escaparates. Requiere `core`. |
| `db:seed:scenarios` | Gamma vencida, Delta suspendida y checkout rechazado. Requiere `core`. Los casos de RBAC y del usuario dual están en Alfa/Beta. |
| `db:seed:all` | Los tres perfiles de escritura, en orden. No aplica migraciones. |
| `db:seed:verify` | Verificación de solo lectura; exit `1` ante inconsistencias, incluyendo cambios que invaliden el escenario de referencia. |
| `db:seed:status` | Estado parcial o completo, slugs, suscripciones y conteos; solo lectura. |
| `db:seed:test` | Comprueba el aislamiento del destino de pruebas. No instala demo: los datos de cada test se crean dentro de su suite Jest. |

El comando oficial sigue disponible: desde `backend`, `corepack pnpm exec prisma db seed -- all`.
Sin argumento usa `core`; los argumentos desconocidos fallan. `prisma:seed`, `prisma:seed:core` y
`prisma:seed:all` son aliases compatibles. `prisma:seed:dev` y `prisma:seed:ai` se retiraron del
flujo ejecutable.

## Autorizar un destino

- `NODE_ENV=development` o `test`; PostgreSQL por `127.0.0.1` o `::1`, sin parámetros en la URL.
- Nombre exacto `nexo_saas_local` o `nexo_seed_*`, igual a `NEXO_SEED_DATABASE`; el propietario
  de la base debe colocar `COMMENT ON DATABASE … IS 'nexo:seed:local:v1'` en ese destino.
- Para el catálogo global activá `NEXO_SEED_ALLOW_CORE=1`. Para datos sintéticos activá
  `NEXO_SEED_ALLOW_DEMO=1` y mantené mensajería saliente, IA, workflows y efectos externos deshabilitados.
- El perfil `test` exige `NODE_ENV=test` y `nexo_seed_*`. El runner estándar de Jest sigue
  creando y migrando sus propias bases desechables; no depende de `db:seed:all`.
- Un túnel no convierte una base remota en destino local. No marques bases compartidas.
  El seeder de Compose entra al namespace de red del PostgreSQL dedicado y comparte el volumen
  de imágenes con la API. El bootstrap de producción queda fuera de este procedimiento.

## Preservación y recuperación

Un advisory lock de PostgreSQL serializa las escrituras del seeder; los agregados confirman por
separado. Si un módulo falla, corregí el destino o la configuración mostrada en el log y repetí el
mismo comando. El inventario retoma por clave de movimiento y utiliza `InventoryService`, con
las reglas del dominio para stock, locks y auditoría. Las imágenes pasan por el procesador de
catálogo y el adaptador local; su objeto determinista puede recuperarse si se interrumpe el proceso
entre escribir el archivo y crear la fila. Un archivo que no coincida con el fixture falla sin
sobrescribirse.

Los tenants, identidades, miembros y roles nuevos tienen claves del dataset Phase 7.2. Si el slug
original está ocupado, el nuevo tenant usa `-local`; si ambos están ocupados, aborta. Las bases
previas conservan la Beta vencida, sus cuentas, sus overrides de capabilities y todo otro cambio
manual. El nuevo fixture usa `*.demo.example.test`. El SUPER_ADMIN definido en configuración
se crea con el mecanismo de hash de autenticación o se reutiliza si ya tiene exactamente ese rol
asignado; una cuenta ordinaria con ese correo no se promociona.

Las fechas históricas usan una referencia fija. La vigencia inicial se calcula al crear la
suscripción desde el reloj local (`NEXO_SEED_REFERENCE_DATE=YYYY-MM-DD` permite fijarlo). El
replay no extiende suscripciones vencidas: usá una renovación explícita en el flujo de simulación
o una nueva base local dedicada para recuperar el estado inicial de los ejemplos.

Las líneas y plantillas demo son metadatos locales, no configuraciones integradas. El lector de
plantillas de la aplicación requiere una línea activa y Meta; el dataset no falsifica ese contrato
ni incluye un adaptador de proveedor. No se fabrican entregas, aprobaciones de Meta ni órdenes
pendientes de envío. La reconciliación comercial sí genera la invalidación interna de autorización
habitual de Phase 7.1.
