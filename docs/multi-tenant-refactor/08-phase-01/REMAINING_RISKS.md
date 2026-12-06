# Riesgos y límites pendientes

No avanzar a la Fase 02 mientras exista un hallazgo alto o crítico sin resolver, o sin evidencia de reproducción completa. La [auditoría](SECURITY_VALIDATION.md) registra el estado de esos hallazgos y la [tabla de resultados](TEST_RESULTS.md), los checks.

- Quedan fuera de esta fase el aprovisionamiento operativo de credenciales productivas, el despliegue, la entrega real de correo y los proveedores externos.
- El alta global por invitación quedó deshabilitada; habilitarla requiere verificación independiente del correo y una decisión posterior. La [remediación de H1–H4](SECURITY_REMEDIATION_REPORT.md) registra la nueva coordinación, el tratamiento de cookies y la revisión del candidato.
- Si el navegador elimina la prueba HttpOnly de revocación —por limpieza de cookies, expulsión de cookies o vencimiento— el cliente no puede confirmar el cierre mediante ese mecanismo. No lo presenta como confirmado. La revocación afecta los accesos futuros de la sesión, no solicitudes ya admitidas por el servidor.
- Si el navegador impide simultáneamente todas las escrituras del marcador local y de la cookie auxiliar, o elimina ambos registros mientras conserva el refresh, no hay registro durable para transferir el bloqueo tras cerrar la pestaña; el bloqueo y el reintento sí se mantienen en memoria en la pestaña que solicitó el logout. No hubo validación manual en distintos navegadores.
- Daybreak no ejecutado por denegación de acceso; las revisiones manuales y las pruebas locales no acreditan una cobertura equivalente.
- No hay consola de edición visual de branding, recuperación de contraseña, facturación, operaciones masivas, importaciones ni exportaciones SaaS.
- La migración de WhatsApp exige resolver por separado la [concurrencia](../04-whatsapp/CONCURRENCY_ANALYSIS.md), los recibos, las salas y el contexto empresarial de tareas. Las funciones legacy siguen disponibles únicamente en su perfil anterior.
