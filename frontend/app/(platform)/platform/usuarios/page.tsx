import { PlatformModulePending } from '@/components/platform/platform-module-pending';

export default function PlatformUsersPage() {
  return (
    <PlatformModulePending
      title="Usuarios de plataforma"
      phase="Phase 3"
      description="La gestión global de usuarios (invitaciones, roles de plataforma, sesiones) todavía no tiene un contrato de administración tenant-aware. Los usuarios de cada empresa se administran desde su propio workspace."
      missing={[
        'Listado y detalle de usuarios globales con paginación',
        'Alta, desactivación y revocación de sesiones desde plataforma',
        'Membresías por empresa visibles para el operador',
        'Auditoría de cambios de membresía y rol',
      ]}
    />
  );
}
