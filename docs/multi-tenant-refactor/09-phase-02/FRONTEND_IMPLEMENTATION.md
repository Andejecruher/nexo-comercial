# Administración en el frontend

[`WhatsappAdmin`](../../../frontend/features/saas/whatsapp-admin.tsx) se integra en el espacio empresarial branded existente. Sólo aparece con el módulo contratado/disponible y permiso de lectura; los formularios de administración y rotación tienen permisos separados.

El panel muestra capacidad, WABA, integración activa o desactivada, credenciales configuradas o pendientes, estado no verificado por Meta y bloqueo de mensajería. Permite registrar activos preasignados, editar nombres/estado/teléfono visible, activar o desactivar, seleccionar predeterminada y rotar credenciales con campos de escritura que se vacían al enviar.

Las solicitudes usan el `TenantScope` del cliente existente, que aborta la generación previa y verifica el alcance al completar. El workspace se desmonta por época de selección; respuestas tardías no vuelven a poblar la empresa actual. [Prueba de integración](../../../frontend/tests/shared/saas/whatsapp-admin.test.tsx).
