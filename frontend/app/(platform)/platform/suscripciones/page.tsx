import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformSubscriptionsPage() {
  return (
    <PlatformModulePending
      title="Suscripciones"
      phase="Phase 4"
      description="No hay suscripciones ni facturación implementadas: no se registran pagos, períodos de gracia ni vencimientos. Esta pantalla no debe simular una suscripción inexistente."
      missing={[
        'Modelo Subscription por empresa con estado y período',
        'Integración de pago (proveedor por definir) sin pagos reales en local',
        'Facturas y documentos de cobro',
        'Política de suspensión por falta de pago coordinada con Tenant.status',
      ]}
    />
  );
}
