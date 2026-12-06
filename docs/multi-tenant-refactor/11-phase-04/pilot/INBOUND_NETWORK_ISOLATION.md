# Aislamiento de red del receptor — aceptación local (S9)

**Resultado local: PASS. El host futuro no está validado.** Desde la raíz del repositorio:

```sh
node backend/scripts/inbound-acceptance/run.cjs
```

Requisitos: host Linux con loopback IPv4/IPv6, Node.js y acceso al Docker local en `unix:///var/run/docker.sock`. El runner exige las imágenes **ya en caché** `postgres:16-alpine`, `gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators` y `nexo-comercial-dev-api:latest` (Node 20, dependencias y OpenSSL). No instala dependencias ni descarga imágenes: todos los `docker run` usan `--pull=never`. Los contenedores son descartables y quedan identificados por nombre y etiqueta de la ejecución. Las fuentes se montan en solo lectura; el socket de Docker no se monta.

## Evidencia observada

| Comprobación | Resultado |
| --- | --- |
| Aislamiento estructural | PostgreSQL arranca en `--network none`, sin puertos publicados. El emulador, la aplicación, el proxy y los clientes de prueba comparten exactamente ese namespace. Se comparó el inode de `/proc/self/ns/net`. |
| Interfaces y rutas del kernel | Solo `lo` con `127.0.0.1` y `::1`; cero rutas no loopback y cero rutas por defecto utilizables. La validación no cuenta una entrada IPv6 de rechazo como ruta utilizable. |
| Destinos negativos controlados | Dos servidores HTTP efímeros, enlazados solo a `127.0.0.1` y `::1` del host, respondieron antes y después de la prueba. Ambos `connect()` desde el namespace a los mismos puertos devolvieron `ECONNREFUSED`. Cada sumidero recibió solo sus dos controles desde el host (cero solicitudes aisladas). No se probaron IP externas ni se escanearon puertos. |
| PostgreSQL permitido | PostgreSQL 16 real por TCP en `127.0.0.1:5432`; se comprobó nombre de clúster, base, usuario y dirección. Dos POST firmados commitieron dos filas en un journal temporal de fixture. |
| Pub/Sub permitido | Emulador real en `127.0.0.1:8680`; el adaptador existente publicó y el suscriptor consumió dos notificaciones, una tras cada commit del journal. |

**Preflight comprobado:** el caso negativo con namespace mismatched falló en el test padre, antes de generar TLS o arrancar `fixture.cjs`/`proxy.cjs` (job 31, exit TAP 1 esperado). Los sondeos de ambos sumideros se verifican también en el padre. La ejecución positiva pasó 10/10 TAP; los destinos controlados siguieron accesibles desde el host al terminar.

La denegación de egreso externo en esta configuración se apoya en **la ausencia de interfaces y rutas externas**, no en la ausencia de llamadas de la aplicación. `ECONNREFUSED` confirma que el loopback de este namespace no llega al loopback del host; no es un veredicto de firewall sobre un paquete destinado a otra red.

## Límites y requisito pendiente

`--network none` **no es un firewall por puerto**: cualquier listener que se añada al loopback compartido puede ser alcanzado por sus miembros. No prueba aislamiento entre contenedores dentro del namespace, filtrado DNS, políticas por proceso ni egreso por interfaces/rutas de un futuro host. Los puertos y servicios observados corresponden solo a esta configuración local. En un entorno futuro hace falta comprobar su política de denegación por defecto, sus excepciones estrictas de PostgreSQL/broker y el acceso desde su namespace con destinos controlados autorizados. Esta ejecución no autoriza despliegue ni contacto con Meta.

El receptor utiliza los handlers HTTP reales de `createSaasApp`, un directorio de fixture en memoria y un journal temporal en PostgreSQL; no se ejecutan migraciones, no se prueba el principal SaaS `nexo_receive` ni se cargan los workers o adaptadores salientes. Véase [TLS_AND_PROXY_VALIDATION.md](TLS_AND_PROXY_VALIDATION.md) para el alcance del proxy.
