# Riesgos y trabajo diferido

- **Sin validación real de Meta.** Firmas, estado y asociación se prueban con fixtures. No hay prueba de suscripciones, desafío de verificación, compatibilidad de todos los tipos Meta ni credenciales reales.
- **Sin adaptación operativa.** Antes del corte hay que conciliar los IDs de Meta entre perfiles, preservar sus referencias y evitar callbacks dobles. Nunca asumir que coincidir con una cadena implica titularidad.
- **Preasignación de confianza.** No hay onboarding autónomo. Antes de operar se requiere gobierno de preasignaciones, procedimiento de traspaso y gestión del ciclo de vida de claves.
- **Cobertura.** Daybreak sigue sin ejecutarse por la denegación anterior. La repetición del frontend se ejecuta con dos workers por la posible inestabilidad preexistente de Eventos, sin aumentar timeouts.
- **Roadmap.** El [suplemento](ROADMAP_PHASE_02.md) no sustituye ni modifica el roadmap general, que tenía cambios locales protegidos.
