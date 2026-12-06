# Verify Token — comprobación de redacción (S11)

**Resultado local: PASS. Los logs del borde futuro siguen pendientes.** El proxy local no registra URIs ni query strings: cada línea de acceso contiene solo un método de categoría fija, `webhook`/`rejected` y el status. El error de conexión al upstream emite una etiqueta fija, sin imprimir la excepción. El query del challenge sí se reenvía al handler GET, sin incluirlo en logs.

| Escenario, vía TLS | Resultado observado |
| --- | --- |
| Verify Token correcto | `200`, solo challenge numérico `1234567890` en el cuerpo. |
| Verify Token incorrecto | `401 {"error":"unauthorized"}`. |
| Verify Token omitido | `400 {"error":"invalid_request"}`; hay un marcador distinto en otro parámetro para detectar el registro de la query incluso en este caso. |
| Verify Token repetido | `400 {"error":"invalid_request"}` con valor correcto e incorrecto, sin elegir uno de ellos. |
| Error inesperado de aplicación | El directorio de prueba proporciona una instantánea que lanza una excepción sintética con el marcador al consultar el token. El **handler real de errores** devuelve `500 {"error":"internal_error"}` y registra solo `SaaS request failed { requestId: '<uuid>' }`. |
| Error de proxy | Con upstream detenido, GET con marcadores devuelve `502 {"error":"bad_gateway"}` y se registra únicamente `proxy error upstream_unavailable` como error. |

Se generan marcadores aleatorios por ejecución, exclusivamente sintéticos. La prueba captura **stdout y stderr reales** de aplicación y proxy por separado en memoria (sin escribir los flujos crudos a disco); no usa espías de consola. Busca los marcadores en claro y codificados, sus prefijos distintivos y los nombres de parámetros de verificación en esos cuatro flujos y en cabeceras/cuerpos HTTP efectivamente recibidos. Si hay coincidencia, falla sin publicar su valor. El certificado de prueba se elimina al terminar. El journal de PostgreSQL no recibe parámetros GET, y Pub/Sub solo recibe el aviso fijo del adaptador tras un POST aceptado. Se comprobaron sin cambios las filas y los contadores de publicación/consumo tras los GET.

**Observado:** 29 líneas de acceso, 1 error de aplicación, 1 error de proxy y 45 respuestas HTTP inspeccionadas; **cero marcadores y cero queries de verificación** en las salidas capturadas. Entre las líneas observadas: `proxy access GET webhook 200`, `401`, dos `400`, `500` y `502` con el mismo formato. No se conserva ni publica ningún valor del token de fixture.

Reproducción: `node backend/scripts/inbound-acceptance/run.cjs` (salida 0, 10/10 entradas TAP). Se debe repetir la verificación controlada en el entorno autorizado para su proxy/LB real, logs de error y acceso, APM/trazas y colectores/retención; la prueba local no acredita esas superficies.
