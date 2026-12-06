# Cierre de R3 — consolidación SaaS final

**R3 cerrado para `c0588e646a1fd5a586dbc561bacc261aad89e025`. NO-GO para actualizar `main` local hasta la aceptación manual del candidato.** Los informes y la adenda que siguen son checkpoints históricos; este cierre reemplaza su estado de R3.

| Control | Evidencia de cierre |
|---|---|
| Incorporación | `c0588e646a1fd5a586dbc561bacc261aad89e025` es hijo directo de `19b7b971c15a59108f0218032909a696ffa7a202`. Los metadatos Git muestran una sola ruta, `.env.example`, con dos adiciones y dos eliminaciones. |
| Exactitud y secretos | El propietario aportó la salida de una comparación byte por byte previa al commit: solo se vaciaron `NEXT_PUBLIC_API_URL=` y `NEXT_PUBLIC_WS_URL=`. Confirmó que no modificó archivos `.env` reales ni credenciales privadas. Ni el coordinador ni el verificador abrieron archivos protegidos; la exactitud del contenido se apoya en esa evidencia sanitizada. |
| Compose QA | El sondeo con entradas sintéticas dio los dos argumentos vacíos cuando se omiten o se vacían explícitamente, y propagó loopback cuando se suministra. El verificador corroboró loopback de manera independiente con `config --no-env-resolution`; no inició QA legacy ni producción. El sondeo comprueba interpolación, no comportamiento de navegador en vivo. |
| Preservación | No hay delta de código ejecutable, Compose, despliegue, lockfile ni migraciones (21 SaaS y 60 legacy). Se conservan las siete etiquetas. El propietario aceptó las seis exclusiones y la falta del manifiesto histórico como limitación documental, no como evidencia de preservación byte por byte. No se repitieron auditoría, búsqueda, builds ni suites. |
| Dictamen independiente | Cierre R3 favorable dentro del alcance autorizado; sin nuevos HIGH o CRITICAL. La evaluación nativa clasificó el cambio como configuración de riesgo medio, bajo presupuesto y no sujeto a revisión nativa. No hay recibo ni aprobación nativa. |

**Qué validar manualmente.** La revisión de comportamiento es `c0588e6`; cualquier commit posterior de este cierre solo agrega evidencia a los informes. El QA persistente actual sigue disponible: HTTP 200 en los tres endpoints y mismo volumen `nexo-saas-qa-persistente-postgres16`. No se reinició ni redesplegó el stack en este cierre. Sus imágenes preexistentes no registran un SHA Git exacto y la disponibilidad no prueba que ejecuten `c0588e6`. Validá manualmente la revisión del candidato en un entorno con procedencia comprobable, sin reprovisionar la base ni reemplazar el respaldo; registrá esa aceptación antes de reevaluar un avance de `main`. `main` (`96505dd`) y `origin/main` (`9cc3557`) siguen sin cambios. No se autorizó avanzar `main`, publicar, crear etiquetas ni iniciar Fase 05.

## Checkpoint anterior — aceptación SaaS (T7, S11–S16)

> El informe original se conserva debajo como **checkpoint histórico**. Esta adenda registra la aceptación técnica del delta posterior a `b42ae1994fb20482806ac306bbf28a3d4d1cafaa` y las comprobaciones pendientes.

## Decisión vigente (prevalece para la lectura)

- **Base de este cierre:** `b42ae1994fb20482806ac306bbf28a3d4d1cafaa` en `integration/saas-final-consolidation`. El delta de aceptación solo agrega evidencia documental; no modifica código, configuración ni migraciones, reaplica commits del PR ni crea otra rama de consolidación (S11).
- **`main`: sigue NO-GO.** No se avanza `main`, no se hace `push`, no se crean etiquetas ni `saas-local-integration-validated` y no se inicia Fase 05 (S12, S16). R3-qa-public-urls y el QA manual siguen sin aprobación del propietario.
- **Limitación histórica del manifiesto (S13):** recomendación explícita de **aceptar la ausencia del manifiesto de 14 rutas como limitación de evidencia**, no como prueba de preservación byte por byte. Para el alcance funcional no se identificó ningún delta de producto pendiente; esta aceptación **no exime R3 ni autoriza `main`**.

