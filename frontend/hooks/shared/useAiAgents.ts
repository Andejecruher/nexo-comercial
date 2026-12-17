'use client';

import { messagingApi, type AiAgentSummaryApi } from '@/lib/shared/messaging-api';
import { authStorage } from '@/lib/shared/auth-storage';
import { hasPanelAccess } from '@/lib/shared/panel-access';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { useEffect, useState } from 'react';

/**
 * Lista de agentes IA activos, compartida por la bandeja y el modal de
 * notificaciones (fuente única de opciones del ConversationFilter).
 *
 * En una sesión de empresa (propietario sin rol de panel) no se consulta la
 * ruta global `/ai-agents`: la ejecución de IA sigue diferida y ese endpoint es
 * de personal de plataforma (403 para propietarios). El personal mantiene el
 * comportamiento anterior aunque tenga una empresa seleccionada.
 */
export function useAiAgents() {
  const [aiAgents, setAiAgents] = useState<AiAgentSummaryApi[]>([]);
  const tenantId = useTenantWorkspaceStore((state) => state.tenantId);

  useEffect(() => {
    // The decision is role-based, not selection-based: an owner has no panel
    // role even before the workspace finishes selecting, so the global route
    // is never attempted in that session.
    const user = authStorage.getUser();
    if (user !== undefined && !hasPanelAccess(user.roles)) {
      setAiAgents([]);
      return;
    }
    let cancelled = false;
    void messagingApi.getAiAgents().then((result) => {
      if (!cancelled && result.ok) setAiAgents(result.data.agents);
    });
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  return aiAgents;
}
