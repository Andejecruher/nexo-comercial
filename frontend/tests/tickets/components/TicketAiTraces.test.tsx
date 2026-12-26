import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TicketAiTraces } from '@/components/tickets/TicketAiTraces';
import type { TicketTraceRun, TicketTraceStep } from '@/lib/tickets/ai-traces-api';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/shared/api-client', () => ({ apiClient: { get } }));

const step = (
  sequenceOrder: number,
  stepType: string,
  metadata: TicketTraceStep['metadata'],
  extra: Partial<Pick<TicketTraceStep, 'status' | 'name' | 'iteration' | 'durationMs'>> = {},
): TicketTraceStep => ({
  id: `step-${sequenceOrder}`,
  sequenceOrder,
  stepType,
  status: 'ok',
  iteration: null,
  startedAt: '2026-12-25T18:00:00Z',
  durationMs: null,
  metadata,
  ...extra,
});

const fullRun = {
  id: 'run',
  status: 'completed',
  model: 'gpt-test',
  provider: 'openai',
  createdAt: '2026-12-25T18:00:00Z',
  totalDurationMs: 42,
  totalTokens: 123,
  toolCallsCount: 2,
  inputMessage: '  Hola\n  ¿Seguimos?',
  promptSnapshot: 'Instrucciones del agente',
  modelResponse: 'Texto generado',
  deliveredMessage: 'Mensaje real de WhatsApp',
  deliveryStatus: 'read',
  steps: [
    step(1, 'routing', {
      topicSlug: 'servicios',
      routingReason: 'keyword_match',
      promptVersion: 3,
    }),
    step(
      2,
      'llm_call',
      {
        reportedModel: 'gpt-iteración',
        totalTokens: 27,
        finishReason: 'tool_calls',
        messagesSent: [
          { role: 'user', contentPreview: 'Primero' },
          { role: 'tool', contentPreview: 'Segundo', toolCallId: 'ref', toolName: 'buscar' },
        ],
        toolsOffered: ['buscar'],
        reasoning: 'Detalle del razonamiento',
        assistantText: 'Salida antes de llamar la herramienta',
        toolCallsRequested: [{ id: 'ref', name: 'buscar' }],
      },
      { iteration: 1, durationMs: 9 },
    ),
    step(
      3,
      'tool_call',
      {
        toolName: 'buscar',
        toolKind: 'external',
        httpMethod: 'POST',
        httpStatus: 200,
        input: { token: '[REDACTED]' },
        output: false,
      },
      { durationMs: 15 },
    ),
    step(
      4,
      'tool_rejected',
      { rejectionReason: 'not_allowed' },
      { status: 'blocked', name: 'cerrar' },
    ),
    step(5, 'state_transition', {
      confirmed: true,
      before: { flowState: 'INICIO', attendanceMode: 'BOT', departmentSlug: 'general' },
      after: { flowState: 'DERIVADO', attendanceMode: 'HUMAN', departmentSlug: 'ventas' },
    }),
    step(6, 'llm_call', null, { iteration: 2 }),
    step(7, 'tool_call', { input: null, output: null }, { status: 'error', name: 'notificar' }),
    step(8, 'outbound', {}),
  ],
} satisfies Partial<TicketTraceRun>;

async function openTrace(run: Partial<TicketTraceRun> = fullRun) {
  get.mockResolvedValueOnce({ ok: true, data: { items: [run], meta: { hasNextPage: false } } });
  render(<TicketAiTraces ticketId="ticket-a" />);
  const summary = (await screen.findByText('gpt-test')).closest('summary')!;
  fireEvent.click(summary);
  return within(summary.parentElement!);
}

afterEach(() => {
  get.mockReset();
  vi.unstubAllGlobals();
});

