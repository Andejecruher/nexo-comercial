# Cierre de QA local SaaS — evidencia y decisión

**QA manual aprobado por el usuario** para el entorno Docker de `96505dd5ad9a29aab581e09dc9e7d22092035915`. Es una aprobación global: no se registraron resultados manuales individuales. La evidencia automatizada indicada a continuación es independiente. No autoriza Meta real, despliegues, campañas reales, agentes IA ni la Fase 05.

## Evidencia técnica

| Control | Resultado |
|---|---|
| Identidad del código | Entre `34cf91ec10c0325e421beeee143d37ccaedf446c` y `96505dd`, los cambios se limitan a Compose local, scripts, build dedicado y documentación. No hubo cambios en `backend/`, migraciones, Dockerfiles compartidos ni Compose legacy, QA o producción. |
| Backend y frontend | Evidencia previa reutilizada: backend 1.790 aprobadas y 2 omitidas; frontend 675 aprobadas; builds, tipado y lint pasados. No se repitieron esas suites generales. |
| Dos omisiones backend | `backend/src/__tests__/unit/realtime/websocket-gateway.adapter.fanout.test.ts` (casos de emisión a sala y broadcast al namespace, de instancia A a B). La suite se omite si falta `PUBSUB_EMULATOR_HOST`; necesita emulador y dos instancias Socket.IO locales, no PostgreSQL. El archivo no cambió respecto de `34cf91e`. Ambos casos pasaron en Docker con `127.0.0.1:8680`, sin credenciales cloud. Jest informó cierre forzado de un worker por recursos pendientes; exit 0. |
| Regresiones PostgreSQL | **PASS** en bases PostgreSQL 16 descartables y sin puertos publicados. Legacy: las 60 migraciones y la suite con Pub/Sub emulado. SaaS: 21 migraciones, las comprobaciones SQL `core`, `runtime`, `branding`, `vertical`, y **126/126 pruebas** (14 suites), incluido el caso de doble esquema. No se usó la base de QA para estas regresiones. |
| Matriz del receptor | 50/50 PASS en simulación del checkpoint anterior; no reejecutada como matriz. Los dos MEDIUM externos y los 24 casos reales de Meta siguen pendientes. |
| Revisión independiente original | Revisó los 16 archivos de `34cf91e..96505dd`: **cambios solicitados**. Una línea desactivada podía impedir el arranque del simulador completo. También recomendó documentar Compose ≥2.17 y la resolución de la imagen base local. No fue una aprobación. |
| Corrección del arranque | Se permite cualquier subconjunto de líneas activas, incluidas cero; las líneas ausentes no son resolubles. Se mantienen la lista cerrada de IDs, las restricciones de ámbito y el proveedor sin I/O. RED reprodujo el fallo; GREEN 11/11. El revisor independiente cerró el hallazgo **en código**; no emitió aprobación nativa. |
| Reinicio con Docker | **PASS** en un proyecto aislado, PostgreSQL con `tmpfs`, sin volúmenes persistentes ni puertos publicados. Con la primera línea Pro desactivada, el simulador recuperó su salud y la base expuso solo las otras dos líneas. Sin líneas activas, recuperó su salud y el directorio no devolvió filas. Esta prueba no recupera ni valida la preservación de los datos de QA. |

## Git, CI/CD y credenciales

