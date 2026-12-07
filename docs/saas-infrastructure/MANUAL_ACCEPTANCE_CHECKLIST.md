# Aceptación humana del candidato SaaS

Estado **PENDING_HUMAN_ACCEPTANCE**.

- [ ] En un checkout de prueba, ejecuta `make dev-config`, `make dev-up-first` y `make dev-status`. Abre [http://127.0.0.1:3000](http://127.0.0.1:3000) y confirma que la ruta resultante es `/saas`.
- [ ] Usa el usuario ficticio `shared@example.test`. Su contraseña está en `NEXO_LOCAL_FIXTURE_SHARED_PASSWORD` del archivo privado `.env.saas-dev`. Alterna entre **Company A** y **Company B**. Confirma que cambian branding, contactos, etiquetas y líneas.
- [ ] Entra con `owner-a@example.test` y `owner-b@example.test`. Usa las contraseñas `NEXO_LOCAL_FIXTURE_OWNER_A_PASSWORD` y `NEXO_LOCAL_FIXTURE_OWNER_B_PASSWORD`. Confirma que A tiene una línea y B dos, que aparece el mensaje de muestra y que su ticket pertenece a la empresa activa.
- [ ] En B, abre **Campañas de WhatsApp**. La campaña **Bienvenida de ejemplo** muestra un destinatario histórico entregado. Crea un borrador con **Bienvenida local**, un contacto ficticio, una variable y el consentimiento marcado.
- [ ] Adjunta un PDF sintético de hasta 1 MB. Programa el envío, pausa y reanuda. Actualiza la campaña hasta ver el despacho aceptado. Comprueba el mensaje de plantilla y el adjunto en la conversación de la línea.
- [ ] Cambia a Company A y confirma que el listado de B desaparece. Cierra sesión, recarga y confirma que vuelve la pantalla de ingreso. Usa `restricted@example.test` y su contraseña `NEXO_LOCAL_FIXTURE_RESTRICTED_PASSWORD` para comprobar que no aparecen acciones de administración ni campañas.
- [ ] Ejecuta `make dev-down` y `make dev-up`. Comprueba que la campaña y el mensaje siguen presentes. Repite la instalación con un puerto libre indicado en `FRONTEND_PUBLIC_PORT` sobre el mismo volumen.
- [ ] Para revertir, ejecuta `make dev-down` desde la candidata. Conserva el volumen y `.env.saas-dev`. Recupera la selección previa del checkout siguiendo el [procedimiento de reversión](ROLLBACK_PLAN.md).