## 1. R3-qa-public-urls — sigue abierto, intervención del propietario (S12)

- El worktree de origen muestra la plantilla `.env.example` como ` M`; el estado Git genérico prueba la modificación pero **no** su contenido. El harness denegó el conteo numstat por ruta; no se intentó eludirlo.
- El propietario debe inspeccionar localmente el diff de `saas-local` contra su `HEAD`, verificar que el único delta de la plantilla sean `NEXT_PUBLIC_API_URL=` y `NEXT_PUBLIC_WS_URL=` y comprobar por separado que ni archivos reales de entorno ni credenciales cambiaron. Después debe aplicar únicamente esas dos asignaciones vacías a la plantilla homóloga de `saas-final-consolidation`, sin copiar el archivo completo. Para dar R3 por cerrado todavía hace falta identificar ese delta en el candidato y comprobar el Compose efectivo con salida sanitizada. No se declara R3 resuelto.
- Verificación sintética: `docker compose -f docker-compose.qa.yml config --no-env-resolution --format json` en `env -i` con `COMPOSE_DISABLE_ENV_FILE=1` y parámetros de base de datos sintéticos; `jq -e` imprime solo booleanos. No se cargó el archivo privado de credenciales. Las claves quedan explícitamente vacías cuando la entrada está ausente/vacía; con loopback sintético `http://127.0.0.1:18001` ambas se propagan. Vacías, las claves significan mismo origen en el frontend (`??`, no `||`); Caddy enruta `/api/*` y `/socket.io*` a `api:8000`. No se arrancó QA legacy.
- Compose SaaS local separado confirmó `NEXT_PUBLIC_SAAS_API_ORIGIN=http://127.0.0.1:18002`, red interna por defecto, edge en loopback, volumen nombrado y namespace del broker. Ninguno de los dos archivos declara `profiles` de servicio. La interpolación sintética **no cierra R3**; solo confirma que la plantilla vacía se resuelve según el contrato.

## 2. Manifiesto histórico y clasificación individual (S13)

- Última búsqueda acotada de los antiguos `/tmp/nexo-integration.1BhWME` y su contraparte en `/var/tmp`: ausentes. Se revisaron metadatos privados del respaldo y los registros citados de tareas/informes previos; **no se recuperó el manifiesto histórico y no se afirma 14/14**.
- Las 22 referencias del bundle coinciden exactamente con las del respaldo y el bundle está verificado; 10/10 hashes originales de worktree+snapshot, 4 hashes de índice y cuatro coincidencias de archivos locales del candidato.
- Los seis archivos no incorporados se clasifican individualmente en la [matriz](CHANGE_PRESERVATION_MATRIX.md) (sección 2b): dos artefactos generados, un script de mantenimiento local/privado y tres registros documentales. Ninguno contiene un cambio funcional legítimo pendiente.

## 3. Build frío de imágenes (S14)

Ambos builders terminaron con código 0. Desde el worktree candidato, las invocaciones fueron:

```bash
set -o pipefail
git archive b42ae19 | timeout 360s docker buildx build --builder default --no-cache --progress plain --target builder --file backend/Dockerfile --output type=cacheonly -
git archive b42ae19 | timeout 360s docker buildx build --builder default --no-cache --progress plain --target builder --file frontend/Dockerfile --output type=cacheonly -
```
- Lock v9 existente con `pnpm install --frozen-lockfile` contra el registro oficial; 0 paquetes reutilizados y 855 (backend) / 637 (frontend) descargados de nuevo; advertencias de rendimiento de red pero sin timeout. Generó Prisma, `tsc` y el build de Next.
- Solo etapas `builder`: no se cargó ni publicó imagen de runtime. La etiqueta base `node:20-alpine` y `pnpm@10` flotan, por lo que **no se afirma reproducibilidad byte a byte**. Se distingue build frío (esta pasada), build con caché (evidencia previa) y reutilización de imagen (entorno QA, abajo).

