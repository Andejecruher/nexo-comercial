# Activación controlada en simulación, no productiva

1. Crear una base PostgreSQL descartable, con roles mínimos separados, y el emulador Pub/Sub sin puertos hacia el exterior. Aplicar migraciones y comprobar RLS.
2. Inyectar el perfil local con un directorio firmado ficticio, orígenes de loopback, proveedor de memoria y datos multimedia de prueba. No reutilizar secretos reales; el perfil rechaza producción.
3. Habilitar controles de simulación para integraciones de prueba de a uno. Verificar los cuatro ámbitos cruzados, la recuperación sin avisos del broker, las revocaciones, los resultados desconocidos y los permisos multimedia.
4. Para detener una línea, eliminar su capacidad operativa: la desactivación conserva IDs e historial, bloquea consulta y nuevas escrituras y cancela ventanas/envíos pendientes. Un envío ya autorizado sin confirmación queda desconocido, no se reenvía.
5. Volver a habilitar sólo tras revisar trabajos retenidos. La reactivación no revive automáticamente el trabajo cancelado. Cualquier piloto real exige otra decisión, controles de credenciales separados y comprobaciones con el proveedor.

El recorrido automatizado con Pub/Sub emulado sirve como ejercicio; no constituye autorización ni certificación de producción.
