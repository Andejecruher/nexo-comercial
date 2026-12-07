# Informe de implementación del candidato SaaS

**Veredicto NO_GO.** El candidato tiene un entorno de desarrollo SaaS y campañas simuladas. El primer arranque integral de Compose no quedó acreditado en Cloud y el inventario funcional legacy aún tiene flujos sin sustituto validado.

**Aceptación humana PENDING_HUMAN_ACCEPTANCE.** [Checklist](MANUAL_ACCEPTANCE_CHECKLIST.md)

## Arquitectura y cambios

El punto de entrada es `docker-compose.dev.yml`. El edge publica la interfaz en `127.0.0.1:3000` por defecto y dirige `/api/saas` al backend compartiendo origen con la interfaz. La API sirve autenticación, plataforma y operaciones SaaS de tenant y aloja los workers del simulador. PostgreSQL 16 y el emulador Pub/Sub quedan en la red interna. Los roles de runtime, worker, plataforma y migración usan conexiones al mismo esquema `saas`, con privilegios propios.

| Etapa | Resultado |
|---|---|
| 0. Preparación | Main verificado, worktree candidato aislado, herramientas disponibles y recursos sintéticos identificados. |
| 1. Datos y roles | Las 60 migraciones legacy y las 24 SaaS se aplicaron por separado. Las 21 SaaS previas permanecen intactas. Se ensayaron mapeo, rollback de ensayo, aplicación y repetición sin duplicados. El traslado de binarios externos y dominios pendientes sigue abierto. |
| 2. Compose y seeds | Compose canónico, roles, jobs, redes internas, healthchecks y cadena SaaS. La cadena SQL del candidato se repitió con dos ingresos nuevos la primera vez y cero la segunda. La instalación conjunta por imágenes quedó bloqueada por espacio en el builder Cloud. |
| 3. Paridad | Campañas, plantillas de texto, adjuntos locales, contactos/etiquetas/CSV de contactos, despacho, recibos y resultados. Los componentes avanzados de la plantilla legacy y los demás flujos del inventario requieren completar paridad. |
| 4. Make y validación | Los siete targets apuntan a SaaS. Las 126 pruebas SaaS con PostgreSQL y Pub/Sub, las pruebas de campaña y la navegación tienen evidencia propia. Los targets que requieren la imagen backend quedaron condicionados por el build. |
| 5. Corte candidato | La ruta raíz de desarrollo entra a `/saas`. Los historiales legacy y configuraciones de QA y producción se conservaron. La integración depende de las compuertas técnicas. |

Las migraciones aditivas crean `whatsapp_templates`, `whatsapp_campaigns`, `whatsapp_campaign_recipients`, `offline_transfer_records` y `whatsapp_campaign_media`. Agregan claves de empresa y línea, funciones de creación, programación y despacho y reglas RLS, y conectan la cola de campañas con mensajes, tickets, recibos y adjuntos de conversación. El catálogo conserva las campañas desactivadas fuera del perfil local sembrado.

Los componentes legacy restantes se conservan en sus archivos históricos. El runtime SaaS usa `@prisma/client` para ejecutar transacciones SQL calificadas por `saas`. La dependencia del cliente generado del monorepo permanece para compatibilidad de compilación. La UI de campañas reutiliza el parser CSV existente.

## Criterios individuales

