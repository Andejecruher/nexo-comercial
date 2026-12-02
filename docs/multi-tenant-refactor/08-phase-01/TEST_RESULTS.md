# Pruebas de la línea base · Fase 01

Se reprodujeron las **207 pruebas de backend y 73 de frontend** de la Fase 00. Además, los **75 casos PostgreSQL existentes** pasaron entre la ejecución general y una ejecución específica con un emulador local. Son pruebas del commit base, no de la implementación SaaS.

| Comprobación | Referencia de Fase 00 | Resultado sobre `9ac8466` |
|---|---:|---|
| Backend, selección Jest | 207 en 18 suites | 207 en 18 suites |
| Frontend, selección Vitest | 73 en 6 archivos | 73 en 6 archivos |
| Integración PostgreSQL, Jest | Pendiente en la Fase 00 | 74 pasaron y 1 se omitió en 12 suites; el omitido pasó en una ejecución dirigida aparte |
| Prisma | Validación de esquema | Validación y generación superadas (5.22.0); 60 migraciones aplicadas por Prisma |
| Roles runtime, RLS y concurrencia multi-tenant | No aplicable al esquema anterior | No ejecutados: la implementación todavía no existe |
| Tipado, lint, builds y regresión posterior a cambios SaaS | Fuera de la selección auditada | No ejecutados en esta etapa; todavía no hay cambios a validar |

Las listas exactas para repetir Jest y Vitest están en [línea base de regresión](../06-testing/REGRESSION_BASELINE.md). Se usó Node 20.20.2 de las imágenes locales de desarrollo, en lugar del Node 24.22.3 de la auditoría. Se ejecutaron las pruebas desde una copia de solo lectura sin los `.env` del checkout. El entorno PostgreSQL reproducible está en [validación de migraciones](MIGRATION_VALIDATION.md).

## Caso de Pub/Sub

[La prueba de ingreso realtime](../../../backend/src/__tests__/postgres/realtime-ingress.postgres.test.ts) se omite sin `PUBSUB_EMULATOR_HOST`. La ejecución dirigida usó el emulador local en `127.0.0.1:8680`, el push handler y dos réplicas Socket.IO dentro del mismo espacio de red aislado, sin credenciales externas. Ejecutó solo ese caso; los otros 12 casos del archivo ya pasaron en la ejecución general.

Para repetirla, crear el directorio temporal del emulador **antes** de pasar `--data-dir`, aplicar primero las migraciones sobre una base vacía verificada y esperar a que el emulador escuche. Ejecutar Jest con `PUBSUB_EMULATOR_HOST=127.0.0.1:8680` y `-t 'delivers eager ingress through'`. Los intentos preparatorios fallaron por el directorio inexistente y, luego, por no haber creado las tablas en la base del caso dirigido; el caso pasó con ambos prerrequisitos satisfechos, sin cambiar pruebas ni código.

## Qué no demuestran estos resultados

Las pruebas comprueban compatibilidad con el esquema anterior, incluidos los invariantes de línea, los índices parciales y las regresiones seleccionadas de WhatsApp y campañas. No habilitan WhatsApp multi-tenant ni demuestran roles, permisos, RLS, aislamiento del pool o el flujo de contactos y etiquetas.

## Validación completa del candidato posterior

Ejecución offline sobre una copia del candidato `72680c2`, con PostgreSQL 16 en dos contenedores desechables y un emulador Pub/Sub. Las 60 migraciones legacy y el datamodel legacy no cambiaron. No se cambió ni eliminó ninguna prueba legacy; los casos SaaS que requieren base tienen un runner propio.

| Check ejecutado | Resultado observado |
|---|---|
| Prisma validate y generate · legacy y SaaS | Superados con Prisma 5.22.0. |
| `prisma migrate deploy` · destinos separados | 60 migraciones legacy y 4 SaaS aplicadas desde cero. Diff representable del modelo SaaS sin diferencias. |
| Backend `typecheck` y `typecheck:test` | Ambos superados. |
| Backend `lint` y `build` | 0 errores de lint y 14 advertencias; build superado. |
| Frontend `typecheck`, `lint`, `build` | Los tres superados. Build Next 16.2.3, 40/40 páginas estáticas y ruta dinámica `/saas`. |
| Backend `npm test` | 175 suites aprobadas, 1 omitida; 1.711 pruebas aprobadas y 2 omitidas. La referencia de Fase 00 era una selección de 207 en 18 suites; la ejecución completa la incluye. |
| Frontend `npm test` | 644 pruebas Vitest en 104 archivos y 4 comprobaciones estructurales, todas aprobadas. La referencia era una selección de 73 en 6 archivos. Se ejecutaron 3 pruebas de la funcionalidad SaaS. |
| Backend `npm run test:postgres` | 75/75 en 12 suites, incluido el caso Pub/Sub con emulador; comparación con los 75 casos aprobados de 1.1. |
| SQL SaaS | Catálogo y fixtures aplicados dos veces; pruebas `core.sql`, `runtime.sql`, `branding.sql` y `vertical.sql` superadas. |
| Backend `npm run test:saas` | 11/11 casos nuevos con credenciales runtime y pool de dos conexiones. Incluye búsqueda/conteo, rollback, cuotas y concurrencia. |
| Guardas de API, worker y relay legacy | Los tres entrypoints compilados rechazaron el perfil SaaS con `NEXO_RUNTIME_PROFILE=saas` como variable del proceso. |

