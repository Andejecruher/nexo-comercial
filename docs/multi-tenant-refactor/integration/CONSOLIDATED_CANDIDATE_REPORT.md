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