| Requisito | Estado | Evidencia o brecha |
|---|---|---|
| Compose oficial `docker-compose.dev.yml` | PASS | Configuración y targets Make apuntan al proyecto SaaS. |
| Puerto de frontend predeterminado 3000 | PASS | Configuración efectiva del puerto en Compose. |
| Puerto configurable | PASS | Renderizado con `3900` y API `3901` en loopback. |
| SaaS como entrada principal | PASS | Redirección HTTP y recorrido Chromium de la composición nativa. |
| Una instancia PostgreSQL de aplicación | PASS | Topología oficial con un servicio PostgreSQL. |
| Una base de aplicación | PASS | Todas las conexiones de la app usan `nexo_phase01_saas_dev`. |
| `saas` como fuente de verdad | PASS | Prisma, repositorios SQL y catálogo activos en `saas`. |
| Backend sin runtime legacy independiente | PASS | Un solo servicio API y workers internos. Recorrido nativo sin API legacy. |
| 21 migraciones SaaS históricas intactas | PASS | Comparación Git contra `origin/main` y regla CI de inmutabilidad. |
| Nuevas migraciones reproducibles | PASS | Cadena limpia en PostgreSQL 16 y diffs de Prisma. |
| 60 migraciones legacy como referencia | PASS | Historial intacto y aplicado al origen sintético separado. |
| Legacy fuera de la instalación SaaS normal | PASS | Los jobs Make de datos seleccionan exclusivamente el schema SaaS. |
| Estrategia offline desde legacy | PASS | Runbook, manifiesto, lector read-only, huellas y ensayo. |
| Seeders SaaS reproducibles e idempotentes | PASS | Se comprobó la repetición de la cadena SQL y la deduplicación del ingreso. |
| `make dev-up-first` instala SaaS | BLOCKED | Build de imágenes detenido por ENOSPC del builder VFS. |
| `make dev-up` levanta instalación | BLOCKED | Usa la imagen backend del primer arranque para comprobar Prisma. |
| `make dev-down` conserva datos | PASS | Se usó el contrato Compose `down` con el volumen etiquetado conservado. |
| `make dev-db-seed` funciona en SaaS | BLOCKED | Falta comprobar el target completo con las imágenes. La cadena SQL se ejecutó aparte. |
| `make dev-db-migrate` funciona en SaaS | BLOCKED | Falta comprobar la ejecución dentro de la imagen. Prisma se ejecutó directamente con PostgreSQL. |
| `make dev-logs` funciona | PASS | Logs del PostgreSQL del proyecto. |
| `make dev-status` funciona | PASS | Estado y salud del PostgreSQL del proyecto. |
| Funcionalidades SaaS previas operativas | PASS | Suite SaaS completa con PostgreSQL y Pub/Sub. |
| Funcionalidades legacy vigentes portadas | FAIL | IA, departamentos, exportaciones, notificaciones, bulk de operador, barrios, recuperación de cuenta y paridad detallada de atención/indicadores quedan abiertos. |
| Campañas WhatsApp con simuladores | PASS | Prueba HTTP de campaña y recorrido de UI en Chromium. Contrato de plantillas legacy avanzado pendiente. |
| Campaña electoral ausente en SaaS | PASS | La entrada y el router SaaS carecen de ese módulo. |
| Sin credenciales reales requeridas | PASS | Archivo sintético generado y adaptadores locales. |
| Sin envío real de WhatsApp | PASS | El worker de desarrollo solo inicializa proveedor en modo simulación. |
| Aislamiento multi-tenant | PASS | Negativos de campaña y RLS en el entorno de prueba. Las pruebas de paridad no cubren módulos pendientes. |
| RLS con roles runtime reales | PASS | PostgreSQL 16 con `nexo_runtime` y `nexo_worker` sin bypass. |
| Sin bypass de seguridad introducido | PASS | RLS forzada, funciones con `search_path`, grants por rol y autenticación revalidada. |
| Ausencia de hallazgos altos o críticos abiertos | FAIL | Auditoría final con cero avisos críticos y 28 altos heredados. Revisión de egress y arranque completo pendiente. |
| Suites existentes aplicables satisfactorias | PASS | 1,792 pruebas backend, 126 SaaS, 75 legacy PostgreSQL y 675 frontend. Validación de imágenes en su compuerta propia. |
| Cobertura de los cambios nuevos | PASS | Prueba HTTP con DB, smoke Chromium y ensayo de traslado. |
| Typecheck | PASS | Backend y frontend. |
| Lint | PASS | Backend y frontend. Advertencias preexistentes registradas en evidencia. |
| Builds | PASS | Builds backend y frontend con pnpm. Builds Docker evaluados por separado. |
| Documentación coincide con el estado | PASS | Runbook, evidencia, revisión y plan de aceptación. |
| QA persistente fuera de cambios | PASS | Sin uso de su instancia, sus credenciales o su composición. |
| Producción fuera de cambios | PASS | Sin uso de infraestructura, datos o despliegues. |
| Procedimiento de reversión | PASS | [Reversión](ROLLBACK_PLAN.md) y [runbook](MIGRATION_RUNBOOK.md). |
| Checklist de aceptación humana | PASS | [Checklist](MANUAL_ACCEPTANCE_CHECKLIST.md), todavía sin aprobación humana. |
| Cambios preparados para integración por PR | FAIL | Hay una rama, un diff y una descripción de PR. La paridad y las compuertas impiden promover el candidato. |

[Registro](EXECUTION_LOG.md) · [Pruebas](TEST_EVIDENCE.md) · [Seguridad](SECURITY_REVIEW.md) · [Runbook](MIGRATION_RUNBOOK.md)
