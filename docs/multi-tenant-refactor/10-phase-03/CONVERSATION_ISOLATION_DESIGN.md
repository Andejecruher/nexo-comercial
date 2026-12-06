# Diseño de aislamiento de conversaciones

**Una conversación SaaS pertenece a una empresa, una línea WhatsApp y un contacto de esa empresa.** Se reutilizan `saas.whatsapp_lines` y `saas.citizens`; no se crea un catálogo paralelo de líneas ni se enlazan registros a la base legacy.

| Componente | Decisión |
|---|---|
| Identidad | UUID estable; el scope propietario se fija al crear. Las relaciones usan tenant, línea y conversación, incluso si el UUID ya es único. |
| Contactos | Se usa el contacto existente del CRM. El teléfono se normaliza y es único dentro de su empresa, no entre empresas. Un contacto puede tener conversaciones en varias líneas. |
| Atención | Estado de conversación, modo de atención, kill-switch persistido y estado/versionado separados. No se ejecuta bot ni FSM desde el perfil SaaS. |
| Agencia y tickets | El ticket no repite el contacto. La asignación apunta a una membresía autorizada y, cuando corresponde, a un ticket de la misma conversación. |
| Dominio compartido | Se conservan valores de estado, contratos de identidad e invariantes legacy. Las funciones SQL de canonicalización/ticket sólo soportan persistencia aislada y fixtures. No hay segundo orquestador. |

La [rama legacy](LEGACY_COMPATIBILITY.md) sigue siendo la única operativa. El cambio a un repositorio operativo SaaS exige los contratos de [Fase 04](PHASE_04_DEPENDENCIES.md); no hay dual write, lectura cruzada de bases ni importación automática de historial.
