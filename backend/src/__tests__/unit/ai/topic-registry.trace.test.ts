import { describe, expect, it, jest } from '@jest/globals';
import { TopicRegistry } from '../../../ai/registry/topic.registry';

function link(slug: string, isDefault: boolean) {
  return {
    isDefault,
    topic: {
      id: slug,
      slug,
      isActive: true,
      matcherKeywords: slug === 'information' ? ['Trámites', 'Otra palabra'] : [],
      systemPrompt: { id: 'system', content: 'system prompt', isActive: true, version: 5 },
    },
    prompt: { id: 'override', content: 'override', isActive: isDefault, version: 9 },
  };
}

describe('TopicRegistry routing provenance', () => {
  it('distinguishes FSM priority, explicit preference, keyword, default and first active', async () => {
    const defaultLink = link('registration', true);
    const information = link('information', false);
    const findMany = jest.fn(async () => [information, defaultLink]);
    const registry = new TopicRegistry({ aiAgentTopic: { findMany } } as never);
    const input = { agentId: 'agent', messageText: 'TRÁMITES' };
    await expect(
      registry.resolve({ ...input, flowState: 'REGISTERING', preferredTopicSlug: 'information' }),
    ).resolves.toMatchObject({
      topicSlug: 'registration',
      routingReason: 'fsm_registering',
      promptSource: 'agent_topic',
      promptVersion: 9,
    });
    await expect(
      registry.resolve({ ...input, preferredTopicSlug: 'registration' }),
    ).resolves.toMatchObject({ routingReason: 'explicit_preference', promptId: 'override' });
    await expect(registry.resolve(input)).resolves.toMatchObject({
      topicSlug: 'information',
      routingReason: 'keyword_match',
      matchedKeyword: 'Trámites',
      promptSource: 'topic_system',
      promptVersion: 5,
    });
    await expect(registry.resolve({ ...input, messageText: 'Hola' })).resolves.toMatchObject({
      routingReason: 'default_topic',
      topicSlug: 'registration',
    });
    findMany.mockResolvedValueOnce([information]);
    await expect(registry.resolve({ ...input, messageText: 'Hola' })).resolves.toMatchObject({
      routingReason: 'first_active',
      topicSlug: 'information',
    });
  });
});
