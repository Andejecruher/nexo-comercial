'use client';

import type { ReactNode } from 'react';
import { AccessDeniedState } from '@/components/shared/access-control/AccessDeniedState';
import { Building2, Loader2, PowerOff } from 'lucide-react';
import { useTenantGate, describeTenantError } from '@/hooks/workspace/use-tenant-data';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';

/**
 * Gate for a tenant-scoped workspace module. Renders the module only when a
 * tenant context is ready, the capability is enabled and a read permission
 * exists. Every closed state is explicit — never a global fallback, never
 * mock data. Backend authorization still applies on every request.
 */
export function TenantModuleGate({
  moduleLabel,
  capabilityEnabled,
  canRead,
  children,
}: {
  moduleLabel: string;
  capabilityEnabled: boolean;
  canRead: boolean;
  children: ReactNode;
}) {
  const gate = useTenantGate({ capabilityEnabled, canRead });

  if (gate.state === 'ready') return <>{children}</>;

  if (gate.state === 'capability-disabled') {
    return (
      <Empty className="min-h-[320px]">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PowerOff />
          </EmptyMedia>
          <EmptyTitle>{moduleLabel} no está habilitado</EmptyTitle>
          <EmptyDescription>
            El módulo no está habilitado para la empresa seleccionada. Un administrador de
            plataforma puede habilitarlo desde la administración central.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (gate.state === 'forbidden') {
    return (
      <AccessDeniedState
        title="Sin permiso para esta sección"
        description={`Tu usuario no cuenta con el permiso de lectura de ${moduleLabel} en la empresa seleccionada.`}
      />
    );
  }

  if (gate.state === 'no-tenant') {
    return (
      <Empty className="min-h-[320px]">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Building2 />
          </EmptyMedia>
          <EmptyTitle>Sin empresa seleccionada</EmptyTitle>
          <EmptyDescription>
            {gate.error
              ? describeTenantError(gate.error)
              : 'Seleccioná una empresa desde el selector del encabezado para ver esta sección.'}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <Empty className="min-h-[320px]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Loader2 className="animate-spin" />
        </EmptyMedia>
        <EmptyTitle>Cargando empresa…</EmptyTitle>
        <EmptyDescription>Verificando tu acceso al workspace.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function TenantErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Empty className="min-h-[240px]">
      <EmptyHeader>
        <EmptyTitle>No se pudieron cargar los datos</EmptyTitle>
        <EmptyDescription>{describeTenantError(message)}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="outline" onClick={onRetry}>
            Reintentar
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export function TenantEmptyState({ title, description }: { title: string; description: string }) {
  return (
    <Empty className="min-h-[240px]">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
