# Recorrido por el entorno de demostración

Usá el [quickstart](LOCAL_QUICKSTART.md) para levantar el entorno y la
[matriz](DEMO_USERS_AND_PERMISSIONS_MATRIX.md) para elegir una cuenta.

| Empresa | Estado inicial | Para comprobar |
| --- | --- | --- |
| Alfa | Activa, Profesional, renovación simulada | Workspace, inventario, publicación de catálogo y separación por roles |
| Beta | Activa, Empresarial, cancelación al final del periodo | Catálogo independiente, contexto dual con lectura y capability inbound desactivada |
| Gamma | Activa administrativamente, Básico vencido | Datos comerciales conservados y acceso operativo bloqueado. Incluye un intento de checkout rechazado sin tenant asociado. |
| Delta | Suspendida administrativamente, Básico vigente | Bloqueo administrativo aunque exista una suscripción vigente; el plan Básico no incluye inventario ni catálogo |

Si ya existía `nexo-demo-beta` con una suscripción vencida, seguirá en ese estado. La nueva Beta
activa quedará en `nexo-demo-beta-local`. `db:seed:status` muestra el slug y vigencia efectivos.

## Recorridos cortos

1. **Plataforma.** Entrá como SUPER_ADMIN y abrí `/platform/tenants`, `/platform/planes`,
   `/platform/suscripciones` y `/platform/cuotas`. Los planes muestran 499, 1499 y 4999 MXN
   mensuales simulados. Hay políticas de presupuesto deshabilitadas y catálogos de proveedor
   instalados por migraciones, sin credenciales.
2. **Workspace.** Con el propietario de Alfa, buscá `Cliente` en CRM, revisá conversaciones y
   tickets y la bandeja de notificaciones. Hay 200 contactos repartidos, 80 conversaciones,
   600 mensajes históricos y 50 tickets. Algunas conversaciones están cerradas y otras están
   pendientes o asignadas. Los mensajes salientes de ejemplo no tienen confirmación de entrega.
3. **Comercio.** En inventario, revisá las existencias de `DEMO-27-1`; en el
   escaparate de Alfa, `demo-item-27` se ve agotado. Registrá una entrada pequeña en un almacén
   de Alfa y volvé a abrir el ítem: la disponibilidad se calcula con el saldo actualizado.
   El inventario tiene 100 productos, 150 variantes, 6 almacenes, 18 ubicaciones y 300 movimientos.
   El catálogo tiene 60 publicaciones con imágenes locales, en cuatro estados.
4. **Aislamiento.** Con `dual`, seleccioná Alfa y creá una etiqueta de CRM. En Beta podés consultar
   CRM, pero la misma mutación está denegada. Usá los propietarios de Gamma y Delta para comprobar
   la diferencia entre vencer un contrato y suspender una empresa.
5. **Campañas y plantillas.** Las 12 campañas de muestra contienen audiencias locales y ningún
   intento autorizado; las 15 plantillas son registros sintéticos asociados a WABAs inoperativas.
   La consulta operativa de Meta, aprobación y envío no forman parte del entorno.

El buzón de invitaciones de la API usa `MAIL_PROVIDER=fake`; no se usa en la siembra de cuentas
de ejemplo, que ya están activadas. El checkout simulado de onboarding sigue pudiendo generar
invitaciones capturadas localmente.
