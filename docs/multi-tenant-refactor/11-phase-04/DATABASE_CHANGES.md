# Base de datos SaaS · Migraciones 07–16

| Migración | Superficie |
| --- | --- |
| 07 · Inbox | Controles por integración, Inbox y validación de propiedad/plan. |
| 08 · Batching | Ventanas, elementos, generación, claims y cancelación por línea. |
| 09 · Conversación | Confirmación protegida por token; procedencia de contactos e invalidaciones persistidas. |
| 10 · Envío | Outbox humana, destinatario persistido, roles efectivos, resultados y backoff. |
| 11 · Recibos y multimedia | Reconciliación acotada por línea, jobs de archivo y grants explícitos de descarga. |
| 12 · Tiempo real | Lectura autorizada y locks durante el encolado local. |
| 13 · Atención | Asignación, transferencia, revalidación de permisos y marcas de lectura. |
| 14 · Recuperación de despacho | Resultado terminal distinto para agotamiento; conservación de estados históricos. |
| 15 · Lotes e historial | Plazos por generación, reapertura por recontacto y posición privada para lecturas. |
| 16 · Bandeja de línea | Revisión transaccional con RLS y lectura autenticada del estado de despacho por página. |

Las nuevas tablas usan RLS habilitada y forzada. Las claves compuestas aíslan relaciones compartidas. El runtime y el worker no obtienen escritura genérica en tablas de historia; las rutinas autorizadas fijan el search path. No se alteran los archivos de migraciones validados. El [esquema Prisma](../../../backend/prisma/saas/schema.prisma) describe tablas y relaciones; políticas, checks, índices parciales y triggers se administran con las migraciones SQL.
