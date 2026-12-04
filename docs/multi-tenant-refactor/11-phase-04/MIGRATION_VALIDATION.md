# Validación de migraciones

La validación se ejecutó en PostgreSQL 16 descartable y sin puertos publicados. Prisma 5.22.0 usó cuentas de migración separadas de las de runtime y worker.

| Control | Resultado |
| --- | --- |
| Creación desde cero | 60 migraciones legacy y 14 SaaS aplicadas en bases distintas. |
| Upgrade poblado | Se desplegaron las 7 migraciones de Fase 03, se cargaron el catálogo y los fixtures, y se aplicaron las 7 adiciones de Fase 04. |
| Modelos y clientes | Ambos esquemas válidos y clientes generados. `prisma migrate diff --exit-code` no detectó diferencias entre el esquema SaaS y PostgreSQL. |
| Catálogo y privilegios | Las 18 tablas inspeccionadas tenían RLS habilitada y forzada; el worker no tenía escrituras directas. |
| Historial | Sin cambios en las 60 migraciones legacy ni en las 7 migraciones SaaS del checkpoint. |

La inspección previa detectó cardinalidades inferidas que Prisma no aceptaba. La versión validada preserva los modelos anteriores y representa las relaciones nuevas sin agregar índices redundantes ni cambiar el SQL aplicado.

## Fase 04.1

| Control | Evidencia observada |
| --- | --- |
| Instalación nueva | 17 migraciones SaaS; las 60 legacy siguen separadas. |
| Upgrade desde Fase 03 | 7 migraciones del checkpoint, catálogo y fixtures, y luego las 10 adiciones de Fases 04 y 04.1. `prisma migrate diff` sin diferencias. |
| Upgrade desde Fase 04 poblada | Los 27 gates conservan 3.000/30.000 ms; las huellas del historial de lotes, Inbox y Outbox son idénticas antes y después. `prisma migrate diff` sin diferencias. |
| Privilegios | RLS habilitada y forzada en la revisión de línea. Runtime sin contexto ve cero conversaciones; no puede consultar directamente la revisión, el Outbox ni el orden privado de los mensajes. El worker no puede modificar directamente el Outbox. |
| Historial | Las 60 migraciones legacy y las 14 SaaS preexistentes conservan sus bytes. Solo se agregan migraciones 14–16. |
