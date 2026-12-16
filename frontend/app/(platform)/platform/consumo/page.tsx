import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformUsagePage() {
  return (
    <PlatformModulePending
      title="Consumo"
      phase="Phase 4"
      description="Existe un ledger técnico de uso para presupuestos de IA, pero todavía no hay un contrato de consumo comercial por empresa (mensajes, contactos, almacenamiento) pensado para facturación."
      missing={[
        'Medición de consumo por empresa y dimensión',
        'Agregados por período consultables desde plataforma',
        'Límites por plan y alertas de exceso',
        'Exposición del consumo a cada empresa en su workspace',
      ]}
    />
  );
}
