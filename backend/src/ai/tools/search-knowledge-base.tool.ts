/**
 * SearchKnowledgeBaseTool — internal AI tool (Fase 3).
 *
 * Busca en la base de conocimiento oficial del negocio (preguntas frecuentes,
 * horarios, sucursales, políticas de envío/devolución/garantías, métodos de
 * pago). El tópico se lee del contexto de sesión del servidor, nunca del modelo.
 *
 * Contrato: execute(input: unknown, context?): Promise<unknown>
 * No lanza — devuelve error estructurado { error } o el resultado de la búsqueda.
 */
import { z } from 'zod';
import {
  KnowledgeRepository,
  type KnowledgeCategory,
} from '../../repositories/knowledge.repository';
import { requireToolExecutionContext, ToolExecutionContext } from '../core/tool-execution-context';

export const searchKnowledgeBaseSchema = z.object({
  query: z.string().trim().min(1).max(200),
  category: z
    .enum(['faq', 'policies', 'shipping', 'payments', 'locations', 'hours', 'general'])
    .optional(),
  limit: z.number().int().min(1).max(5).default(3),
});

export type SearchKnowledgeBaseInput = z.infer<typeof searchKnowledgeBaseSchema>;

export class SearchKnowledgeBaseTool {
  readonly key = 'searchKnowledgeBase';

  constructor(private readonly knowledge: KnowledgeRepository) {}

  async execute(input: unknown, context?: ToolExecutionContext): Promise<unknown> {
    const session = requireToolExecutionContext(context);
    const parsed = searchKnowledgeBaseSchema.safeParse(input);
    if (!parsed.success) {
      return { error: 'INVALID_INPUT', details: parsed.error.issues };
    }

    const { query, category, limit } = parsed.data;

    try {
      const results = await this.knowledge.searchPublished({
        query,
        limit,
        ...(category !== undefined ? { category: category as KnowledgeCategory } : {}),
        ...(session.topicId !== undefined ? { topicId: session.topicId } : {}),
      });

      return {
        found: results.length > 0,
        results: results.map((hit) => ({
          id: hit.id,
          title: hit.title,
          category: hit.category,
          snippet: hit.snippet,
          updatedAt: hit.updatedAt.toISOString(),
        })),
        guidance:
          'Responde únicamente con la información oficial de los artículos encontrados. Si no hay resultados, indica que no encontraste información oficial y no inventes datos.',
      };
    } catch (error) {
      return {
        error: 'KNOWLEDGE_SEARCH_FAILED',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
