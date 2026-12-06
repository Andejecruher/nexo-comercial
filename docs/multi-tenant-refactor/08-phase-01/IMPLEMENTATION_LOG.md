# Registro de implementación · Fase 01

**Estado: implementación realizada; cierre sujeto a pruebas completas y auditoría.** La verificación de la base anterior por sí sola no demuestra RLS.

| Etapa | Estado e impacto |
|---|---|
| 1.1 · Preparación | PostgreSQL 16 y Prisma aplicaron las 60 migraciones activas; se reprodujeron las regresiones seleccionadas. Véanse [validación de migraciones](MIGRATION_VALIDATION.md) y [resultados de pruebas](TEST_RESULTS.md). |
| 1.2 · Núcleo SaaS | Implementado en la base nueva con roles y aprovisionamiento transaccional. |
| 1.3 · Aislamiento | RLS y unidades de trabajo transaccionales implementadas. Pruebas SQL con login runtime y pruebas HTTP ejecutadas sobre el perfil nuevo; auditoría en curso. |
| 1.4 · Branding | API, activos PNG, proyección pública por slug y proveedor frontend. Consola visual no incluida. |
| 1.5 · CRM | Contactos y etiquetas aislados; selector de empresa y controles de búsqueda y paginación. |
| 1.6 · Cierre | Consultar [pruebas](TEST_RESULTS.md), [hallazgos](SECURITY_VALIDATION.md) e [informe](PHASE_01_REPORT.md). |

## 2026-12-01 · Contraste con la Fase 00

- Checkout: `main`, commit `9ac8466847102c6fbd16e789d308404b24020cad`. El commit auditado `147edec` existe; el diff entre commits en backend, frontend y lockfile está vacío. Las pruebas usaron una copia del commit, no las modificaciones locales.
- Cambios locales preexistentes preservados: archivos de registro de skills, ejemplos de entorno, el seeder de desarrollo de IA, Compose de QA y producción y `frontend/next-env.d.ts`. No se hicieron commits ni push.
- Los 48 defaults que Prisma propone retirar corresponden al catálogo conocido de la base anterior. No se aplicó ninguna sugerencia.
- No se cambió el comportamiento de WhatsApp, campañas, webhooks, workers ni tiempo real. No se enviaron mensajes ni se ejecutaron campañas reales. La compatibilidad de estos componentes con un esquema SaaS sigue pendiente.

## Reanudación autorizada

Se aprobó la evidencia de 1.1. Se creó la rama local `feature/multi-tenant-saas` en `9ac8466` sin modificar los cambios preexistentes. La sustitución del explorador no modifica su alcance de solo lectura ni los permisos de acceso. El [registro de trabajo](../../../odd/tasks/nexo-saas-phase-01.md) conserva la autorización y el avance.

El relevamiento de solo lectura usó `gpt-6.1-sol` con razonamiento alto, en sustitución autorizada de `gpt-6.1-luna`. Confirmó que el perfil nuevo debía mantener un historial separado, sin pasarela hacia los workers legacy.

## Validación del candidato

- El primer control del backend encontró `TS2742` en el tipo de retorno inferido de Express y `require-await` en la comprobación previa de permisos para un recurso de branding. Se declaró el retorno público y se devolvió una promesa explícita en lugar de una función `async` sin trabajo asíncrono.
- La prueba nueva de búsqueda reprodujo que el endpoint ignoraba el filtro y el límite y no devolvía el total. La corrección usa la misma relación empresarial filtrada para filas y conteo, más una lectura por ID que no amplía el ámbito.
- La suite contra PostgreSQL nuevo tiene su propio comando `npm run test:saas`. No se eliminó ninguna prueba previa del comando unitario.
- La validación completa corrigió el montaje temporal del build de frontend y pasó ambos builds, tipado, lint sin errores, regresiones legacy, Pub/Sub y 11 pruebas HTTP SaaS. Las dos revisiones ciegas coincidieron en H1–H3. El [informe](PHASE_01_REPORT.md) permanece en NO-GO hasta una corrección autorizada y una nueva revisión.

## Ronda autorizada de remediación · 2026-12-02

Migración SaaS incremental, alta global deshabilitada, aceptación coordinada con escrituras, revocación de sesión estable y renovación enlazada a identidad/ámbito. Los [resultados](TEST_RESULTS.md) registran la validación completa. Las dos revisiones ciegas confirmaron los controles de H1–H4 sin detectar un hallazgo alto nuevo; se comprobó un problema medio de reintento del logout tras fallo. La [remediación](SECURITY_REMEDIATION_REPORT.md) registra la limitación y mantiene el NO-GO. No hubo segunda ronda, cambios legacy, commits ni push.

## Fase 01.4 · 2026-12-02

Reproducción del fallo residual y corrección focalizada de logout; la interfaz local y el estado de revocación ya no dependen del mismo objeto de sesión. Se reutilizó la función SQL existente. La revisión de solo lectura detectó el fallo de guardado local; se añadió una prueba que reprodujo el retorno de datos de empresa y se verificó la corrección con un registro auxiliar limitado al UUID y al estado. [Seguimiento](../../../odd/tasks/nexo-phase-01-logout-retry.md), [regresión](TEST_RESULTS.md) y [revisión](SECURITY_VALIDATION.md). Sin nuevas migraciones, Daybreak, cambios de WhatsApp, commits ni push.

La regresión final aprobó los 14 pasos y la revisión focalizada de la corrección no dejó bloqueos. Se recomendó GO técnico únicamente; la Fase 02 y el despliegue siguen sujetos a autorización separada.
