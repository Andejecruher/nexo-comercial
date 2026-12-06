# Auditoría de seguridad · Fase 01

**Auditoría original (histórico): NO-GO.** Dos revisiones ciegas de la misma copia congelada coincidieron en tres hallazgos altos. Las pruebas iniciales no ejercitaban esas fronteras. El seguimiento y la revisión focalizada posterior se registran al final.

| Frontera | Evidencia del repositorio |
|---|---|
| Identidad, cabecera, roles, tenant suspendido y revocación | [Pruebas HTTP](../../../backend/src/__tests__/saas/phase01.postgres.test.ts) |
| Aislamiento sin contexto, reutilización y privilegios | [SQL runtime](../../../backend/prisma/saas/tests/runtime.sql) y [perfil](POSTGRESQL_PRIVILEGES.md) |
| Lecturas/escrituras y relaciones cruzadas | [SQL vertical](../../../backend/prisma/saas/tests/vertical.sql) y [políticas](RLS_IMPLEMENTATION.md) |
| Dueño, límites y carreras de invitación | [Funciones y guardas](../../../backend/prisma/saas/migrations) y [suite HTTP](../../../backend/src/__tests__/saas/phase01.postgres.test.ts) |
| Logotipos, marca blanca y soporte público | [SQL de branding](../../../backend/prisma/saas/tests/branding.sql) y [contrato](BRANDING_IMPLEMENTATION.md) |
| Respuestas tardías en frontend | [Pruebas del cliente](../../../frontend/tests/shared/saas/client.test.ts) |
| Sin rutas WhatsApp desde SaaS | [Perfil separado](WHATSAPP_COMPATIBILITY.md) y [suite HTTP](../../../backend/src/__tests__/saas/phase01.postgres.test.ts) |

La fase no presume que probar un login normal protege el aislamiento. Las comprobaciones SQL deben usar un login de capacidad equivalente a runtime y un destino desechable.

## Registro de hallazgos · Ronda 1

Base: `9ac8466847102c6fbd16e789d308404b24020cad`. SHA-256 del manifiesto revisado: `72680c2200e7bb74fd9a13fad9528106046ecc61c06eefd675120b1e34620361`. Resultado: 3 altos confirmados, 1 alto señalado por una sola revisión, 0 contradicciones y 4 observaciones medias. Las dos revisiones fueron de solo lectura; las pruebas ejecutadas se registran por separado.

| ID | Severidad y corroboración | Hallazgo y tratamiento |
|---|---|---|
| H1 | HIGH · ambas revisiones · determinista | [El alta por invitación](../../../backend/src/saas/app.ts) acepta como prueba de un correo el mismo token que se devuelve al administrador que invita. El token no prueba control del buzón. Bloquear el alta de identidades globales no verificadas; conservar la aceptación para identidades con correo verificado por una autoridad independiente. |
| H2 | HIGH · ambas revisiones · inferencia de concurrencia | [Al aceptar una invitación](../../../backend/prisma/saas/migrations/00000000000001_tenant_authorization/migration.sql), se comprueba la autoridad del emisor antes de adquirir el bloqueo de empresa. La revocación del rol puede confirmarse mientras la aceptación espera. Volver a validar al emisor bajo el mismo bloqueo y probar el orden de dos transacciones. |
| H3 | HIGH · ambas revisiones · intercalado reproducible | [El cierre de sesión](../../../backend/src/saas/identity.ts) busca solo el hash de refresh actual. Si otro request rota antes, el logout puede responder 204 sin revocar la sesión. Revocar por identidad estable de sesión autenticada y probar rotación simultánea. |
| H4 | HIGH · una revisión · pendiente de corroboración | [El cliente de navegador](../../../frontend/features/saas/client.ts) puede conservar el contexto local cuando otra pestaña sustituye la cookie global de otra cuenta. Revisar el vínculo entre la sesión renovada y el principal antes de reintentar una operación. No se considera corregido. |
| M1 | MEDIUM · observación de ambas revisiones | [El guard legacy](../../../backend/src/saas/legacy-only.ts) consulta `process.env` antes de que los entrypoints carguen dotenv. El bloqueo se verificará con la variable exportada al proceso; no confiar en un archivo `.env` para esta defensa. |
| M2 | MEDIUM · observación | El rate limit de login se basa en el peer HTTP; detrás de un proxy compartido puede afectar a clientes distintos. No confiar en cabeceras de proxy sin una frontera explícita. |
| M3 | MEDIUM · observación | La [verificación al inicio](../../../backend/src/saas/server.ts) comprueba `current_user`; no comprueba por separado `session_user`. Mantener credenciales de login sin membresía a roles elevados. |
| M4 | MEDIUM · observación | El branding público admite una ventana de caché de 30 s tras retirar publicación o consentimiento de soporte. Está documentada; no equivale a invalidación inmediata. |

**Correcciones de auditoría:** ninguna aplicada a este candidato. No se consumió una ronda de corrección ni de revisión posterior. La revisión ciega no emite autorización de entrega.

## Seguimiento de remediación

Los controles implementados, las pruebas y la revisión del candidato de Fase 01.3 están en el [informe de remediación](SECURITY_REMEDIATION_REPORT.md).

### Revisión focalizada · Fase 01.4

La primera revisión de solo lectura del candidato `24d60446a941bf00a677df694d985c9a0c33fb1ee6a697540a4cce0f67127db0` detectó que un fallo de escritura de `localStorage` durante el logout podía dejar sin bloqueo una reapertura. Una prueba de transporte simulado lo reprodujo: fallaba la escritura del marcador real, el logout devolvía 500 y la instancia nueva recuperaba datos de empresa. La corrección incorpora un registro auxiliar no sensible en una cookie host-only y vuelve a comprobar el bloqueo tras adquirir el turno de renovación. Se verificó con el mismo caso que la reapertura no inicia un refresh, no obtiene datos y puede reintentar la sesión original.

La revisión focalizada del candidato corregido `9730e4a618c99016aebb517bd3b7829bc8be3c64d5ec7c21e97193f0e28b8dd3` confirmó el cierre del hallazgo dentro de su alcance y no dejó bloqueos HIGH o CRITICAL en el diff revisado. La persistencia requiere conservar al menos uno de los dos registros durante la reapertura; los [límites](REMAINING_RISKS.md) describen el caso de pérdida de ambos.

Daybreak **no se ejecutó**: acceso denegado anteriormente. Esta revisión manual focalizada no reemplaza el escaneo ni amplía la cobertura de la auditoría general.

No se abrió una revisión nativa del árbol completo ni se emitió recibo: la evaluación no pudo aislar el diff de logout de los cambios locales anteriores. La revisión de solo lectura se limitó a los archivos declarados en el manifiesto independiente.
