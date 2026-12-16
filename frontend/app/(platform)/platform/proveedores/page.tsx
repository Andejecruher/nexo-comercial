import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformProvidersPage() {
  return (
    <PlatformModulePending
      title="Proveedores"
      phase="Fase diferida (IA)"
      description="Los proveedores reales (IA, WhatsApp, correo, almacenamiento, secretos) permanecen bloqueados por los gates comerciales existentes. Desde plataforma solo se puede consultar el estado nominal configurado; no se habilita ningún proveedor desde esta pantalla."
      missing={[
        'Registro de proveedores con estado de salud verificable',
        'Credenciales por proveedor fuera del código y rotables',
        'Pruebas de conexión sin enviar mensajes ni gastos reales',
        'Aprobaciones comerciales vigentes (ver COMMERCIAL_ROLLOUT_BLOCKERS.md)',
      ]}
    />
  );
}
