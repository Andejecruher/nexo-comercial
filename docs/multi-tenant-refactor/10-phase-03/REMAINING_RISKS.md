# Riesgos y límites residuales

- **Frontera operativa:** no se migraron workers ni el escritor de producción. Los helpers SQL de fixtures sólo son accesibles al rol propietario. Antes de cualquier activación, crear un contrato de escritura mínimo y comprobar fencing y revocación bajo sus roles reales, incluida la retirada concurrente del permiso del destinatario de una asignación.
- **Compatibilidad de datos:** no se importó historial legacy ni se reconciliaron IDs y adjuntos. El backfill operativo requiere política explícita y pruebas de retención y volumen.
- **Consulta:** el texto literal y el conteo exacto son deliberadamente por línea. No se promete latencia para historiales grandes; medir antes de agregar índices especializados.
- **Gestión:** los grants necesitan aprovisionamiento confiable y el cambio de permisos no borra historial ya consultado. La autorización de futuras descargas, la configuración de departamentos y los efectos de handoff quedan fuera de alcance.
- **Prueba externa:** no se validó Meta ni Daybreak. No se realizó ningún acceso a producción.
