# Tickets, asignaciones y lectura

El índice parcial `tickets_active_uq` limita a un ticket `OPEN` o `IN_PROGRESS` por conversación. `ensure_active_conversation_ticket` toma un lock de la conversación, reutiliza el activo y conserva tickets cerrados. El cierre por reapertura registra `cycle_restart`. No hay puntero activo duplicado.

`ticket_messages` es la única relación de pertenencia del mensaje al ticket en SaaS. Las dos FKs comparten tenant, línea y conversación, por lo que un ticket de otra conversación de la misma línea también se rechaza. `conversation_assignments` preserva historial y admite como máximo una asignación activa por conversación. Al insertar se comprueba que el usuario y la membresía estén activos y tengan el permiso y un grant de línea vigente.

Los marcadores de lectura se identifican por la membresía, incluso para un usuario global con varias empresas. Sólo su titular puede consultarlos. El recuento de mensajes entrantes no leídos compara fecha e ID con su cursor. El panel no modifica el marcador, ni habilita apertura manual, transferencias o cierre operativo. No se migraron departamentos ni calendarios; un handoff a departamento requerirá un destinatario de la misma empresa y sus permisos.
