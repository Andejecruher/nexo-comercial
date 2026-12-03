# Compatibilidad legacy

No se cambian modelos, migraciones, rutas, servicios, trabajos ni frontend legacy. Se conservan conversaciones sin línea históricas, canonicalización, sincronización disparada desde meta, ticket activo, historial, lectura, operadores de bloqueo/lease, handoff y kill-switch tal como se ejecutan en ese perfil.

El servidor SaaS reutiliza el transportador de Prisma y la autenticación/contexto existentes; ejecuta SQL parametrizado sólo en su base independiente. Su migración es aditiva. Los IDs legacy provenientes de chat, contactos, usuarios, líneas o archivos no se dan por equivalentes a IDs SaaS. La reconciliación de origen e identidad antes de cualquier importación o corte es independiente de esta entrega.

[Preservación legacy](../04-whatsapp/PRESERVATION_MATRIX.md) · [Pruebas](TEST_RESULTS.md).
