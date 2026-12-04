# Compatibilidad legacy

El patch no modifica rutas webhooks, consumidores, batchers, parser de recibos, Socket.IO, campañas, IA, modelos o migraciones del perfil legacy. La extensión está en `backend/src/saas`, el esquema SaaS separado y la bandeja empresarial. El perfil SaaS normal conserva la consulta sin rutas de simulación ni tráfico real.

El diff se compara contra `saas-phase-03-validated`; se excluyen los diez archivos que ya tenían cambios locales. Los resultados de la regresión legacy con emulador se registran en [pruebas](TEST_RESULTS.md).
