# Registro de implementación · Fase 03

- Se verificaron el commit `edaf649dfa0fe61f0926a3466e16496733b43d1c`, su etiqueta `saas-phase-02-validated` y la rama `feature/whatsapp-conversation-isolation`. Se activó la rama existente sin crear commits.
- Se inspeccionaron los modelos legacy, la autoridad SQL en el perfil SaaS y las fronteras operativas antes de editar. Se eligió persistencia aditiva en `saas`, sin migrar datos ni portar los servicios operativos.
- Se observaron dos fallos RED en el checkpoint: faltaban las tablas obligatorias y la ruta GET autenticada devolvía 404. En frontend, no existían el selector de línea ni el historial. El progreso se registró en el [documento de trabajo](../../../odd/tasks/nexo-conversation-isolation-phase-03.md).
- Se implementaron la base aislada, la consulta HTTP y el panel de solo lectura. Los datos se comprobaron bajo el rol runtime real. La política de lectura individual reutiliza `saas.current_membership()`; el helper interno `saas.context_uuid()` no debe concederse al runtime.
- El roadmap general contenía cambios locales: se dejó intacto y se incorporó el [tramo vigente de WhatsApp](ROADMAP_PHASE_03.md) al [índice](../README.md).

- La validación limpia y el upgrade de PostgreSQL pasaron. Se incluyó Pub/Sub emulado y se completó la configuración del login específico de plataforma del fixture para ejecutar las cuatro suites SaaS. Véanse los [resultados comparados](TEST_RESULTS.md).
- La [revisión independiente](SECURITY_VALIDATION.md) confirmó las garantías de consulta sin hallar HIGH o CRITICAL. Se conservaron los diez cambios locales y el índice vacío. Los contratos de Fase 04 quedaron documentados sin iniciarla.
