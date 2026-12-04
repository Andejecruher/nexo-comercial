# Dependencias de Fase 06 · Agentes IA

El ciclo de Fase 04 preserva estado, versiones, historial y atención humana; no activa agentes ni invoca proveedores IA. La fase posterior debe usar un actor de ejecución específico y verificar tenant, línea, versión, lease, handoff y kill-switch antes de leer datos o producir un efecto. Los trabajos de IA no pueden saltarse la autorización de conversaciones, el Inbox, la Outbox ni las restricciones de despacho.

Antes de habilitarlo se requieren pruebas de turnos tardíos, revocaciones, credenciales de prueba por alcance y prevención de duplicación de efectos.
