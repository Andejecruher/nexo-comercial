# Resultados de validación · Fase 02

**Las verificaciones utilizaron un candidato construido a partir de `saas-phase-01-validated-v2` con sólo los cambios de Fase 02**, imágenes locales, dos PostgreSQL 16 vacíos y el emulador Pub/Sub. Los diez cambios ajenos no entraron al candidato. No se usaron credenciales o servicios reales.

| Verificación | Checkpoint Fase 01 | Fase 02 |
| --- | --- | --- |
| Prisma validate y generate | Ambos perfiles | Ambos perfiles, Prisma 5.22. |
| Migraciones vacías | 60 legacy, 5 SaaS | 60 legacy, 6 SaaS; upgrade poblado también aprobado. |
| Backend Jest | 1711, 2 omisiones | 1730 aprobadas, las mismas 2 omisiones. |
| PostgreSQL legacy | 75 | 75 aprobadas en 12 suites, incluido Pub/Sub emulado. |
| HTTP SaaS | 20 | 22 aprobadas en 3 suites, incluidas las 20 heredadas. |
| SQL SaaS | Núcleo, runtime, branding, CRM | Los cuatro scripts heredados aprobados. |
| Frontend Vitest y estructura | 661 y 4 | 663 pruebas en 108 archivos y 4 controles estructurales, sin omisiones. |
| Tipado, lint y build frontend | Aprobados | Aprobados en el candidato final con la ruta dinámica `/saas`. |
| Tipado, lint y build backend | Aprobados, 14 advertencias de lint | Aprobados, incluidas las pruebas de tipado; 14 advertencias preexistentes, 0 errores. |
| Guardas de perfil legacy | API, worker, relay | Las tres rechazaron arranque bajo el perfil SaaS. |

Después de la primera regresión se añadieron sólo anotaciones de tipos al servicio administrativo y sellador; se repitieron el tipado, lint y build backend. Los dos módulos emitieron JavaScript idéntico byte por byte al probado en la regresión.

## Prueba funcional incremental

- RED: el checkpoint devolvía 404 en la nueva ruta administrativa; se comprobó la transición a 200 con RLS runtime. Un RED posterior encontró que la pérdida del contrato WhatsApp base dejaba abierta la ruta; la suite final comprueba 403 para ese tenant y 200 en el otro.
- 17 pruebas del resolver cubren HMAC sobre bytes originales, lotes, dos autoridades, WABA, estados de mensajes, plantillas, recursos desactivados, asociaciones contradictorias y rechazo atómico. Dos pruebas del sellador verifican autenticación de tenant, recurso y tipo, además de rechazo de una alteración.
- HTTP nuevo: dos tenants y un usuario compartido, usuario restringido, varias líneas y WABA, solicitudes simultáneas, credenciales, auditoría, RLS y pool, altas ajenas, unicidad, predeterminada y bloqueo de rutas no migradas.
- El primer pase frontend ejecutó 663 pruebas y 4 controles estructurales; el lint falló al rastrear una ref desde una fábrica de callbacks durante el render. La corrección mueve la invocación al handler del evento y conserva el guard concurrente. Se repitieron lint, tipado, suite completa y build después de la corrección: los cuatro pasaron. Vitest usó dos workers de mínimo y máximo por la posible inestabilidad previa de Eventos. No se cambiaron timeouts ni pruebas legacy.
