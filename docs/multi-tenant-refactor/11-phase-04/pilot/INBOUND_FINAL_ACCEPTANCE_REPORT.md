# 04.4-B.1-R · Aceptación final del receptor

**GO técnico exclusivamente en simulación · NO-GO para solicitar recepción real.** Matriz dry: **50 PASS**, sin fallos, bloqueos, omisiones ni casos no aplicables. Los **24 casos reales permanecen NOT RUN**.

## Casos ejecutados · 2026-12-05

PostgreSQL 16 desechable con `--network none` y sin puertos publicados; el contenedor de pruebas compartió solo ese namespace. Se usaron fuentes de solo lectura, imágenes en caché, las migraciones existentes y exclusivamente credenciales sintéticas. No se habilitó send ni media. Archivo de pruebas: [`whatsapp-receive-only.postgres.test.ts`](../../../../backend/src/__tests__/saas/whatsapp-receive-only.postgres.test.ts); SHA-256 `2fccf285bf1763f78ccbf4e4b1df16bf8509d97411fa3166b74335a0204d841f`, cotejado con el snapshot del job 4.

### #20: commit incierto · PASS

Los POST firmados atraviesan el gateway y el puerto real de admisión receive-only con `nexo_receive` y pool de una conexión. El decorador de prueba inyecta una única falla en la transacción de admisión, no en la de directorio. Un cliente migrador independiente observa el estado durable sin intervenir en el request.

| Inyección | Respuesta y señal | Filas durables antes del reintento |
| --- | --- | ---: |
| Rechazo antes de entrar al callback de admisión | `503 {"error":"inbox_unavailable"}`; sin señal | 0 |
| Excepción después de mutar, antes de confirmar la transacción | Mismo `503`; sin señal; rollback comprobado por el observador | 0 |
| Commit real confirmado a Prisma; el decorador descarta la confirmación para el gateway | Mismo `503`; sin señal; el gateway no sabe si se confirmó | 1 |

En los tres escenarios, la conexión volvió a aceptar consultas, el reintento autenticado y su replay devolvieron `204`, quedó un solo evento y se proyectó un solo mensaje. Cero envíos, intentos, mensajes salientes y trabajos de media; sin `fetch` ni constructor del proveedor. No se simuló una pérdida de paquetes en el protocolo PostgreSQL: el fallo se inyectó en la frontera del driver después de un commit real.

### #30: invocación directa del worker de despacho · PASS

Se invocó `createSimulatedWhatsAppSendRunner(...).tick(jobId)` con la conexión real `nexo_receive`, sin token y con un adaptador de prueba que habría fallado si se llamaba. El trabajo sintético se creó con el fixture existente en otro tenant sin designación: el piloto designado no admite trabajo saliente previo. El trabajo estaba en `queued`, disponible, sin lease ni intentos. `send` y `media` se mantuvieron en `false` en ambos ámbitos.

PostgreSQL rechazó la llamada efectiva a `claim_simulated_whatsapp_send` con `42501`, antes del cuerpo de la función. No se llamó al adaptador ni a `fetch`; la fila completa y los gates no cambiaron, no hubo claim, reserva de cuota, nuevos trabajos ni cambio de identidad/rol. Después del rechazo, un POST firmado en el piloto designado devolvió `204` y se proyectó un mensaje. No se llegaron a ejecutar ni `begin` ni `finish`; no se probó el despacho de un trabajo con send habilitado. Las pruebas de conexión están limitadas al namespace aislado y a la instrumentación del adaptador y `fetch`, no a un host futuro.

## Validaciones ejecutadas y reutilizadas

