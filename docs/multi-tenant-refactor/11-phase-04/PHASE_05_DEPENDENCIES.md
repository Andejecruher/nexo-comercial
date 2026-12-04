# Dependencias de Fase 05 · Campañas

Fase 04 no arranca campañas SaaS ni consume estados de plantillas. La fase posterior necesita su propio actor de servicio con permisos y límites de plan, resolución por integración/línea y un vínculo de campaña al despacho. Debe reutilizar la frontera de persistencia e idempotencia; no dirigir trabajos al legacy ni inferir credenciales por teléfono.

Antes de habilitar campañas: probar cancelación y revocación, cuotas y plantillas válidas, reconciliación de resultados desconocidos y recibos por línea. Cualquier tráfico real necesita validación y autorización separadas. No se inició Fase 05.
