# feat(saas): consolidate multi-tenant application and development infrastructure

Especificación de PR para la rama candidata `feature/saas-consolidated-development` hacia `main`.

El proyecto de desarrollo usa el workspace SaaS, una base PostgreSQL con esquema `saas` y la interfaz en el puerto configurable 3000. La API incorpora campañas de WhatsApp con plantillas de texto, selección de audiencia, adjuntos, programación, pausa, cancelación y procesamiento en el proveedor simulado. El traslado offline valida referencias y concilia la fuente legacy sin activar trabajos históricos.

Se conservan las 21 migraciones SaaS y las 60 legacy. Las adiciones están en las migraciones SaaS 021–023. La configuración de QA persistente y las composiciones de despliegue quedan fuera del cambio.

**Estado de integración NO_GO.** Completar la paridad del producto y el arranque de imágenes antes de solicitar que se fusione. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Checklist](MANUAL_ACCEPTANCE_CHECKLIST.md)