## 4. Entorno QA — identidad e integridad (S15)

- Al iniciar este cierre, los contenedores ya estaban detenidos. Se reactivaron únicamente los seis de runtime (mismos IDs) tras verificar montajes, namespace, huellas de respaldo y equivalencia de los archivos de configuración y binds cotejados. `seed`/`migrate` conservan timestamps; se reutilizó el mismo volumen y el marcador sintético sigue presente.
- Los tres endpoints solicitados responden HTTP 200; `/api/saas/tenants` sin autenticar devuelve 401 en ambas APIs; el login de base de datos en runtime dentro del PostgreSQL fijado confirmó 0 filas de tenants y contactos sin contexto (solo lectura). No se reclama QA manual aprobado.
- 18 comprobaciones Node nuevas (14 de simulación/recuperación + 4 estructurales) pasaron; el contrato de bootstrap también. Los dos árboles de migraciones (21 SaaS y 60 legacy) no cambiaron. Lint y las suites generales del corte original se reutilizan por identidad de las fuentes, no se ejecutaron de nuevo.
- **Identidad del runtime:** no existe etiqueta de revisión Git en OCI. IDs de imagen observados: backend/api/sim/edge `sha256:8fae46c1dbf5e055bd48790a948b452dfbafc826cff90f5505ca9125b39598e7`; frontend `sha256:bdb29323d0e2fbf013e506a7b168876346ef0072e275b8ab129a01fda9b3980b`. No es posible reconstruir un SHA Git exacto desde esta evidencia; **no se etiqueta el runtime actual como `b42ae19` ni `14bc479`**. El entorno usa imágenes existentes reutilizadas, no un redeploy.

## 5. Procedencia y deriva residual (S16)

- Backend: primera pasada 719/720, pasada acotada 698/699. La única ruta divergente en los conjuntos backend medidos es `backend/prisma/seed/dev/ai-module.seed.ts`: su blob de imagen coincide con `34cf91e`, `96505dd`, `f5793e4`, no con `f8a8003`/`14bc479`; no se invoca en el stack en ejecución. Frontend: 420/420 entradas acotadas coinciden.
- No se modificaron migraciones validadas; no se eliminaron datos, volúmenes, ramas ni worktrees. Los logs del trabajo de aceptación quedan hasheados de forma privada en `.git/nexo-consolidation-backup.zvnZAear/acceptance/`.

## 6. Dictamen independiente y siguiente paso

- **Revisión independiente del árbol preparado `06345d21b8736cfc37506e102836fa368164bffb`: NO-GO para `main`.** No encontró pérdida de contenido ni nuevos HIGH o CRITICAL en el delta. Confirmó el alcance documental, la identidad de migraciones y los límites de atribución del QA activo. Sus observaciones de documentación se corrigieron sin tocar código. No es aprobación nativa ni QA manual.
- **Sigue pendiente:** verificar e incorporar R3; obtener aceptación manual del propietario; y, si se exige atribución exacta del QA a un commit, desplegar más adelante imágenes etiquetadas con su revisión Git, con respaldo verificado y sin reprovisionar la base. No se hizo ese despliegue durante este cierre.

---

<!-- ===== Checkpoint histórico: informe original del candidato, sin cambios ===== -->

# Candidato de consolidación SaaS — NO-GO para actualizar `main`

La rama local `integration/saas-final-consolidation`, en `.git-worktrees/saas-final-consolidation`, parte de `14bc4793b97a5ae726cbe3b095fdf15980e9e522` (`qa/saas-persistente`). Solo agrega los cuatro informes de esta auditoría; el código, las migraciones y la configuración ejecutable son idénticos a la base. No se actualizó `main`, no se publicó nada y no se inició Fase 05.

## Por qué esta base

