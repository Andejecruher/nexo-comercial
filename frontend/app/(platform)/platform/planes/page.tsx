import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformPlansPage() {
  return (
    <PlatformModulePending
      title="Planes"
      phase="Phase 4"
      description="Todavía no existe un modelo de planes comerciales en el backend. Las capacidades por empresa se administran hoy desde el detalle de cada empresa, sin asociarlas a un plan."
      missing={[
        'Modelo Plan con límites y capacidades incluidas',
        'CRUD de planes y versionado de precios',
        'Asignación de plan a una empresa con vigencia',
        'Reglas de cambio de plan y prorrateo',
      ]}
    />
  );
}