- `main` local: `96505dd`; `origin/main` cacheado: `9cc3557`, con divergencia 10/1 respecto de `main`. No se incorporó el commit remoto. Un push normal no sería fast-forward. La etiqueta del receptor sigue apuntando a `34cf91e`.
- De las 14 rutas excluidas, se verificaron 12 byte por byte en `9f34d41` (también en `9cc3557`) y dos en el árbol local. No se restauró ni sobrescribió ninguna. Las referencias históricas `chore/remove-campaign-modules` (`ff4c1de`) y `refactor/database-baseline` (`b66584d`) ya no estaban en la caché; los commits aún existen en el clon. El endpoint público de GitHub devolvió 404 para ambas refs y 200 para el repositorio. No hay evidencia de quién las quitó o cuándo; no se reconstruyeron.
- Los workflows versionados en ambas puntas coinciden. Un push aceptado a `main` puede activar **Backend CI** y **Quality**, sujeto a sus filtros. No se encontró un workflow de despliegue activo en Git. La configuración de URLs públicas y Caddy de `origin/main` no ejecuta un deploy por sí misma. Integraciones externas, webhooks y reglas no versionadas no quedaron auditados: no puede garantizarse que un push carezca de efectos externos.
- Las credenciales de desarrollo se habían creado fuera del repositorio (`0600`, directorio `0700`), sin incorporarlas a los commits. Al retomar, el directorio temporal y el volumen `nexo-saas-local-postgres16` ya no estaban disponibles en el contexto Docker `default`. No se recreó la base de QA con el mismo nombre ni se rotaron credenciales. Para próximas sesiones, usar `$HOME/.nexo-saas-local/development.credentials` con permisos privados y guardar respaldo explícito de la base. Para recuperar esta sesión hacen falta el volumen o su copia y las credenciales correspondientes; una base nueva no recupera esos datos.

## Inventario preliminar de campañas WhatsApp

| Área | Legacy comercial y límite SaaS |
|---|---|
| Modelos, API y persistencia | `Campaign`, `CampaignRecipient` y `CampaignAttachment` en `backend/prisma/schema.prisma`: `campaigns`, `campaign_recipients`, `campaign_attachments`. `backend/src/routes/campaigns.routes.ts` expone alta, listado, detalle y adjuntos con RBAC; `services/campaigns/campaign.service.ts` usa Prisma directamente, sin repositorio de campañas separado. |
| Plantillas y destinatarios | `services/templates/` resuelve plantillas por WABA; valida estado y compatibilidad, y registra cambios. `CampaignWizard` admite contactos con consentimiento o CSV; el parser `frontend/lib/shared/campaign-csv.ts` prepara filas en el navegador y la API revalida teléfonos, duplicados, mapeos y consentimiento. El flujo de adjuntos legacy usa almacenamiento GCS. |
| Worker, estado y reintentos | `campaign-worker.service.ts`, `worker.ts` y `services/tasks/`: Cloud Tasks, polling y reconciliación por campaña. Alta de envío inmediato, no calendario configurable. Reintentos limitados con backoff para throttling; los envíos ambiguos quedan `uncertain`, sin reenvío ciego. Campaña `queued/running/completed/needs_review`; aceptación del envío no implica entrega. |
| Recibos, estadísticas e interfaz | Webhook legacy → `campaign-status.service.ts`; correlación por línea, teléfono y WAMID, estados tardíos protegidos. `campaign-message.service.ts` proyecta conversación, ticket, historial y realtime mediante repositorios compartidos. Detalle y listado paginados con contadores de estados. UI en `/admin/campanas` (wizard, listado, detalle y actualización manual). |
| Tenant, WABA y línea | El legado exige línea explícita, resuelve credenciales y WABA y vuelve a validar la línea al enviar. Sus tablas no tienen `tenant_id`; el RBAC de listado/detalle no equivale a aislamiento multitenant. SaaS tiene la cadena tenant→integración→WABA→línea, pero el módulo `whatsapp.campaigns` sigue no disponible, sin ejecución comercial SaaS. |
| Electoral | Los módulos retirados eran precampañas, metas e indicadores, catálogo electoral, estructuras, coordinadores/líderes y promovidos con OCR INE asociado. No se eliminaron las tres tablas de campañas comerciales. Referencia: `docs/database-refactor/DATABASE_AUDIT.md` y `DATABASE_CHANGELOG.md`. La permanencia de roles o utilidades OCR no reactiva los módulos retirados. |

## Decisión

- **NO-GO para push:** divergencia de `main`, efectos externos no auditados y sin autorización de publicación.
- **NO-GO para iniciar Fase 05, incluso simulada, sobre este cierre:** no se pudo confirmar la preservación del volumen con el QA manual. El inventario no implementa cambios de campañas.
- **Sin checkpoint final ni etiqueta `saas-local-integration-validated`** mientras no se recupere la base de QA o el usuario acepte por separado una base nueva y una nueva validación. La corrección y la documentación quedan en el worktree de integración, sin commit ni modificación de `main`. No mover etiquetas existentes.
