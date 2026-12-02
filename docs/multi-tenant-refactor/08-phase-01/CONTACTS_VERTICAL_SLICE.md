# Contactos y etiquetas por empresa

La tabla `citizens` en SaaS y su modelo `Citizen` conservan la convención de nombre y reutilizan la normalización existente de teléfono. La API y la pantalla usan el término Contacto. El [repositorio CRM](../../../backend/src/saas/crm.ts) recibe el cliente transaccional; las claves del [bloque SQL](../../../backend/prisma/saas/migrations/00000000000003_contacts_and_tags/migration.sql) permiten la misma combinación de teléfono o nombre de etiqueta en distintas empresas, pero impiden duplicados locales y asignaciones cruzadas.

`GET /api/saas/contacts` usa cursor por ID, búsqueda literal y filtro de etiqueta dentro de la empresa. El conteo corresponde al conjunto filtrado, no al tamaño de la página; el ID de otro tenant no altera el filtro ni revela el registro. La lectura por ID devuelve 404 para una fila no visible. La edición y asignación requieren permisos en backend y RLS.

La [pantalla /saas](../../../frontend/app/saas/page.tsx) reinicia el estado con la selección de empresa. [El cliente](../../../frontend/features/saas/client.ts) cancela y rechaza respuestas tardías incluso al volver a una empresa previamente seleccionada. No se habilitan operaciones masivas, importación ni exportación en este perfil.