- **Nuevas:** job 4, exit 0: 6/6 PostgreSQL (tres variantes de #20, #30 y dos regresiones vecinas), 6/6 de composición, `typecheck:test` y ESLint del archivo. Las otras 34 de ese archivo quedaron fuera por el filtro, no son omisiones de los casos solicitados. El ensayo job 3 pasó las pruebas y tipado pero salió 1 porque su copia temporal omitió `eslint.config.mjs`; el job 4 incluyó esa configuración sin tocar el repositorio.
- **Reutilizadas:** 1.792/1.792 backend, 675/675 frontend, 122/122 SaaS, 75/75 legacy PostgreSQL, 4/4 estructurales, 61/61 upgrade poblado (casos repetidos, no adicionales), 10/10 TAP de infraestructura, Prisma, tipado, lint y ambos builds. No se repitieron las suites globales: los 62 hashes de entrada coincidieron antes de escribir y el único cambio bajo `backend/` en esta ronda es el test focalizado. Las 14 advertencias heredadas pertenecen al lint previo de todo el backend; el lint focal final pasó.

## Identidad y alcance de los cambios

- Entrada: los 62 hashes, su conjunto exacto y el digest `c0e289378a641286296fd55c31145953162256fd73115ee5109fd427ea8433d2` coincidieron. La identidad histórica anterior ausente no se presume a partir de esa verificación.
- Base: `feature/whatsapp-controlled-pilot`, HEAD/tag `saas-phase-04-pilot-ready` en `23747b93cedb18585495b20d84c5bacd2fe17c3d`. Índice vacío; migraciones 00–20, despliegue y `frontend/tsconfig.tsbuildinfo` conservados. No se creó ningún commit o tag ni se hizo push.
- Candidato enviado a revisión: 63 rutas, manifiesto `1e692db7308affb9903bbbfc04f36b6e062ec896b8bd53716f3485a5d4ea742b`. La conciliación documental del dictamen es posterior a ese snapshot; no cambia el candidato ejecutable.

## Archivos de esta ronda

- Prueba PostgreSQL focalizada `backend/src/__tests__/saas/whatsapp-receive-only.postgres.test.ts` (único cambio bajo `backend/`).
- Cinco documentos existentes del piloto: `INBOUND_ACCEPTANCE_MATRIX.md`, `INBOUND_ACCEPTANCE_REPORT.md`, `INBOUND_GATEWAY_SECURITY_REVIEW.md`, `LOCAL_WORKTREE_INVENTORY.md` y `RECEIVE_ONLY_READINESS_REPORT.md`.
- Este informe y `odd/tasks/nexo-whatsapp-phase-04-4-b-1-r.md` son nuevos. No hubo cambios funcionales, nuevas migraciones ni cambios de dependencias o de despliegue. El [inventario](LOCAL_WORKTREE_INVENTORY.md) conserva el manifiesto de revisión y distingue las escrituras documentales posteriores.

## Dictamen y decisiones

La [revisión independiente de solo lectura](INBOUND_GATEWAY_SECURITY_REVIEW.md#dictamen-independiente-final--fase-044-b1-r) emitió **GO técnico en simulación** y **NO-GO real**, sin HIGH/CRITICAL pendientes. Dos MEDIUM aplican al entorno futuro: auditar el catálogo efectivo completo y verificar o excluir coexistencia de `nexo_worker` de simulación antes de certificar el aislamiento de cola. El LOW documental se cerró conciliando #20 y #30. Los dos ejemplos de entorno quedaron íntegros pero sin inspeccionar; la barrera de lectura se respetó. No se usaron para ejecutar el laboratorio ni se avalan sus contenidos. La [matriz](INBOUND_ACCEPTANCE_MATRIX.md) mantiene los 50 IDs originales. La revisión nativa anterior se detuvo por presupuesto de contexto y esta ronda no generó un recibo nativo.

**Solicitar recepción real: NO-GO.** Los 24 casos de Meta real siguen sin ejecutar. El laboratorio no acredita DNS, TLS público, proxy, egreso, redacción, roles o suspensión del entorno concreto. No hubo acceso a Meta, callbacks, producción, IA, campañas ni activación de otra fase.
