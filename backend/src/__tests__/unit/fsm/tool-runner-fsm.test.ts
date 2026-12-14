import { ToolRunner } from '../../../ai/runners/tool.runner';
import type { AiExecutionAuthorization } from '../../../ai/security/ai-execution-authorization';

describe('ToolRunner execution boundary', () => {
  it.each([
    'closeConversation',
    'escalateToHuman',
    'assignDepartment',
    'confirmCitizenRegistration',
    'sendMessage',
  ])(
    'does not dispatch %s using only a conversation context or a prompt advertisement',
    async (name) => {
      const invoke = jest.fn();
      const runner = new ToolRunner({ invoke } as unknown as AiExecutionAuthorization);
      const proposal = { id: 'provider-tool-id', name, input: { conversationId: 'target' } };
      const advertised = [
        {
          id: 'tool',
          name,
          kind: 'internal' as const,
          description: '',
          timeoutMs: 1,
          allowlistDomains: [],
        },
      ];
      await expect(runner.execute('run', proposal, advertised)).resolves.toMatchObject({
        error: 'AI_TOOL_DENIED',
      });
      await expect(
        runner.execute('run', proposal, advertised, {
          conversationId: 'target',
          correlationId: 'test',
        }),
      ).resolves.toMatchObject({ error: 'AI_TOOL_DENIED' });
      expect(invoke).not.toHaveBeenCalled();
    },
  );
});
