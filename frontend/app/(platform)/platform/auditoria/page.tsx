import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformAuditPage() {
  return (
    <PlatformModulePending
      title="Auditoría de plataforma"
      phase="Phase 3"
      description="El backend registra acciones sensibles (cambios de estado y de capacidades de empresa), pero todavía no expone un contrato de consulta de auditoría para operadores. No se muestran registros inventados."
      missing={[
        'Endpoint de consulta de AuditLog con filtros por actor, acción y empresa',
        'Paginación y detalle de metadatos sin secretos',
        'Exportación controlada para revisión',
        'Retención definida por política (hoy bloqueada por decisión legal)',
      ]}
    />
  );
}
