# TLS y reverse proxy — aceptación local (S8/S10)

**Resultado local: PASS.** Se añadió un harness local sin modificar la aplicación, las migraciones ni archivos de despliegue existentes (S1). No es una configuración productiva ni valida certificados, DNS, terminación TLS o políticas del host futuro.

```sh
node backend/scripts/inbound-acceptance/run.cjs
```

El [runner](../../../../backend/scripts/inbound-acceptance/run.cjs) usa solo imágenes en caché y el [namespace aislado](INBOUND_NETWORK_ISOLATION.md). El [proxy](../../../../backend/scripts/inbound-acceptance/proxy.cjs) usa `node:https` y `node:http`, escucha en un puerto efímero de `127.0.0.1` y solo contacta al upstream de fixture fijado en ese mismo loopback. OpenSSL genera una clave y un certificado autofirmado de un día, con SAN `IP:127.0.0.1`, en un directorio temporal descartable. El cliente confía explícitamente en ese certificado, sin desactivar la verificación. La ejecución negoció **TLS 1.3** y el cliente sin ese certificado de confianza rechazó la conexión.

| Control | Resultado de la prueba |
| --- | --- |
| Superficie pública | Solo `GET` y `POST` sobre `/api/saas/webhooks/whatsapp/:callbackId` con forma UUID y ruta exacta. El GET autorizado devuelve `200 text/plain` y solo el challenge. `PUT`, `HEAD` y `OPTIONS` dan `405`; rutas de salud, plataforma, administración, socket, simulación, control del fixture y variantes con barra final dan `404`. Salud y control se comprobaron directamente en el upstream sin exponerlos a través del proxy. |
| Firma y cuerpo | Un POST HMAC con JSON no canónico (espacios, CRLF y UTF-8) devuelve `204` y crea una fila en PostgreSQL y un aviso Pub/Sub. Re-serializar el mismo JSON reteniendo la firma original da `401` sin persistencia ni intento de aviso. El proxy reenvía los bytes tal como se recibieron: no interpreta, descomprime ni re-serializa JSON. |
| Cabeceras | Solo el POST reenvía `Content-Type` (JSON no comprimido), `X-Hub-Signature-256` y un `Content-Length` calculado con los bytes recibidos. El cliente no controla `Host` del upstream. El fixture observó que autorización, cookies, `Forwarded`, `X-Forwarded-For` y cabeceras arbitrarias/hop-by-hop no llegaron. Las respuestas no incluyen el `X-Request-Id` interno y llevan `Cache-Control: no-store`. |
| Límites HTTP | Cabeceras: 8 KiB (`431`); target: 4 KiB (`414`); cuerpo: 256 KiB (`413` tanto con `Content-Length` como por chunks). El POST firmado con exactamente 256 KiB devuelve `204` y se registra como una segunda fila y notificación. Compresión rechazada (`415`); cuerpo incompleto al vencer 2 s (`408`). Los rechazos del borde no llegaron al callback ni cambiaron el journal o los contadores de avisos. |
| Falla de upstream | Tras detener el upstream, el GET devuelve `502 {"error":"bad_gateway"}` sin detalles de destino ni de la query. Véase [VERIFY_TOKEN_REDACTION.md](VERIFY_TOKEN_REDACTION.md). |

**RED:** con un relay TLS sin los controles de borde, el mismo comando salió **1**: 4 PASS, 6 FAIL (incluido el padre TAP). Se reprodujo el paso de cabeceras del cliente, salud expuesta con `200`, límite de cabeceras incorrecto (`400`, no `431`), `502` sin el error fijo y ausencia de los logs esperados del proxy. El TLS, challenge, firma y namespace ya funcionaban. **GREEN:** salida **0**, 10 PASS de 10 entradas TAP (9 subpruebas y su padre), sin skips ni cancelaciones.

Se usa la ruta real del receptor y su verificador existente; solo el directorio/credenciales son in-memory. La persistencia se ejercita en PostgreSQL real mediante un journal temporal de fixture y avisos al emulador real. No se ejecuta la composición de arranque SaaS ni su esquema/migraciones y no se prueba el runner de lotes. La ruta pública/certificado final, el manejo de timeouts, los límites del borde, la separación de administración y el egreso deben verificarse aparte en el entorno destino, con autorización.
