import { AgentCard } from '@/components/ai/AgentCard';
import type { AiAgent } from '@/lib/shared/ai-api';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const agent: AiAgent = {
  id: 'agent-1',
  slug: 'atencion',
  name: 'Atención ciudadana',
  description: 'Resuelve preguntas sobre trámites municipales.',
  provider: 'openai',
  model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  temperature: 0,
  maxTokens: 2048,
  isActive: false,
  metadata: {},
  createdAt: '',
  updatedAt: '',
};

describe('AgentCard', () => {
  it('keeps details and management actions available on an inactive card', () => {
    const onEdit = vi.fn();
    const onToggle = vi.fn();
    const onDelete = vi.fn();
    render(
      <AgentCard
        agent={agent}
        phoneLineCount={1}
        onEdit={onEdit}
        onToggle={onToggle}
        onDelete={onDelete}
      />,
    );

    expect(screen.getByText(agent.name)).toBeInTheDocument();
    expect(screen.getByText(agent.model)).toBeInTheDocument();
    expect(screen.getByText('T: 0')).toBeInTheDocument();
    expect(screen.getByText('2048 tok')).toBeInTheDocument();
    expect(screen.getByText('1 línea asignada')).toBeInTheDocument();

    const detail = screen.getByRole('link', { name: 'Ver detalle' });
    expect(detail).toHaveAttribute('href', '/admin/ai/agents/agent-1');
    expect(within(detail).queryByRole('button')).not.toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: 'Activar' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Editar agente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar agente' }));
    expect(onToggle.mock.calls).toEqual([[agent]]);
    expect(onEdit.mock.calls).toEqual([[agent]]);
    expect(onDelete.mock.calls).toEqual([[agent]]);
  });
});
