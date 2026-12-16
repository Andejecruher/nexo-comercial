import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformSettingsPage() {
  return (
    <PlatformModulePending
      title="Configuración de plataforma"
      phase="Phase 3"
      description="La configuración operativa de la instalación vive hoy en variables de entorno validadas al arrancar. No se crea un panel que escriba configuración sin un contrato de backend versionado y auditado."
      missing={[
        'Contrato de configuración editable en caliente vs. por entorno',
        'Validación y auditoría de cada cambio',
        'Separación entre configuración local de desarrollo y productiva',
        'Recarga segura sin reinicio donde aplique',
      ]}
    />
  );
}
