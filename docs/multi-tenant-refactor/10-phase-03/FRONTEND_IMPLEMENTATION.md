# Bandeja de consulta

El [historial](../../../frontend/features/saas/conversation-history.tsx) vive dentro del espacio SaaS con su selector de empresa y branding, no dentro de la bandeja legacy. La lista carga solamente líneas autorizadas. En cada línea muestra filtros, conteo, hilos, paginación y detalle con contacto, tickets, asignación, lectura y adjuntos permitidos. Usa texto para cuerpos y nombres de fichero y no representa un enlace de descarga.

Al cambiar el tenant se usa el gate existente y se desmonta el workspace; al cambiar de línea se reemplaza todo el árbol de filtros, selección y páginas. La respuesta se consume sólo si coincide el objeto scope y el path vigentes; se descarta tras el desmontaje. Sin caché global ni almacenamiento local de historial. La interfaz muestra «Mensajería no disponible» y no ofrece composición, descarga ni acciones operativas.

Las [pruebas de interfaz](../../../frontend/tests/shared/saas/conversation-history.test.tsx) demoran deliberadamente respuestas de otra línea y otro tenant y comprueban que no se muestren.
