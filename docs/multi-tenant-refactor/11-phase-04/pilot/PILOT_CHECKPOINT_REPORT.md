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
