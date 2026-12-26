import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TicketActivityTabs } from '@/components/tickets/TicketActivityTabs';
import type { TicketTracePage } from '@/lib/tickets/ai-traces-api';

const { get, workspace } = vi.hoisted(() => ({
  get: vi.fn(),
  workspace: { id: 'demo' },
}));

vi.mock('@/hooks/shared/useTenant', () => ({
  useTenant: () => ({ activeTenant: { tenant: { id: workspace.id } } }),
}));
vi.mock('@/lib/shared/api-client', () => ({ apiClient: { get } }));

function activity(aiTraceTenantId?: string) {
  return (
    <TicketActivityTabs ticketId="ticket-a" aiTraceTenantId={aiTraceTenantId}>
      <p>Historial del ticket</p>
    </TicketActivityTabs>
  );
}

function selectTab(name: string) {
  fireEvent.keyDown(screen.getByRole('tab', { name }), { key: 'Enter' });
}

describe('TicketActivityTabs', () => {
  beforeEach(() => {
    get.mockReset();
    workspace.id = 'demo';
  });

  it('keeps messages available without ever fetching traces for an ungranted user', () => {
    render(activity());
    expect(screen.getByText('Historial del ticket')).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Trazas de IA' })).not.toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps history and its scroll position when trace access is revoked and restored', async () => {
    let respond: (result: { ok: true; data: TicketTracePage }) => void = () => undefined;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    );
    const view = render(activity('demo'));
    const history = screen.getByText('Historial del ticket');
    history.scrollTop = 42;
    selectTab('Trazas de IA');
    const request = get.mock.calls[0]?.[1] as { signal: AbortSignal };

    view.rerender(activity());
    expect(screen.getByText('Historial del ticket')).toBe(history);
    expect(history.scrollTop).toBe(42);
    expect(history).toBeVisible();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    expect(request.signal.aborted).toBe(true);
    await act(async () => {
      respond({ ok: true, data: { items: [], meta: { hasNextPage: false } } });
    });
    expect(screen.queryByRole('tab', { name: 'Trazas de IA' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Ejecuciones de IA' })).not.toBeInTheDocument();

    view.rerender(activity('demo'));
    expect(screen.getByRole('tab', { name: 'Mensajes', selected: true })).toBeVisible();
    expect(screen.getByText('Historial del ticket')).toBe(history);
    expect(history.scrollTop).toBe(42);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('loads by ticket only after opening the tab and keeps earlier results when paginating', async () => {
    get
      .mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              id: 'run-a',
              status: 'failed',
              provider: 'openai',
              model: 'gpt-test',
              createdAt: '2026-12-25T18:00:00Z',
              totalDurationMs: 42,
              totalTokens: 123,
              terminationCode: 'error',
              stepsTruncated: false,
              steps: [
                {
                  id: 'step-a',
                  sequenceOrder: 1,
                  stepType: 'llm_call',
                  status: 'error',
                  name: 'openai',
                  metadata: { finishReason: 'stop' },
                },
              ],
            },
          ],
          meta: { hasNextPage: true, nextCursor: 'run-a' },
        },
      })
      .mockResolvedValueOnce({ ok: true, data: { items: [], meta: { hasNextPage: false } } });

    render(activity('demo'));
    expect(get).not.toHaveBeenCalled();
    selectTab('Trazas de IA');
    await screen.findByText('gpt-test');
    expect(get).toHaveBeenNthCalledWith(1, '/tickets/ticket-a/ai-traces', expect.anything());
    expect(screen.getByText('123')).toBeInTheDocument();
    expect(screen.getByText('42 ms')).toBeInTheDocument();
    fireEvent.click(screen.getByText('gpt-test').closest('summary')!);
    expect(screen.getByText('Llamada al modelo')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más ejecuciones' }));
    await waitFor(() =>
      expect(get).toHaveBeenNthCalledWith(
        2,
        '/tickets/ticket-a/ai-traces?cursor=run-a',
        expect.anything(),
      ),
    );
    expect(screen.getByText('gpt-test')).toBeInTheDocument();
    selectTab('Mensajes');
    expect(screen.getByText('Historial del ticket')).toBeVisible();
  });

  it('offers retry on failure, shows an empty state and clears traces on tenant change', async () => {
    get
      .mockResolvedValueOnce({ ok: false, status: 500, message: 'private response' })
      .mockResolvedValueOnce({ ok: true, data: { items: [], meta: { hasNextPage: false } } });
    const view = render(activity('demo'));
    selectTab('Trazas de IA');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar las trazas');
    expect(screen.queryByText('private response')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar carga' }));
    await screen.findByText('Este ticket no tiene ejecuciones de IA registradas.');
    let respond: (result: { ok: true; data: TicketTracePage }) => void = () => undefined;
    get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    );
    selectTab('Mensajes');
    selectTab('Trazas de IA');
    const request = get.mock.calls[2]?.[1] as { signal: AbortSignal };
    workspace.id = 'other';
    view.rerender(activity('demo'));
    expect(request.signal.aborted).toBe(true);
    await act(async () => {
      respond({ ok: true, data: { items: [], meta: { hasNextPage: false } } });
    });
    expect(
      screen.queryByText('Este ticket no tiene ejecuciones de IA registradas.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Trazas de IA' })).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(3);
  });
});
