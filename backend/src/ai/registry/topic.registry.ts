import { PrismaService } from '../../services/prisma.service';

export interface ResolvedTopicPrompt {
  topicId: string;
  topicSlug: string;
  promptId: string;
  promptContent: string;
  promptVersion: number;
  promptSource: 'agent_topic' | 'topic_system';
  routingReason:
    | 'fsm_registering'
    | 'keyword_match'
    | 'explicit_preference'
    | 'default_topic'
    | 'first_active';
  matchedKeyword?: string;
}

type ActivePrompt = Pick<
  ResolvedTopicPrompt,
  'promptId' | 'promptContent' | 'promptVersion' | 'promptSource'
>;
type PromptCandidate = { id: string; content: string; version: number; isActive: boolean };

export class TopicRegistry {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(input: {
    agentId: string;
    messageText: string;
    preferredTopicSlug?: string;
    /**
     * Estado FSM actual. Durante REGISTERING se fuerza el topic por defecto
     * (registro) para que una palabra clave informativa no desvíe el flujo.
     */
    flowState?: string;
  }): Promise<ResolvedTopicPrompt | undefined> {
    const getActivePrompt = (link: {
      prompt: PromptCandidate | null;
      topic: {
        isActive: boolean;
        systemPrompt: PromptCandidate | null;
      };
    }): ActivePrompt | undefined => {
      if (!link.topic.isActive) {
        return undefined;
      }

      if (link.prompt?.isActive) {
        return {
          promptId: link.prompt.id,
          promptContent: link.prompt.content,
          promptVersion: link.prompt.version,
          promptSource: 'agent_topic',
        };
      }

      if (link.topic.systemPrompt?.isActive) {
        return {
          promptId: link.topic.systemPrompt.id,
          promptContent: link.topic.systemPrompt.content,
          promptVersion: link.topic.systemPrompt.version,
          promptSource: 'topic_system',
        };
      }

      return undefined;
    };

    const links = await this.prisma.aiAgentTopic.findMany({
      where: { agentId: input.agentId, isActive: true },
      include: {
        topic: {
          include: {
            systemPrompt: true,
          },
        },
        prompt: true,
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });

    if (links.length === 0) {
      return undefined;
    }

    // Durante el registro: ignorar matcher por keywords y usar el topic por
    // defecto (registro). Esto impide que una consulta informativa hecha a
    // media captura desvíe el flujo a otro topic.
    if (input.flowState === 'REGISTERING') {
      const registrationLink =
        links.find((link) => link.isDefault && getActivePrompt(link)) ??
        links.find((link) => getActivePrompt(link));

      const registrationPrompt = registrationLink ? getActivePrompt(registrationLink) : undefined;
      if (registrationLink && registrationPrompt) {
        return {
          topicId: registrationLink.topic.id,
          topicSlug: registrationLink.topic.slug,
          ...registrationPrompt,
          routingReason: 'fsm_registering',
        };
      }
    }

    const byPreferred = input.preferredTopicSlug
      ? links.find((link) => link.topic.slug === input.preferredTopicSlug && link.topic.isActive)
      : undefined;

    const preferredPrompt = byPreferred ? getActivePrompt(byPreferred) : undefined;

    if (byPreferred && preferredPrompt) {
      return {
        topicId: byPreferred.topic.id,
        topicSlug: byPreferred.topic.slug,
        ...preferredPrompt,
        routingReason: 'explicit_preference',
      };
    }

    const normalizedText = input.messageText.toLowerCase();
    for (const link of links) {
      const keywordPrompt = getActivePrompt(link);
      if (!keywordPrompt) continue;
      const matchedKeyword = link.topic.matcherKeywords.find((keyword) =>
        normalizedText.includes(keyword.toLowerCase()),
      );
      if (matchedKeyword !== undefined) {
        return {
          topicId: link.topic.id,
          topicSlug: link.topic.slug,
          ...keywordPrompt,
          routingReason: 'keyword_match',
          matchedKeyword,
        };
      }
    }

    const fallback =
      links.find((link) => link.isDefault && getActivePrompt(link)) ??
      links.find((link) => getActivePrompt(link));

    if (!fallback) {
      return undefined;
    }

    const fallbackPrompt = getActivePrompt(fallback);
    if (!fallbackPrompt) {
      return undefined;
    }

    return {
      topicId: fallback.topic.id,
      topicSlug: fallback.topic.slug,
      ...fallbackPrompt,
      routingReason: fallback.isDefault ? 'default_topic' : 'first_active',
    };
  }
}