`main` local (`96505dd`) y `origin/main` (`9cc3557`) ya están integrados por el merge `f8a8003` de `f5793e4` y `9cc3557`; le siguen los checkpoints `b0b1ee5` y `14bc479`. El [PR #3](PULL_REQUEST_RECONCILIATION.md) ya está completo vía squash. No se repitió ningún merge o cherry-pick. No hubo resolución de conflictos nueva ni se reemplazó configuración local por la remota.

| Referencia comparada con la base ejecutable `14bc479` | Adiciones | Modificaciones | Borrados | Explicación |
|---|---:|---:|---:|---|
| `main` original (`96505dd`) | 4 | 16 | 0 | Delta del tip del PR, arreglo del simulador y QA persistente. |
| `origin/main` y head del PR (`9cc3557` / `9f34d41`) | 18 | 1 | 0 | Docker y QA locales; la única modificación es el roadmap. |
| Checkpoint receive-only (`34cf91e`) | 19 | 12 | 0 | Delta del tip del PR más los componentes y documentos de QA local. |
| `integration/saas-qa-persistente` (`f8a8003`) | 3 | 2 | 0 | Test de recuperación, dos informes y evolución de Compose y su runbook. |
| `qa/saas-persistente` (`14bc479`) | 0 | 0 | 0 | Base ejecutable exacta. |

Reproducí las listas completas con `git diff --name-status <referencia> 14bc479`; el tip de consolidación agrega cuatro rutas de documentación a cada fila y ninguna modificación de producto. La [matriz](CHANGE_PRESERVATION_MATRIX.md) y el [grafo](GIT_HISTORY_AUDIT.md) explican ramas, cambios locales y exclusiones. Cuatro archivos locales tenían contenido idéntico a QA; los seis restantes son evidencia local anterior, artefactos generados o un script local no evaluado, todos preservados fuera de los commits. Falta el manifiesto histórico de 14 rutas; no se declara un 14/14 nuevo.

## QA persistente: observado, no actualizado

- Proyecto `nexo-saas-qa-persistente`, volumen `nexo-saas-qa-persistente-postgres16`, PostgreSQL 16. API, frontend, simulador y broker aparecieron saludables. Los tres endpoints de salud/entrada respondieron HTTP 200 por loopback (`13000/saas`, `18001/api/saas/health`, `18002/api/saas/health`). El simulador comparte el namespace del **broker emulado**, no el de la API. Red `default` interna; solo `edge` también está en la red de navegador y publica los tres puertos en `127.0.0.1`.
- En QA se comprobaron los 21 nombres y SHA-256 del historial SaaS contra el candidato, sin fallidas ni incompletas y sin tabla de migraciones legacy en `public`; marcador ficticio presente; 42 tablas SaaS con RLS. Ninguno de los cinco roles SaaS comprobados tiene `SUPERUSER`, `BYPASSRLS` ni membresía privilegiada; `nexo_receive` conserva `NOLOGIN`.
- Respaldo lógico custom, privado (`0600`, directorio `0700`), SHA-256 y TOC verificados. Restauración con `pg_restore --exit-on-error --single-transaction` en una base nueva en el mismo clúster, sin escribir, sustituir ni recrear la principal. Coincidieron marcador, historial, propietarios, políticas RLS y ACL **efectivas** de tablas. La comparación literal inicial señaló `conversation_reads`: ACL owner-only explícita en origen y default equivalente en destino; se verificó con `aclexplode` y `acldefault`. Ningún rol de aplicación comprobado tiene `CONNECT` a la restaurada. No se borró el respaldo ni la base de verificación.
- No se rotaron credenciales, no se montaron credenciales de HOME para esta auditoría y no se reemplazaron imágenes ni servicios. No se ejecutaron Meta real, media real, campañas SaaS ni IA SaaS. La observación de topología no es una certificación de egress de todos los servicios o infraestructura externa.

## Regresiones ejecutadas

| Control | Resultado observado |
|---|---|
| Prisma | `validate` pasó para ambos esquemas; `migrate deploy` aplicó las 21 SaaS y `migrate status` quedó al día en PostgreSQL 16 descartable, sin volúmenes persistentes ni red externa. Las 60 legacy se verificaron por identidad del árbol, no se reaplicaron. |
| Integridad de migraciones | Árbol SaaS `0db3ce72277f22af2f60d05e1d29c2b39aba1568` idéntico a `34cf91e`; legacy `5ddb8693c218117760b272eb370e7bafb34d9950` idéntico a `147edec`. |
| Backend y frontend | Tipado, lint y builds pasaron desde las fuentes Git en contenedores `--network none`; entradas de dependencias verificadas contra las imágenes cacheadas (cinco archivos). Lint backend: 0 errores, 14 advertencias. Son compilaciones nuevas con dependencias cacheadas, **no** un build frío de imágenes desde npm. |
| Auth, roles, aislamiento, RLS y branding | `core.sql`, `runtime.sql`, `branding.sql`, `vertical.sql` pasaron en PostgreSQL descartable con los logins estipulados; prueba fixtures, no usuarios reales. Los primeros intentos de arranque del contenedor de prueba no pasaron (autoeliminación sin logs y lectura del bind denegada); se corrigieron los permisos de las copias de scripts, sin cambiar su contenido. |
| WhatsApp simulado, receive-only y realtime | 79 pruebas unitarias backend en 10 suites y 34 frontend en 7 archivos. Cobertura de código sin red externa; no equivale a una nueva sesión E2E con el broker de QA. |
| Líneas inactivas, restauración y estructura | 14 pruebas Node de simulador y recuperación (incluidos todos los subconjuntos de líneas activas), cuatro controles estructurales de frontend y contrato de bootstrap pasaron. No se cambiaron líneas del QA persistente. |
| Compose local | Con valores sintéticos, `config` confirmó `NEXT_PUBLIC_SAAS_API_ORIGIN=http://127.0.0.1:18002`, loopback, volumen dedicado, red interna y receive-only real apagado. No se arrancó ni cambió el stack desde el candidato. Esto **no** verifica R3. |

**Evidencia anterior, no repetida:** la matriz simulada de 50 casos del checkpoint receive-only conserva sus archivos de arnés y ejecución; las suites generales y la prueba anterior de fanout con dos instancias no se presentan como ejecuciones nuevas. No se repitió la matriz completa ni el reinicio de servicios contra el volumen activo. No se hizo un nuevo build frío de imágenes, no se validó tráfico Meta real y no se amplió el alcance a infraestructura de producción. El entorno más antiguo `nexo-saas-local-postgres16` no es el volumen persistente actual.

## Qué bloquea `main`

1. **R3-qa-public-urls sigue abierto.** `git status` del worktree `saas-local` no mostró una modificación local de la plantilla; el harness negó el acceso directo y no se intentó eludirlo. Falta comprobar de forma segura que la edición manual vacíe solo las dos claves públicas, que no afecte archivos reales y que Compose QA resuelva correctamente. No se puede certificar el estado histórico de archivos ignorados. Los URL del Compose SaaS local no cierran R3.
2. **Falta verificación nueva del conjunto histórico de 14 rutas.** La evidencia anterior indica 12 con igualdad de bytes y dos generadas en local; no se reconstruyó una lista exacta a partir de esa descripción.
3. **Dictamen independiente: preservación técnica favorable para las fuentes Git identificadas; NO-GO para mover `main`.** Evaluó el árbol preparado `c9e02d5a36fb68f93a5e12b5afff93af616ab6c7` completo y antes de estas correcciones documentales. No encontró pérdida ni duplicación de producto. Sus tres pruebas aisladas pasaron en el candidato y en QA; en `main` original obtuvieron 2/3 y reprodujeron el rechazo del directorio con líneas inactivas. Las observaciones de la matriz y nomenclatura están corregidas en los informes, sin tocar código. No es una revisión ni un recibo nativo.
4. **Advertencia operativa preexistente:** la secuencia inicial `build`/`up` de `docs/saas-local.md` no sustituye el respaldo para un QA ya provisionado. No se ejecutó esa secuencia. Antes de una actualización futura, separar la instalación nueva de la actualización y usar primero el respaldo validado.

Presentar el candidato antes de cualquier avance de `main`. No hacer push ni crear `saas-local-integration-validated` en esta entrega.
