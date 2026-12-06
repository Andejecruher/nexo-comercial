# Validación del desafío del webhook · GET SaaS

**Contrato implementado y probado en seco.** La evidencia se registra en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md). Este contrato no autoriza registrar un callback ni reemplaza la validación del proxy futuro.

## 1. Fuente oficial y hechos de contrato

Fuente (cita únicamente; sin contacto con Meta):

> https://developers.facebook.com/docs/graph-api/webhooks/getting-started/

Hechos de contrato registrados:

- El GET de verificación de Meta exige `hub.mode=subscribe`.
- Exige coincidencia exacta entre `hub.verify_token` y el token configurado.
- Una solicitud válida devuelve únicamente `hub.challenge`.
- `hub.verify_token` viaja en la **query string** del GET.
- El GET de verificación no autoriza el procesamiento de eventos POST; la autorización de eventos es la firma `X-Hub-Signature-256` sobre los bytes originales.

## 2. Contrato del GET

Ruta: **`GET /api/saas/webhooks/whatsapp/:callbackId`**, donde `callbackId` es el UUID de la integración. Implementación de referencia: [`receive-only-ingress.ts`](../../../../backend/src/saas/whatsapp-events/receive-only-ingress.ts) (función `challenge`).

Reglas:

1. Resolver la instantánea del callback con privilegio mínimo (una tupla, solo `app_secret`/`verify_token`).
2. Si el receptor no está habilitado (`verificationEnabled=false`), rechazar con 403 `receiver_unavailable`.
3. Si el verify token no está configurado o está vacío, rechazar con 503 `receiver_not_configured`.
4. Validar `hub.mode` exactamente igual a `subscribe`; de lo contrario 400 `invalid_request`.
5. Validar `hub.challenge` presente y numérico (`^[0-9]{1,20}$`); de lo contrario 400 `invalid_request`.
6. Comparar `hub.verify_token` con el valor abierto en memoria usando comparación **en tiempo constante** (longitud igual + `timingSafeEqual`).
7. Token incorrecto: 401 `unauthorized`.
8. Éxito: `200` con `Content-Type: text/plain` y **solo el challenge** como cuerpo.

Garantías:

- **No devuelve ni registra el Verify Token.** El token solo existe en la instantánea local de la petición.
- **Sin cambios de estado**: no crea tenants, líneas, membresías ni integraciones; no persiste; no muta el control.
- **Sin efectos sobre el despacho**: un desafío válido nunca habilita ni arma el envío.
- **Disponible durante la suspensión de ingreso**: el GET no consulta `inbound_suspended_reason`; permanece utilizable para verificar el callback aunque los POST estén suspendidos.
- No utiliza la verificación GET como autorización para procesar eventos POST.

## 3. Matriz de rechazo del desafío

| Caso | Condición | Respuesta |
| --- | --- | --- |
| Receptor deshabilitado por defecto | La composición SaaS no monta la ruta | 404 `not_found` |
| Integración o línea no disponible | `verificationEnabled=false` en una ruta montada | 403 `receiver_unavailable` |
| Configuración incompleta | verify token ausente o vacío | 503 `receiver_not_configured` |
| Modo incorrecto | `hub.mode` distinto de `subscribe` | 400 `invalid_request` |
| Challenge ausente o inválido | `hub.challenge` no numérico, vacío o fuera de longitud | 400 `invalid_request` |
| Token incorrecto | `hub.verify_token` no coincide (tiempo constante) | 401 `unauthorized` |
| Desafío válido | modo + token + challenge correctos | 200 `text/plain`, solo el challenge |

## 4. Requisito de infraestructura: redacción del verify token

`hub.verify_token` llega en la **query string**. El código de aplicación nunca lo registra, pero el borde de red sí puede hacerlo. Requisitos pendientes para el despliegue:

- El reverse proxy / access log del entorno futuro debe **suprimir o redactar la query string** de la ruta del webhook (`/api/saas/webhooks/whatsapp/*`).
- Los logs de aplicación **nunca** deben registrar `hub.verify_token`, `hub.challenge` ni ninguna query string del webhook.
- La observabilidad debe usar etiquetas acotadas sin valores de token (véase [PILOT_SECURITY_REQUIREMENTS.md](PILOT_SECURITY_REQUIREMENTS.md)).

Este control es responsabilidad del entorno de infraestructura, no del código de aplicación; se registra como requisito pendiente hasta que el custodio lo confirme.

## 5. Casos de prueba asociados

Los casos 1–8 de la sección 16 del [documento de tarea](../../../../odd/tasks/nexo-whatsapp-phase-04-4-b.md) cubren: desafío válido, verify token incorrecto, modo incorrecto, challenge ausente, configuración incompleta, receptor deshabilitado, ausencia de secretos en logs y ausencia de activación de send. Los resultados en seco se registraron en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md). La comprobación de logs se limita a la aplicación local.

## 6. Riesgos residuales

- El GET comparte ruta con el POST; la separación de responsabilidades (verificación frente a recepción) depende de que el POST nunca use el verify token como secreto de firma.
- La disponibilidad del GET durante la suspensión de ingreso es intencional, pero debe confirmarse que no revela configuración ni muta estado.
- La redacción de la query string sigue pendiente de confirmación por infraestructura.

## Evidencia de Fase 04.4-B.1

Se verificaron en [HTTPS local](TLS_AND_PROXY_VALIDATION.md) el desafío exacto y los rechazos por token inválido, ausente o repetido. [Redacción observada](VERIFY_TOKEN_REDACTION.md): 45 respuestas y cuatro flujos reales del fixture y del proxy, con inspección en memoria. No constituye validación de APM o del proxy futuro.
