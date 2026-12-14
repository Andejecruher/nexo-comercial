/**
 * Servicio de consulta de agentes IA para la bandeja de conversaciones (inbox).
 * Expone los agentes ACTIVOS con sus líneas para poblar el filtro "Atendido por bot".
 * La atención por bot se deriva línea → agente (relación 1:1), sin conversaciones.bot_id.
 */
import type { PrismaService } from './prisma.service';

export type AiAgentLineDto = { id: string; name: string };
export type AiAgentListItem = { id: string; name: string; lines: AiAgentLineDto[] };

export class AiAgentsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Lista agentes activos con sus líneas asignadas.
   * `lineId` (opcional) restringe el resultado a los agentes de esa línea.
   *
   * Phase 2.8B containment: the route has no TenantContext, so it only exposes
   * the historical partition. Tenant-owned agents and lines are never returned
   * here; a tenant-aware inbox filter requires its own contextualized route.
   */
  async listActiveAgents(lineId?: string): Promise<AiAgentListItem[]> {
    const historicalLine = { tenantId: null };
    const agents = await this.prisma.aiAgent.findMany({
      where: {
        isActive: true,
        ownerScope: 'platform_historical',
        ...(lineId ? { communicationLines: { some: { id: lineId, ...historicalLine } } } : {}),
      },
      select: {
        id: true,
        name: true,
        communicationLines: {
          where: { ...historicalLine, ...(lineId ? { id: lineId } : {}) },
          select: { id: true, displayName: true },
          orderBy: { displayName: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    return agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      lines: agent.communicationLines.map((line) => ({ id: line.id, name: line.displayName })),
    }));
  }
}
