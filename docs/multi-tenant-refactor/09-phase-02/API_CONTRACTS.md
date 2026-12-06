# Contratos HTTP · WhatsApp Foundation

Prefijo: `/api/saas/whatsapp`. Requiere bearer de sesión y `X-Tenant-Id` con UUID de una membresía activa. Ninguna ruta representa mensajería.

| Método y ruta relativa | JSON admitido | Éxito |
| --- | --- | --- |
| GET `/` | — | 200: `operational: false`, `quota` (decimales de texto), `integrations`, `accounts`, `lines`. |
| POST `/integrations` | `metaAppId`, `name` | 201: `{ id }`. |
| PATCH `/integrations/:id` | `name?`, `enabled?` | 204. |
| POST `/accounts` | `integrationId`, `wabaId` | 201: `{ id }`. |
| POST `/lines` | `accountId`, `phoneNumberId`, `name`, `displayPhone?` | 201: `{ id }`. |
| PATCH `/lines/:id` | `name?`, `enabled?`, `isDefault?`, `displayPhone?` | 204; vacío borra el número visible. |
| PUT `/integrations/:id/credentials` | Uno o más de `appSecret`, `accessToken`, `verifyToken` | 204, sin eco. |

Los POST de registro sólo aceptan activos preasignados. Los DTO rechazan campos no admitidos. Los recursos inexistentes, ajenos o con asociación errónea responden 404; el límite y la unicidad responden 409; sin módulo o permiso, 403. La rotación sin clave configurada devuelve 503. [Permisos](LINE_AUTHORIZATION.md) · [Implementación](../../../backend/src/saas/app.ts).
