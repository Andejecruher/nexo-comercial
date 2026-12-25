import { AssignDepartmentV2Tool as AssignTool } from '../../ai/tools/assign-department-v2.tool';
import { EscalateToHumanTool as EscalateTool } from '../../ai/tools/escalate-to-human.tool';
import { ToolExecutionContext } from '../../ai/core/tool-execution-context';
import { runWithTenant } from '../../database/tenant-context';

export const TOOL_TEST_SESSION: ToolExecutionContext = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  conversationId: 'conv-1',
  citizenId: 'contact-1',
  phone: '525512345678',
};

/**
 * Adaptador exclusivo de fixtures históricas de negocio.
 * Separa el sobre de sesión del input antes de invocar la API real.
 * Las pruebas de identidad usan las tools reales directamente, sin este adaptador.
 */
function splitFixture(fixture: unknown) {
  if (!fixture || typeof fixture !== 'object') {
    return { input: fixture, session: TOOL_TEST_SESSION };
  }
  const { conversationId, ...input } = fixture as Record<string, unknown>;
  return {
    input,
    session: {
      ...TOOL_TEST_SESSION,
      conversationId: typeof conversationId === 'string' ? conversationId : 'conv-1',
    },
  };
}

export class AssignDepartmentV2Tool extends AssignTool {
  override execute(fixture: unknown): Promise<unknown> {
    const { input, session } = splitFixture(fixture);
    return runWithTenant(session.tenantId, () => super.execute(input, session));
  }
}

export class EscalateToHumanTool extends EscalateTool {
  override execute(fixture: unknown): Promise<unknown> {
    const { input, session } = splitFixture(fixture);
    return runWithTenant(session.tenantId, () => super.execute(input, session));
  }
}
