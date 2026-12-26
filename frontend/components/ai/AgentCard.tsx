'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import type { AiAgent } from '@/lib/shared/ai-api';
import { Bot, ChevronRight, Pencil, Trash2 } from 'lucide-react';
import Link from 'next/link';

interface AgentCardProps {
  agent: AiAgent;
  phoneLineCount?: number;
  onEdit: (agent: AiAgent) => void;
  onToggle: (agent: AiAgent) => void;
  onDelete: (agent: AiAgent) => void;
}

const PROVIDER_COLOR: Record<string, string> = {
  openai: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20',
  anthropic: 'bg-orange-500/10 text-orange-600 border-orange-500/20',
};

export function AgentCard({
  agent,
  phoneLineCount = 0,
  onEdit,
  onToggle,
  onDelete,
}: AgentCardProps) {
  const providerClass =
    PROVIDER_COLOR[agent.provider] ?? 'bg-muted text-muted-foreground border-border';

  return (
    <article className="flex min-w-0 flex-col rounded-xl border border-border bg-card shadow-sm transition-all hover:shadow-md">
      <div className="flex flex-col gap-4 p-4">
        <div className="flex min-h-11 items-center gap-3">
          <div
            className={`flex size-10 shrink-0 items-center justify-center rounded-lg border ${providerClass}`}
          >
            <Bot className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="line-clamp-2 text-sm leading-snug font-semibold wrap-anywhere">
              {agent.name}
            </h2>
            <code
              className="mt-0.5 block truncate font-mono text-xs text-muted-foreground"
              title={agent.slug}
            >
              {agent.slug}
            </code>
          </div>
          <Switch
            checked={agent.isActive}
            onCheckedChange={() => onToggle(agent)}
            aria-label={agent.isActive ? 'Desactivar' : 'Activar'}
            className="relative before:absolute before:inset-x-[-6px] before:inset-y-[-13px]"
          />
        </div>

        {agent.description && (
          <p className="line-clamp-2 text-sm leading-relaxed wrap-anywhere text-muted-foreground">
            {agent.description}
          </p>
        )}

        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          <Badge variant="outline" className={providerClass}>
            {agent.provider === 'openai' ? 'OpenAI' : 'Anthropic'}
          </Badge>
          <code className="min-w-0 font-mono text-xs leading-relaxed wrap-anywhere">
            {agent.model}
          </code>
        </div>

        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs leading-relaxed text-muted-foreground tabular-nums empty:hidden">
          {agent.temperature !== undefined && agent.temperature !== null && (
            <span>T: {agent.temperature}</span>
          )}
          {agent.maxTokens !== undefined && agent.maxTokens !== null && (
            <span>{agent.maxTokens} tok</span>
          )}
          {phoneLineCount > 0 && (
            <span>
              {phoneLineCount === 1 ? '1 línea asignada' : `${phoneLineCount} líneas asignadas`}
            </span>
          )}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-x-2 border-t px-2 py-1">
        <Button asChild variant="ghost" className="h-11 flex-1 justify-start">
          <Link href={`/admin/ai/agents/${agent.id}`}>
            Ver detalle
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </Button>
        <div className="ml-auto flex items-center">
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            onClick={() => onEdit(agent)}
            aria-label="Editar agente"
          >
            <Pencil className="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onDelete(agent)}
            aria-label="Eliminar agente"
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </article>
  );
}
