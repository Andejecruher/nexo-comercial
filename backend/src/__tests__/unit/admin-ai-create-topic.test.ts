/**
 * Unit tests: AdminAiController.createTopic
 *
 * Verifies the nested tools.create uses Prisma relation connects
 * (tool + tenant) instead of bare scalar FKs, which fails at runtime.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const TOOL_A = '22222222-2222-4222-8222-222222222222';
const TOOL_B = '33333333-3333-4333-8333-333333333333';

jest.mock('../../database/tenant-context', () => ({
  requireTenantId: () => TENANT_ID,
}));

const mockRepo = {
  findTopicBySlug: jest.fn(async (_slug: string): Promise<{ id: string } | null> => null),
  findPromptById: jest.fn(async (_id: string): Promise<{ id: string } | null> => null),
  createTopic: jest.fn(async (data: Record<string, unknown>) => ({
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

  it('connects tools and tenant in tools.create instead of passing toolId', async () => {
    const req = {
      body: { slug: 'ventas', name: 'Ventas', toolIds: [TOOL_A, TOOL_B] },
    } as never;
    const res = makeRes();

    await controller.createTopic(req, res as never, next as never);

    expect(next).not.toHaveBeenCalled();
    expect(mockRepo.createTopic).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        slug: 'ventas',
        name: 'Ventas',
        tools: {
          create: [
            {
              tool: { connect: { id: TOOL_A } },
              tenant: { connect: { id: TENANT_ID } },
              sortOrder: 10,
            },
            {
              tool: { connect: { id: TOOL_B } },
              tenant: { connect: { id: TENANT_ID } },
              sortOrder: 20,
            },
          ],
        },
      }),
    );

    const createArg = mockRepo.createTopic.mock.calls[0][0] as {
      tools: { create: Array<Record<string, unknown>> };
    };
    expect(createArg.tools.create[0]).not.toHaveProperty('toolId');
    expect(res.statusCode).toBe(201);
  });

  it('omits tools.create when no toolIds are provided', async () => {
    const req = { body: { slug: 'ventas', name: 'Ventas' } } as never;
    const res = makeRes();

    await controller.createTopic(req, res as never, next as never);

    expect(next).not.toHaveBeenCalled();
    const createArg = mockRepo.createTopic.mock.calls[0][0] as Record<string, unknown>;
    expect(createArg).not.toHaveProperty('tools');
  });
});
