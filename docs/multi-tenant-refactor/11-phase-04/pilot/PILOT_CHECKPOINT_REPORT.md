# Checkpoint del piloto · Fase 04.4-A

**La etiqueta `saas-phase-04-pilot-ready` identifica preparación técnica en simulación. No certifica ni autoriza la recepción real.** El padre esperado es `saas-phase-04-simulation-validated` (`e384978f0589886242c41dd7125abdb87db09de8`).

## Qué queda dentro del checkpoint

- Código y pruebas de admisión, autorización de destinatarios, cuotas, suspensión, observabilidad y concurrencia.
- Migraciones aditivas 17–19, esquema Prisma SaaS y regresiones de backend, frontend y PostgreSQL.
- Documentación del piloto de Fases 04.2, 04.3 y 04.3.1, más la preparación de Fase 04.4-A. El resultado exacto de validación se registra tras probar el archivo Git.

Quedan fuera los diez cambios locales ajenos al piloto, entornos privados, secretos, artefactos generados y archivos temporales. No se modifica `main` ni se mueven etiquetas anteriores.

## Preparación y límite operativo

- [Inventario, secretos y preflight](PILOT_PREFLIGHT_CHECKLIST.md).
- [Runbook de recepción controlada y contingencia](PILOT_EXECUTION_RUNBOOK.md).
- [Matriz de los 24 casos reales, sin ejecutar](LIVE_TEST_MATRIX.md).

**No se registra un callback, no se consulta Graph API y no se transmiten mensajes ni multimedia.** Separar recepción de despacho en el entorno real requiere un receptor aislado y verificable que no monte ni pueda alcanzar el envío; el checkpoint solo implementa el perfil de simulación. No se debe habilitar el indicador de envío para obtener acceso de recepción, ni usar la ruta legacy como reemplazo. El paso inmediato, si se autoriza, es diseñar y comprobar esa separación en seco.

## Resultado observado de la validación

**Commit local:** `23747b93cedb18585495b20d84c5bacd2fe17c3d`. **Etiqueta anotada:** `saas-phase-04-pilot-ready`, en la rama `feature/whatsapp-controlled-pilot`. Se prepararon 42 rutas: 20 de código, Prisma, migraciones y pruebas; 22 de documentación y bitácoras. Antes de etiquetar se probaron los bytes del commit mediante `git archive` más PostgreSQL 16 y Pub/Sub de loopback, sin red externa ni puertos publicados. Los scripts de roles, fixtures y código también salieron de revisiones Git, no del árbol local.

| Control | Fase 04.3.1 | Commit exacto |
| --- | ---: | ---: |
| Backend | 1.764 | 1.764/1.764 |
| Frontend | 673 | 673/673 |
| SaaS HTTP/PostgreSQL | 86 | 86/86 |
| PostgreSQL legacy | 75 | 75/75 |
| Estructurales | 4 | 4/4 |

Sin omisiones. Pasaron los dos validate/generate de Prisma, instalación nueva (20 migraciones SaaS y 60 legacy), upgrade poblado desde el checkpoint de simulación sin diferencias de esquema, RLS, pool, H1–H4, JD-01, AV-01–AV-03 y P43-R01–P43-R03, tipado, lint y ambos builds. Se mantienen únicamente 14 advertencias heredadas de backend.

El SQL del [preflight](PILOT_PREFLIGHT_CHECKLIST.md) se reprodujo desde el archivo Git: ámbito y sesión no designados, estado inicial cerrado, RLS forzada, campañas e IA no disponibles en catálogo. El rol runtime no superó el guard del SQL. Se revalidaron SHA-256 de los diez cambios ajenos y las migraciones 00–19, y los refs anteriores de main/etiquetas. No hubo push ni recibo nativo nuevo. Esta sección de evidencia posterior no altera el commit validado.

**Decisión:** NO-GO para solicitar autorización de recepción real en el artefacto actual. La siguiente decisión es autorizar exclusivamente diseño y pruebas en seco de un receptor aislado, sin salida, sin requisito de activar envío y sin usar legacy. Solo después de demostrarlo corresponde pedir permiso explícito para activar un callback real de prueba.
