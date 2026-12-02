# Validación de migraciones · PostgreSQL 16

Se aplicaron **60 migraciones legacy** y **6 migraciones SaaS** desde cero, en dos clústeres Docker locales separados, con loopback y sin puertos publicados ni servicios reales. Antes de migrar se comprobó nombre del clúster, base, rol, versión, interfaz y ausencia de tablas de aplicación; la instancia SaaS usó el bootstrap de Fase 01 con credenciales sintéticas separadas.

| Perfil | Evidencia |
| --- | --- |
| Legacy | Prisma 5.22 validó, generó y aplicó el esquema. `migrate diff` conserva las 48 propuestas de cambio de defaults históricas: no se aplicaron. Las 60 migraciones y el esquema coinciden byte por byte con la etiqueta. |
| SaaS | Prisma 5.22 validó, generó y aplicó las seis migraciones en la base vacía. `migrate diff --exit-code` informó **No difference detected**. Los cuatro scripts heredados de núcleo, runtime, branding y CRM pasaron. |
| Upgrade incremental | La migración final se aplicó también sobre un checkpoint exacto de cinco migraciones ya poblado. Se verificaron seis migraciones registradas, tres enlaces de planes, cuatro grants de administración en los dos tenants existentes, cero líneas inventadas y mensajería bloqueada. |

Las cinco migraciones SaaS verificadas permanecen intactas. RLS, privilegios y funciones se comprueban además con SQL y pruebas; Prisma no representa todo ese catálogo. Ver [base de datos](DATABASE_CHANGES.md) y [resultados](TEST_RESULTS.md).
