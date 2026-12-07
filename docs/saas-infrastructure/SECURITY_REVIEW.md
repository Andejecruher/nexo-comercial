# Revisión de seguridad de la candidata SaaS

| Hallazgo | Severidad | Corrección y evidencia |
|---|---|---|
| El evento de revocación asíncrona omitía actor y correlación obligatorios. | Alta | La preparación de envío registra los datos de auditoría de la campaña y cancela dentro de la misma transacción. La prueba HTTP programa una campaña, revoca la sesión y comprueba su estado. |
| El seed histórico podía reponer una asignación de rol o un grant de plataforma retirado. | Alta | El seed oficial concede roles y branding solo al aprovisionar nuevos tenants y el grant de plataforma solo al insertar su identidad ficticia. |
| Vincular sólo por ID aceptaría recursos válidos de otra empresa o de otra cuenta de WhatsApp. | Alta | Claves compuestas de empresa, línea, cuenta, integración, plantilla, contacto y destinatario. Los endpoints resuelven tenant y membresía por transacción. Las pruebas de campaña ejercitan lectura y mutaciones cruzadas. |
| El worker podía enviar a partir de un borrador cuya autorización cambió antes del despacho. | Alta | La preparación y el paso a envío revalidan sesión, membresía, permisos, template y gates con bloqueos de filas. El envío incierto conserva el contrato de recuperación de la cola SaaS. |
| Los adjuntos de campaña necesitaban los mismos controles que los adjuntos entrantes. | Alta | Proyección por tenant, línea, conversación y mensaje. La descarga vuelve a comprobar gate, permiso y grant de descarga con las mismas filas de autorización que la simulación existente. Los bytes se guardan en PostgreSQL. |
| Una transferencia inconsistente podía dejar relaciones incompletas o reactivar colas antiguas. | Alta | Origen de solo lectura, mapa explícito y conciliación transaccional. Un rechazo revierte el lote. Las campañas importadas quedan terminales y sin autoridad asíncrona. |
| El entorno podía seleccionar un volumen de otro proyecto. | Alta | Los comandos Make fijan archivo, proyecto y contexto Docker local. El preflight comprueba las etiquetas del volumen. Las bases de producción y QA quedaron fuera del ensayo. |

Los tests de campaña verifican que `nexo_runtime` carece de superusuario y `BYPASSRLS`, usa el clúster local y consulta cero filas sin contexto. Las tablas de campaña, plantillas, destinatarios y medios usan `FORCE ROW LEVEL SECURITY`. El mediador de HTTP sólo reenvía a destinos fijos del proyecto y se expone en loopback.

## Dependencias de producción

La auditoría del lockfile de partida informó 7 avisos críticos y 58 altos. Se actualizaron Next, Express, Zod, PostCSS, Sharp y dependencias del transporte HTTP y WebSocket. La auditoría posterior informó cero críticos y 28 altos. Los avisos restantes incluyen partes del árbol de correo, clientes de servicios externos y utilidades transitivas. La aceptación técnica exige cerrar estos avisos o comprobar y documentar su aplicabilidad por runtime.

## Riesgos residuales

- Queda pendiente ejecutar el stack completo de imágenes en un Docker con espacio disponible, incluido un ensayo de egress, reinicios, WebSocket/HMR y el resto de casos de operaciones simultáneas.
- El seed local de bootstrap todavía usa un login administrativo acotado para aprovisionar identidades y el migrador para catálogo y fixtures. Las operaciones de runtime y workers usan logins diferentes. La separación adicional de las credenciales de seed requiere un cambio posterior.
- La migración offline de bytes externos y el traslado de todos los dominios legacy siguen incompletos. Los casos sin contexto suficiente se rechazan o quedan identificados en el procedimiento de conciliación.

La resolución de imágenes de desarrollo nunca usa una imagen de aplicación del registro si falta el tag local. Los jobs de estado y seed requieren las imágenes construidas por el proyecto. La regresión de preflight comprueba este rechazo.
