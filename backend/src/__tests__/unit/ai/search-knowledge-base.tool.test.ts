import { SearchKnowledgeBaseTool } from '../../../ai/tools/search-knowledge-base.tool';
import { ToolExecutionContext } from '../../../ai/core/tool-execution-context';
import { KnowledgeRepository } from '../../../repositories/knowledge.repository';
import { PrismaService } from '../../../services/prisma.service';
import { runWithTenant } from '../../../database/tenant-context';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const session: ToolExecutionContext = {
  tenantId: TENANT_A,
  conversationId: 'conv-a',
  citizenId: 'cit-a',
  phone: '525512345678',
};

type ArticleRow = {
  id: string;
  title: string;
  category: string;
  content: string;
  keywords: string[];
  updatedAt: Date;
};

function article(overrides: Partial<ArticleRow> & { id: string }): ArticleRow {
  return {
    title: 'Artículo',
    category: 'faq',
    content: 'Contenido del artículo',
    keywords: [],
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function fixture(rows: ArticleRow[], tenantRows: Record<string, ArticleRow[]>) {
  const findMany = jest.fn().mockImplementation((args: { where: { tenantId?: string } }) => {
    const tenantId = args.where?.tenantId;
    const pool = tenantRows[tenantId ?? ''] ?? [];
    return Promise.resolve(pool);
  });
  const prisma = { knowledgeArticle: { findMany } };
  const repo = new KnowledgeRepository(prisma as unknown as PrismaService);
  const tool = new SearchKnowledgeBaseTool(repo);
  return { tool, findMany, prisma };
}

describe('SearchKnowledgeBaseTool', () => {
  it('filtra por categoría y devuelve snippet truncado a 600 caracteres', async () => {
    const longContent = 'a'.repeat(2000);
    const { tool } = fixture(
      [],
      {
        [TENANT_A]: [
          article({
            id: 'a-1',
            title: 'Política de garantía',
            category: 'policies',
            content: longContent,
            keywords: ['garantia'],
          }),
        ],
      },
    );

    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'garantia', category: 'policies' }, session),
    )) as { found: boolean; results: Array<{ snippet: string; category: string }> };

    expect(result.found).toBe(true);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].category).toBe('policies');
    expect(result.results[0].snippet.length).toBe(601);
    expect(result.results[0].snippet.endsWith('…')).toBe(true);
  });

  it('aplica el filtro de topicId incluyendo artículos generales (topicId null)', async () => {
    const { tool, findMany } = fixture(
      [],
      {
        [TENANT_A]: [article({ id: 'a-1' }), article({ id: 'a-2' })],
      },
    );

    await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'envio' }, { ...session, topicId: 'topic-1' }),
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT_A);
    expect(where.isPublished).toBe(true);
    // El segundo miembro de AND debe incluir el OR topicId / null.
    expect(where.AND[1].OR).toEqual([{ topicId: 'topic-1' }, { topicId: null }]);
  });

  it('aísla entre Tenant A y Tenant B', async () => {
    const { tool } = fixture(
      [],
      {
        [TENANT_A]: [article({ id: 'a-1', title: 'Horario A' })],
        [TENANT_B]: [article({ id: 'b-1', title: 'Horario B' })],
      },
    );

    const resultA = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'horario' }, session),
    )) as { results: Array<{ id: string }> };
    const resultB = (await runWithTenant(TENANT_B, () =>
      tool.execute({ query: 'horario' }, { ...session, tenantId: TENANT_B }),
    )) as { results: Array<{ id: string }> };

    expect(resultA.results.map((r) => r.id)).toEqual(['a-1']);
    expect(resultB.results.map((r) => r.id)).toEqual(['b-1']);
  });

  it('devuelve found false sin resultados', async () => {
    const { tool } = fixture([], { [TENANT_A]: [] });
    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ query: 'nada' }, session),
    )) as { found: boolean; results: unknown[] };
    expect(result.found).toBe(false);
    expect(result.results).toEqual([]);
  });
});
