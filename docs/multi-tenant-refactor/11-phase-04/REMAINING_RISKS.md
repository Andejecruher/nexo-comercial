# Riesgos y límites residuales

**NO-GO para Fase 05.** La Fase 04 tiene GO técnico únicamente en simulación. El [hallazgo JD-01](SECURITY_VALIDATION.md) se mantiene corregido. Esta decisión no activa capacidades fuera de la fase.

- **Meta real no certificado.** No se han probado credenciales, firmas reales, plantillas, ventanas contra una cuenta de Meta, entrega o descarga real. La simulación no se puede promover cambiando una bandera.
- **Despacho desconocido.** No se reenvía automáticamente. Falta un procedimiento operativo de conciliación con un proveedor real y autorización separada de un nuevo intento.
- **Tiempo real distribuido.** Los locks protegen cada encolado; un paquete ya encolado no puede retirarse. Una revocación y un nuevo grant íntegramente entre dos lecturas pueden no producir un aviso de cierre. No hay entregas autorizadas durante la revocación ni recuperación de una suscripción después de observar la denegación.
- **Coordinación y capacidad.** La validación es local con roles, dos instancias y agregación acotada. No equivale a pruebas de carga en producción ni a capacidad para campañas.
- **Roles de despliegue.** La composición de prueba es confiable y comparte el rol de ejecución para sus puertos explícitos. Un futuro perfil productivo debe separar credenciales de recepción, operaciones y almacenamiento, y probar recuperaciones sin exponer permisos genéricos.
- **Observabilidad.** El diagnóstico se basa en estado persistido y señales de error sin contenido. Retención, conciliación y alarmas de producción quedan fuera de este cambio.

## Avisos del candidato 04.1

- Un GET fallido durante la renovación de la autorización puede dejar la bandeja vacía hasta recargar; falla cerrada, sin restaurar resúmenes privados.
- Un GET fallido puede detener el seguimiento visual de un despacho pendiente hasta la próxima invalidación o navegación. Esto no altera su estado persistido ni permite reenvíos.
- Los límites locales probados corresponden a los workers. La disponibilidad del webhook cuando PostgreSQL deja de responder y una partición de red real no quedaron certificadas.
