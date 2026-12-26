import type { AIToolDefinition } from '../../../ai/core/types';
import { ExternalToolRunner } from '../../../ai/runners/external-tool.runner';
import type { requestPublicHttp } from '../../../ai/runners/public-http';
import { ToolPolicy } from '../../../ai/security/tool-policy';
import { runWithTenant } from '../../../database/tenant-context';

const tool: AIToolDefinition = {
  id: 'exchange',
  tenantId: 'tenant-a',
  name: 'getExchangeRate',
  description: 'Exchange rates',
  kind: 'external',
  externalUrl: 'https://api.frankfurter.dev/v1/latest',
  externalMethod: 'GET',
  timeoutMs: 5000,
  allowlistDomains: ['api.frankfurter.dev'],
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['from', 'to'],
    properties: {
      from: { type: 'string' },
      to: { type: 'string' },
      amount: { type: 'number', default: 1 },
    },
  },
};

const input = { from: 'USD', to: 'MXN' };
const payload = { base: 'USD', amount: 100, date: '2026-12-24', rates: { MXN: 1900 } };

function makeTransport() {
  return jest.fn(async (_url: URL, _options: Parameters<typeof requestPublicHttp>[1]) => ({
    status: 200,
    text: JSON.stringify(payload),
  }));
}

it('builds a GET query from declared arguments, defaults the amount, and parses JSON', async () => {
  const send = makeTransport();
  const runner = new ExternalToolRunner(new ToolPolicy(), send);
  await expect(
    runWithTenant('tenant-a', () => runner.execute(tool, { ...input, amount: 100 })),
  ).resolves.toEqual(payload);
  expect(String(send.mock.calls[0][0])).toBe(
    'https://api.frankfurter.dev/v1/latest?from=USD&to=MXN&amount=100',
  );
  expect(send.mock.calls[0][1]).toMatchObject({ method: 'GET', body: undefined });
  await runWithTenant('tenant-a', () => runner.execute(tool, input));
  expect(String(send.mock.calls[1][0])).toBe(
    'https://api.frankfurter.dev/v1/latest?from=USD&to=MXN&amount=1',
  );
});

it('rejects undeclared GET arguments for a closed schema before making a request', async () => {
  const send = makeTransport();
  const runner = new ExternalToolRunner(new ToolPolicy(), send);
  await expect(
    runWithTenant('tenant-a', () =>
      runner.execute(tool, { ...input, amount: 100, date: '2026-01-01' }),
    ),
  ).rejects.toThrow('Invalid external GET parameter: date');
  expect(send).not.toHaveBeenCalled();
});

it('rejects other tenants, private endpoints and process environment credentials before HTTP', async () => {
  const send = makeTransport();
  const runner = new ExternalToolRunner(new ToolPolicy(), send);
  await expect(runWithTenant('tenant-b', () => runner.execute(tool, input))).rejects.toMatchObject({
    code: 'TENANT_ACCESS_DENIED',
  });
  await runWithTenant('tenant-a', async () => {
    await expect(
      runner.execute({ ...tool, externalUrl: 'https://localhost/' }, input),
    ).rejects.toThrow('SSRF policy');
    await expect(
      runner.execute({ ...tool, externalAuthEnvKey: 'API_SECRET' }, input),
    ).rejects.toThrow('cannot read server environment credentials');
    await expect(runner.execute(tool, { from: 'USD', to: 'MXN', amount: '100' })).rejects.toThrow(
      'Invalid external GET parameter: amount',
    );
  });
  expect(send).not.toHaveBeenCalled();
});

it('does not follow redirects or expose HTTP error response bodies', async () => {
  const send = makeTransport();
  const runner = new ExternalToolRunner(new ToolPolicy(), send);
  const observeHttpStatus = jest.fn((_status: number) => {
    throw new Error('observer failed');
  });
  await runWithTenant('tenant-a', async () => {
    for (const status of [302, 503]) {
      send.mockResolvedValueOnce({ status, text: 'upstream diagnostics' });
      await expect(runner.execute(tool, input, observeHttpStatus)).rejects.toThrow(
        new Error(`External tool HTTP ${status}`),
      );
    }
  });
  expect(observeHttpStatus.mock.calls).toEqual([[302], [503]]);
  expect(send).toHaveBeenCalledTimes(2);
});

it('aborts the transport and classifies a timeout without returning partial data', async () => {
  jest.useFakeTimers();
  try {
    const send = makeTransport().mockImplementation(
      async (_url, { signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    const runner = new ExternalToolRunner(new ToolPolicy(), send);
    const observeHttpStatus = jest.fn();
    const pending = runWithTenant('tenant-a', () => runner.execute(tool, input, observeHttpStatus));
    const result = expect(pending).rejects.toThrow('External tool timed out after 5000ms');
    await jest.advanceTimersByTimeAsync(5000);
    await result;
    expect(send.mock.calls[0][1].signal.aborted).toBe(true);
    expect(observeHttpStatus).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('preserves the JSON request body for non-GET tools', async () => {
  const send = makeTransport();
  const runner = new ExternalToolRunner(new ToolPolicy(), send);
  await runWithTenant('tenant-a', () => runner.execute({ ...tool, externalMethod: 'POST' }, input));
  expect(send.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
});
