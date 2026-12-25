import { Prisma } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';
import { requireTenantId } from '../database/tenant-context';

export type KnowledgeCategory =
  | 'faq'
  | 'policies'
  | 'shipping'
  | 'payments'
  | 'locations'
  | 'hours'
  | 'general';

export interface KnowledgeSearchParams {
  query: string;
  category?: KnowledgeCategory;
  topicId?: string;
  limit?: number;
}

export interface KnowledgeSearchHit {
  id: string;
  title: string;
  category: string;
  snippet: string;
  updatedAt: Date;
}

const SNIPPET_MAX = 600;
/** Tope de filas a leer antes de rankear en memoria (evita escanear la KB entera). */
const SCORE_POOL = 100;

function truncateSnippet(content: string): string {
  if (content.length <= SNIPPET_MAX) return content;
  return `${content.slice(0, SNIPPET_MAX).trimEnd()}…`;
}

/**
 * Repositorio de la base de conocimiento. Todas las lecturas exigen
 * `requireTenantId()` de forma explícita; la extensión Prisma es defensa en
 * profundidad, nunca el único guardián.
 */
export class KnowledgeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async searchPublished(params: KnowledgeSearchParams): Promise<KnowledgeSearchHit[]> {
    const tenantId = requireTenantId();
    const query = params.query.trim();
    const limit = params.limit ?? 3;

    const search = { contains: query, mode: 'insensitive' as const };
    const keywordVariants = [query, query.toLowerCase(), query.toUpperCase()];

    const where: Prisma.KnowledgeArticleWhereInput = {
      tenantId,
      isPublished: true,
      ...(params.category !== undefined ? { category: params.category } : {}),
      AND: [
        {
          OR: [
            { title: search },
            { content: search },
            { keywords: { hasSome: keywordVariants } },
          ],
        },
        // Si el tópico es conocido, se incluyen los artículos generales (topicId null)
        // y los acotados a ese tópico; nunca los de otro tópico.
        ...(params.topicId !== undefined
          ? [{ OR: [{ topicId: params.topicId }, { topicId: null }] }]
          : []),
      ],
    };

    const rows = await this.prisma.knowledgeArticle.findMany({
      where,
      take: SCORE_POOL,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        category: true,
        content: true,
        keywords: true,
        updatedAt: true,
      },
    });

    const lower = query.toLowerCase();
    const scored = rows
      .map((row) => {
        // Prioriza coincidencias en título/keywords por sobre el contenido.
        let score = 0;
        if (row.title.toLowerCase().includes(lower)) score += 3;
        if (row.keywords.some((keyword) => keyword.toLowerCase().includes(lower))) score += 2;
        if (row.content.toLowerCase().includes(lower)) score += 1;
        return { row, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit).map(({ row }) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      snippet: truncateSnippet(row.content),
      updatedAt: row.updatedAt,
    }));
  }
}
