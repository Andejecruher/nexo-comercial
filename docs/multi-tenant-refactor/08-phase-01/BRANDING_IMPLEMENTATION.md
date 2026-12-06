# Branding por empresa

La [API](../../../backend/src/saas/branding.ts) admite proyección por slug cuando está publicada, lectura privada, actualización condicional por versión y recursos PNG. La [migración](../../../backend/prisma/saas/migrations/00000000000002_tenant_branding/migration.sql) separa almacenamiento por tenant y tipo, controla versiones y audita cambios. Las opciones avanzadas y la marca blanca se condicionan al plan. La vista pública no devuelve IDs de empresa, credenciales, estado comercial ni soporte sin consentimiento explícito.

Los colores se reducen a HEX opaco; la tipografía y el tema son listas cerradas. La subida limita tamaño/dimensiones, rechaza animaciones y transcodifica un único PNG; sirve MIME fijo. El [proveedor React](../../../frontend/features/saas/branding-provider.tsx) mantiene tokens locales, deriva el contraste y actualiza el título. El [workbench](../../../frontend/features/saas/workbench.tsx) cambia el logo y el favicon privado con el ámbito activo, renueva los recursos por versión y revoca sus URL temporales al salir. El fallback es Nexo.

**Pendiente de producto:** no hay consola de edición visual de branding. El cambio se administra vía [API](API_CONTRACTS.md); no se habilitan dominios personalizados. La caché de slug público admite hasta 30 segundos de antigüedad; las respuestas privadas no se cachean.
