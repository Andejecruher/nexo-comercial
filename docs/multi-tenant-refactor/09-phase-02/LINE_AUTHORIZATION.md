# Autorización y cuota

| Permiso | Permite |
| --- | --- |
| `whatsapp.read` | Consultar nombres, estados, relaciones, capacidad e indicador de credenciales. |
| `whatsapp.manage` | Registrar recursos preasignados y modificar nombre, estado, teléfono visible y línea predeterminada. |
| `whatsapp.credentials.rotate` | Enviar valores nuevos; no permite leer credenciales. |

La entrada comparte `runInTenant` con el SaaS de Fase 01: sesión autenticada, membresía activa, tenant válido, contexto transaccional y permiso efectivo. El módulo administrativo debe estar contratado y disponible; depende además del contrato base de WhatsApp, no de su disponibilidad operativa. Por defecto owner/admin tienen los permisos administrativos, member no.

La cuota efectiva `whatsapp_lines` se lee de la suscripción del tenant. El cambio concurrente de cuota y predeterminación sigue la estrategia del núcleo: un cambio efectivo de la fila del tenant ordena escrituras de capacidad antes de contar y mutar líneas. La interfaz no es una barrera de seguridad.

No hay ACL operativa por línea: no existe una operación SaaS sobre conversaciones. Los permisos administrativos aplican a los recursos de la empresa; no otorgan acceso a otra empresa ni permiten reutilizar departamentos legacy como roles SaaS.