describe('TicketAiTraces inspector', () => {
  it('distinguishes timeline categories and reports confirmed WhatsApp delivery independently', async () => {
    const trace = await openTrace();
    expect(trace.getByText('Completado')).toBeVisible();
    expect(trace.getByText('123')).toBeVisible();
    expect(trace.getByText('42 ms')).toBeVisible();
    expect(trace.getByText('2')).toBeVisible();
    expect(trace.getAllByText('WhatsApp: Leído')).toHaveLength(2);
    expect(trace.getByText('Hola ¿Seguimos?')).toHaveTextContent('Hola ¿Seguimos?');
    expect(trace.getByText('Hola ¿Seguimos?').textContent).toBe(fullRun.inputMessage);
    expect(trace.getByText('Hola ¿Seguimos?')).toHaveClass('whitespace-pre-wrap');
    expect(trace.getByText('Tópico servicios · por palabra clave · Prompt v3')).toBeVisible();
    expect(trace.queryByText('Selección de tema')).not.toBeInTheDocument();
    expect(trace.getByText('LLM #1')).toBeVisible();
    expect(trace.getByText('Modelo: gpt-iteración')).toBeVisible();
    expect(trace.getByText('27 tokens')).toBeVisible();
    expect(trace.getByText('9 ms')).toBeVisible();
    expect(trace.getByText(/Motivo de finalización: tool_calls/)).toBeVisible();
    expect(trace.getByText('OK')).toBeVisible();
    expect(trace.getByText('Bloqueada')).toBeVisible();
    expect(trace.getByText('HTTP POST 200')).toBeVisible();
    expect(trace.getByText('15 ms')).toBeVisible();
    expect(trace.getByText(/INICIO.*Bot.*general/)).toBeVisible();
    expect(trace.getByText(/DERIVADO.*Humano.*ventas/)).toBeVisible();
    expect(trace.getByText('Mensaje real de WhatsApp')).toBeVisible();
    expect(trace.queryByText('Texto generado')).not.toBeInTheDocument();

    const timeline = trace.getByRole('list', { name: 'Línea de tiempo de la ejecución' });
    expect(timeline.querySelector('[data-category="user"] > div')).toHaveClass('bg-blue-50');
    expect(timeline.querySelector('[data-category="user"] svg')).toHaveClass('lucide-user');
    expect(timeline.querySelector('[data-category="routing"] > p')).toHaveClass('bg-slate-100');
    expect(timeline.querySelector('[data-category="llm"] > div')).toHaveClass(
      'border-s-indigo-500',
    );
    expect(timeline.querySelector('[data-category="tool"] > div')).toHaveClass(
      'border-s-amber-500',
    );
    const state = timeline.querySelector('[data-category="state"] > div');
    expect(state).toHaveClass('bg-teal-50');
    expect(state?.querySelector('svg.lucide-arrow-right')).toHaveAttribute('aria-hidden', 'true');
    expect(trace.getByText('Antes')).toBeVisible();
    expect(trace.getByText('Después')).toBeVisible();
    expect(timeline.querySelector('[data-category="outbound"] > div')).toHaveClass('bg-green-50');
    expect(Array.from(timeline.children, (item) => item.getAttribute('data-category'))).toEqual([
      'user',
      'routing',
      'llm',
      'tool',
      'tool',
      'state',
      'llm',
      'tool',
      'outbound',
    ]);
  });

  it('inspects what each iteration sent, reasoned about and requested, including absent captures', async () => {
    const trace = await openTrace();
    const firstCall = trace.getByRole('button', { name: /LLM #1/ });
    expect(firstCall).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(firstCall);
    expect(firstCall).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(trace.getByText('Instrucciones del sistema'));
    expect(trace.getByText(fullRun.promptSnapshot)).toBeVisible();
    const sent = trace.getByRole('tabpanel', { name: 'Enviado al agente' });
    expect(
      within(sent)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([expect.stringContaining('Primero'), expect.stringContaining('Segundo')]);
    expect(within(sent).getAllByText('buscar').length).toBeGreaterThan(0);
    fireEvent.mouseDown(trace.getByRole('tab', { name: 'Razonamiento' }), { button: 0 });
    expect(trace.getByText('Detalle del razonamiento')).toBeVisible();
    const reasoning = trace.getByRole('tabpanel', { name: 'Razonamiento' });
    expect(reasoning.querySelector('svg.lucide-brain')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.mouseDown(trace.getByRole('tab', { name: 'Salida del LLM' }), { button: 0 });
    expect(trace.getByText('Salida antes de llamar la herramienta')).toBeVisible();
    expect(trace.getByText('ref')).toBeVisible();
    fireEvent.click(trace.getByRole('button', { name: /LLM #2/ }));
    fireEvent.mouseDown(trace.getAllByRole('tab', { name: 'Razonamiento' })[1], { button: 0 });
    expect(trace.getByText('Este modelo no expone razonamiento interno')).toBeVisible();
  });

  it('filters categories, keeps actual errors, and expands or collapses the run details', async () => {
    const trace = await openTrace();
    const filter = (name: string) => fireEvent.click(trace.getByRole('button', { name }));
    filter('LLM');
    expect(trace.getByRole('button', { name: 'LLM' })).toHaveAttribute('aria-pressed', 'true');
    expect(trace.getAllByRole('button', { name: /LLM #/ })).toHaveLength(2);
    expect(trace.queryByText('Cambio de estado')).not.toBeInTheDocument();
    filter('Tools');
    expect(trace.getByRole('button', { name: /buscar/ })).toBeVisible();
    expect(trace.queryByText('LLM #1')).not.toBeInTheDocument();
    filter('Estado');
    expect(trace.getByText('Cambio de estado')).toBeVisible();
    expect(trace.queryByText('LLM #1')).not.toBeInTheDocument();
    filter('Errores');
    expect(trace.getByRole('button', { name: /notificar/ })).toBeVisible();
    expect(trace.getByRole('button', { name: /cerrar/ })).toBeVisible();
    expect(trace.queryByRole('button', { name: /buscar/ })).not.toBeInTheDocument();
    filter('Todo');
    fireEvent.click(trace.getByRole('button', { name: 'Expandir todo' }));
    expect(trace.getAllByRole('button', { expanded: true })).toHaveLength(5);
    fireEvent.click(trace.getByRole('button', { name: 'Colapsar todo' }));
    expect(trace.queryAllByRole('button', { expanded: true })).toHaveLength(0);
    expect(trace.queryByText('Argumentos enviados por la IA')).not.toBeInTheDocument();
  });

  it('copies just the displayed JSON and reports clipboard rejection or absence', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const trace = await openTrace();
    fireEvent.click(trace.getByRole('button', { name: /buscar/ }));
    const args = trace.getByRole('region', { name: 'Argumentos enviados por la IA' });
    const result = trace.getByRole('region', { name: 'Resultado devuelto por la herramienta' });
    fireEvent.click(within(args).getByRole('button', { name: 'Copiar JSON' }));
    expect(await within(args).findByText('JSON copiado.')).toBeVisible();
    expect(writeText).toHaveBeenNthCalledWith(1, args.querySelector('pre')?.textContent);
    expect(writeText).toHaveBeenNthCalledWith(1, JSON.stringify({ token: '[REDACTED]' }, null, 2));
    fireEvent.click(within(result).getByRole('button', { name: 'Copiar JSON' }));
    expect(await within(result).findByText(/No se pudo copiar/)).toBeVisible();
    expect(writeText).toHaveBeenNthCalledWith(2, 'false');
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    fireEvent.click(within(args).getByRole('button', { name: 'Copiar JSON' }));
    expect(await within(args).findByText(/No se pudo copiar/)).toBeVisible();
  });

  it.each([
    ['completed', 'pending', 'Completado', 'WhatsApp: En cola'],
    ['failed', 'failed', 'Error', 'WhatsApp: Fallido'],
    ['completed', 'sent', 'Completado', 'WhatsApp: Enviado'],
    ['completed', 'delivered', 'Completado', 'WhatsApp: Entregado'],
    ['completed', null, 'Escalado', 'WhatsApp: Sin datos de entrega'],
  ] as const)(
    'shows state from the run (%s) and WhatsApp (%s) separately',
    async (status, deliveryStatus, runLabel, deliveryLabel) => {
      const trace = await openTrace({
        ...fullRun,
        status,
        deliveryStatus,
        steps: [],
        ...(!deliveryStatus ? { terminationCode: 'handoff' } : {}),
      });
      expect(trace.getByText(runLabel)).toBeVisible();
      expect(trace.getAllByText(deliveryLabel)).toHaveLength(2);
    },
  );

  it('surfaces unconfirmed WhatsApp delivery in Errores without marking it as failed or queued', async () => {
    const trace = await openTrace({
      ...fullRun,
      deliveryStatus: 'uncertain',
      steps: [step(1, 'outbound', {}, { name: 'enqueued' })],
    });
    expect(trace.getByText('Completado')).toBeVisible();
    expect(trace.getAllByText('WhatsApp: Sin confirmar')).toHaveLength(2);
    expect(trace.queryByText('WhatsApp: Fallido')).not.toBeInTheDocument();
    expect(trace.queryByText('WhatsApp: En cola')).not.toBeInTheDocument();

    fireEvent.click(trace.getByRole('button', { name: 'Errores' }));
    const timeline = trace.getByRole('list', { name: 'Línea de tiempo de la ejecución' });
    expect(within(timeline).getByText('WhatsApp: Sin confirmar')).toBeVisible();
    expect(within(timeline).getByText('Mensaje real de WhatsApp')).toBeVisible();
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(1);
  });

  it('does not present a generated response as delivered for a legacy run', async () => {
    const trace = await openTrace({
      id: 'run-old',
      status: 'completed',
      model: 'gpt-test',
      provider: 'openai',
      createdAt: fullRun.createdAt,
      modelResponse: 'Texto sin envío confirmado',
      steps: [step(1, 'outbound', {}, { name: 'enqueued' })],
    });
    expect(trace.getAllByText('WhatsApp: En cola')).toHaveLength(2);
    expect(trace.getByText('Texto sin envío confirmado')).toBeVisible();
    expect(trace.getByText('Texto generado por el modelo')).toBeVisible();
    expect(trace.queryByText('WhatsApp: Enviado')).not.toBeInTheDocument();
  });
});
