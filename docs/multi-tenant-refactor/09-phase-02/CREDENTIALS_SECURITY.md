# Seguridad de credenciales

- Los campos `appSecret`, `accessToken` y `verifyToken` se reemplazan de forma parcial y atómica. El cliente nunca consulta secretos ni ciphertext.
- [El sellador](../../../backend/src/saas/whatsapp-credentials.ts) usa AES-256-GCM; cada valor tiene nonce aleatorio, etiqueta de autenticación y versión de sobre. Los datos asociados vinculan dominio, tenant, integración y tipo. No existe fallback a texto plano.
- Configurar `SAAS_WHATSAPP_CREDENTIALS_KEY` en la fuente autorizada de secretos del proceso SaaS, separada de la base: 32 bytes en base64url canónico sin relleno. Una clave inválida rechaza el arranque; si está ausente, la rotación rechaza con 503. No reutilizar la clave JWT ni una credencial legacy.
- El runtime no tiene SELECT sobre `whatsapp_credentials`. El único indicador público es si están presentes los tres valores. La auditoría guarda acción, actor, recurso, tenant y correlación; no guarda inputs de credenciales.
- La rotación de credenciales Meta no es la rotación de la clave de cifrado. El procedimiento de recifrado y versionado de claves permanece pendiente antes de decidir un uso operativo.