El primer build frontend falló por un enlace temporal de dependencias fuera del reactor de Turbopack. El segundo ejecutó el mismo comando con la estructura pnpm real dentro de la imagen, sin cambiar el candidato, y pasó. Next omite su propio chequeo de tipos en esta configuración; se ejecutó el tipado por separado.

**Cobertura no ejecutada:** no se hizo una pasada manual de navegador ni pruebas con proveedores reales. Los 11 casos HTTP no cubren todavía las tres fallas confirmadas durante la [auditoría](SECURITY_VALIDATION.md); el estado final es NO-GO hasta corregirlas y volver a comprobar los casos afectados.

## Remediación acotada H1–H4 · 2026-12-02

Validación completa en Docker local sin red externa, con PostgreSQL 16 verificado vacío y credenciales sintéticas separadas. Los 14 checks automatizados finalizaron con código 0 sobre el candidato `3c1a00f`.

| Verificación | Línea base | Resultado de la ronda |
|---|---:|---|
| Backend unitario | 1.711 aprobadas, 2 omitidas | 1.711 aprobadas, 2 omitidas; 175 suites aprobadas y una omitida |
| Frontend Vitest | 644 aprobadas | 649 aprobadas en 105 archivos; 4 checks estructurales también aprobados |
| PostgreSQL legacy | 75 aprobadas | 75/75 en 12 suites, con Pub/Sub emulado |
| HTTP SaaS | 11 aprobadas | 19/19 en 2 suites, incluidos 8 casos de remediación |
| Prisma y migración | 60 legacy, 4 SaaS | validate y generación en ambos perfiles, 60 legacy y 5 SaaS aplicadas desde cero; diff SaaS limpio |
| SQL directo | RLS y aislamiento comprobados | Seeds repetidos; core, runtime, branding y vertical aprobados |
| Tipado, lint, builds | Ambos perfiles | Ambos tipados, lints y builds aprobados; backend conserva 14 advertencias y ningún error; las tres entradas legacy rechazan el perfil SaaS |

Las dos omisiones backend ya existían en la línea base. Se actualizaron las expectativas de invitación para exigir una identidad existente con evidencia, sin eliminar la cobertura de expiración, revocación y consumo único. Se añadieron [casos HTTP](../../../backend/src/__tests__/saas/security-remediation.postgres.test.ts) y [casos de cliente](../../../frontend/tests/shared/saas/session-remediation.test.ts). No se hizo una pasada manual de navegador ni se usaron servicios externos reales.

La prueba independiente de fallo del cliente no pertenece a esas 19 pruebas HTTP: con una respuesta 500 simulada, el primer logout falla correctamente, pero un segundo intento no contacta al servidor. Es un pendiente funcional, no una regresión resuelta. Véase el [informe de remediación](SECURITY_REMEDIATION_REPORT.md).

## Corrección residual de logout · Fase 01.4 · 2026-12-02

- **RED:** dos intentos con el primero fallido (500) solo generaban un POST. La revisión además encontró un caso de escritura denegada del marcador: el test observado en rojo recuperaba el listado de empresas tras reabrir.
- **GREEN:** 20 pruebas focalizadas en 4 archivos de frontend, incluidas 12 nuevas de cierre o interfaz. Cubren éxito, 500 y otras respuestas, desconexión, timeout, reintentos concurrentes, reapertura, escritura fallida, renovación tardía y pestañas/tenants. La prueba de reapertura después de escritura fallida comprueba que no se envía refresh y que el segundo POST efectivamente revoca el mismo ID. No se usó un navegador manual.
- La [prueba HTTP adicional](../../../backend/src/__tests__/saas/security-remediation.postgres.test.ts) verifica atributos de la cookie de revocación, su propósito y sesión exacta, dos confirmaciones idempotentes, rotación y otro inicio de sesión independiente. Las pruebas de los dos órdenes concurrentes anteriores permanecen.

Los 14 pasos del candidato final terminaron con código 0 en Docker local sin red externa. Se usaron dos PostgreSQL 16 verificados vacíos, credenciales sintéticas y Pub/Sub emulado en loopback.

| Verificación | Fase 01.3 | Fase 01.4 |
|---|---:|---:|
| Jest backend | 1.711 pasaron, 2 omitidas | 1.711 pasaron (175 suites), mismas 2 omisiones |
| Vitest frontend | 649 pasaron | 661 pasaron (107 archivos); 4 comprobaciones estructurales también pasaron |
| PostgreSQL legacy | 75 pasaron | 75 pasaron (12 suites), incluido Pub/Sub emulado |
| HTTP SaaS | 19 pasaron | 20 pasaron (2 suites) |

También pasaron `prisma validate`, generación de ambos clientes, 60 migraciones legacy y 5 SaaS desde cero y diff SaaS sin cambios. Pasaron los SQL de núcleo, runtime, branding y CRM; los runners comprobaron RLS con rol runtime, aislamiento del pool y rollback. Tipado, lint y ambos builds aprobados (backend: 14 advertencias preexistentes, 0 errores). API, worker y relay legacy compilados rechazaron el perfil SaaS.
