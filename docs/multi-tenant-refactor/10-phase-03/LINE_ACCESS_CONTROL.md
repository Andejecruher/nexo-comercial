# Control de acceso por línea

Para consultar son necesarios una sesión vigente, una membresía activa del tenant indicado, el permiso `communications.history.read`, el módulo de historial habilitado y contratado, y la contratación base de WhatsApp. También es necesario un grant activo de la línea exacta. El permiso administrativo `whatsapp.read` no concede acceso a conversaciones. Ni siquiera un propietario obtiene un grant de línea automático.

`runInTenant` fija el contexto de forma transaccional; las políticas de PostgreSQL llaman a `saas.can_read_conversation_line`. `saas.history_lines` sólo proyecta nombres e IDs de líneas habilitadas y autorizadas. `saas.history_contacts` limita nombres/teléfonos a contactos de esa línea, sin conceder acceso global a CRM. Denegaciones o UUID inexistentes no revelan qué otros tenants o líneas existen.

**Línea desactivada:** no se lista ni permite consultar su historia aunque haya un grant anterior. La desactivación conserva los registros y la reserva del ID de Meta de Fase 02. Reactivar vuelve a aplicar los grants vigentes; un grant revocado sigue sin dar acceso. Fase 03 no expone una interfaz HTTP para gestionar los grants: aprovisionamiento confiable y sólo por operaciones autorizadas.
