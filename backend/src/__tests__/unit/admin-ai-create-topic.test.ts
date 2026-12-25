/**
 * Unit tests: AdminAiController.createTopic
 *
 * The controller forwards requested IDs to the repository, which validates
 * tenant ownership and creates the topic and its links as one operation.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const TOOL_A = '22222222-2222-4222-8222-222222222222';
const TOOL_B = '33333333-3333-4333-8333-333333333333';

const mockRepo = {
  findTopicBySlug: jest.fn(async (_slug: string): Promise<{ id: string } | null> => null),
  findPromptById: jest.fn(async (_id: string): Promise<{ id: string } | null> => null),
  createTopic: jest.fn(async (data: Record<string, unknown>, _toolIds?: string[]) => ({
    ...data,
    id: 'topic-1',
    slug: 'ventas',
    name: 'Ventas',
    description: null,
    systemPromptId: null,
    matcherKeywords: [],
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    tools: [],
    systemPrompt: null,
  })),
};

jest.mock('../../repositories/admin-ai.repository', () => ({
  AdminAiRepository: jest.fn().mockImplementation(() => mockRepo),
}));

import { AdminAiController } from '../../controllers/admin-ai.controller';

function makeRes() {
  const res: {
    statusCode?: number;
    body?: unknown;
    status: (code: number) => typeof res;
    json: (payload: unknown) => typeof res;
  } = {
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('AdminAiController.createTopic', () => {
  let controller: AdminAiController;
  let next: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo.findTopicBySlug.mockResolvedValue(null);
    mockRepo.findPromptById.mockResolvedValue(null);
    controller = new AdminAiController({} as never);
    next = jest.fn();
  });

  it('forwards tool IDs separately to the tenant-scoped repository', async () => {
    const req = {
      body: { slug: 'ventas', name: 'Ventas', toolIds: [TOOL_A, TOOL_B] },
    } as never;
    const res = makeRes();

    await controller.createTopic(req, res as never, next as never);

    expect(next).not.toHaveBeenCalled();
    expect(mockRepo.createTopic).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'ventas',
        name: 'Ventas',
      }),
      [TOOL_A, TOOL_B],
    );

    expect(mockRepo.createTopic.mock.calls[0][0]).not.toHaveProperty('tenantId');
    expect(mockRepo.createTopic.mock.calls[0][0]).not.toHaveProperty('tools');
    expect(res.statusCode).toBe(201);
  });

  it('does not request any links when no toolIds are provided', async () => {
    const req = { body: { slug: 'ventas', name: 'Ventas' } } as never;
    const res = makeRes();

    await controller.createTopic(req, res as never, next as never);

    expect(next).not.toHaveBeenCalled();
    expect(mockRepo.createTopic.mock.calls[0][1]).toBeUndefined();
    expect(res.statusCode).toBe(201);
  });
});
