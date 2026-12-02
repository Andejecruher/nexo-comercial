# Contratos HTTP del perfil SaaS

Prefijo `/api/saas`. La [aplicación Express](../../../backend/src/saas/app.ts) es la fuente exacta de validaciones y estados. Las rutas de empresa requieren JWT y `X-Tenant-Id` UUID; la cabecera selecciona, pero no autoriza.

| Superficie | Rutas |
|---|---|
| Identidad global | `POST /auth/login`, `/auth/refresh`, `/auth/logout`; `GET /tenants`. Login y refresh devuelven `accessToken`, `userId` y `sessionId`. Una pestaña autenticada envía su bearer al renovar, además de la cookie; la restauración inicial usa solo cookie. Logout exige bearer firmado de la sesión, no la cookie. |
| Empresa | `GET /tenant`, `GET/PUT /tenant/settings`, `GET /tenant/members`, `GET /tenant/roles`, cambios acotados de membresía y rol bajo `/tenant/members/:membershipId`. |
| Invitaciones | `POST /tenant/invitations` y `POST /auth/invitations/accept`. La aceptación requiere sesión y correo verificado de forma independiente; 404 genérico para invitación no disponible y 409 ante un conflicto de escritura. `POST /auth/invitations/register` responde 403 y no crea identidades. El token es opaco, de uso único, expira a las 48 h y se almacena por hash. |
| Plataforma | `POST /platform/tenants` solo si el servidor tiene la credencial separada; verifica el administrador global. |
| Marca | `GET /public/branding/:slug`, `GET /public/branding/:slug/assets/:kind`; `GET/PUT /tenant/branding`, `GET/PUT /tenant/branding/assets/:kind`. PNG con versión `If-Match` en el upload. |
| CRM | `GET/POST /contacts`, `GET/PUT/DELETE /contacts/:id`, `GET/POST /tags`, `PUT/DELETE /tags/:id`, `PUT/DELETE /contacts/:id/tags/:tagId`. |

En contactos, `q` tiene hasta 100 caracteres, `tagId` y `cursor` son UUID y `limit` está entre 1 y 100 (por defecto 100). Devuelve `items`, `total` y `nextCursor` cuando hay continuación. Errores con código estable: 400 entrada inválida, 401 sesión faltante o inválida, 403 acceso o módulo no autorizado, 404 recurso no visible, 409 conflicto de unicidad, cuota o versión. Las respuestas no incluyen errores crudos de base.
