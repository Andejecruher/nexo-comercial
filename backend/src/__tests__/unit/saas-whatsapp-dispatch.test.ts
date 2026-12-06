import type { PrismaClient } from '@prisma/client';

import {
  createSimulatedWhatsAppSendRunner,
  type SimulatedSendOutcome,
  type SimulatedWhatsAppProvider,
  type SimulatedWhatsAppSend,
} from '../../saas/whatsapp-events/send';
import { createSimulatedWhatsAppProfile } from '../../saas/whatsapp-events/simulation';

const claim = { job_id: 'job', token: 'lease' };
const job = {
  line_id: 'line',
  integration_id: 'integration',
  phone_number_id: 'provider-line',
  normalized_phone: '529622224466',
  body: 'simulation',
};

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function client(query: jest.Mock) {
  return {
    $queryRaw: query,
    $transaction: (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $queryRaw: (sql: TemplateStringsArray, ...values: unknown[]) =>
          sql.join('').includes('statement_timeout') ? Promise.resolve([]) : query(sql, ...values),
      }),
  } as unknown as PrismaClient;
}

function sendRunner(send: SimulatedWhatsAppProvider['send'], state: string) {
  const query = jest
    .fn()
    .mockResolvedValueOnce([claim])
    .mockResolvedValueOnce([job])
    .mockResolvedValueOnce([{ state }]);
  return {
    run: createSimulatedWhatsAppSendRunner(client(query), { mode: 'simulation', send }),
    query,
  };
}

function expectFinish(query: jest.Mock, state: string, external: string) {
  const calls = query.mock.calls.filter(([sql]: [TemplateStringsArray]) =>
    sql.join('').includes('finish_simulated_whatsapp_send'),
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.slice(1)).toEqual([claim.job_id, claim.token, state, external]);
}

async function profile(query: jest.Mock, send: SimulatedWhatsAppProvider['send']) {
  let wake = () => undefined as void;
  const unsubscribe = jest.fn();
  const simulation = await createSimulatedWhatsAppProfile({
    runtime: client(query),
    worker: client(query),
    directory: { findAuthorities: () => [], findWabas: () => [], findLines: () => [] },
    webOrigin: 'http://127.0.0.1:3000',
    jwtSecret: 'local-test-simulation-token-signing-key',
    provider: { mode: 'simulation', send },
    wakeups: {
      listen(run) {
        wake = run;
        return unsubscribe;
      },
      publish: () => Promise.resolve(),
    },
  });
  return { ...simulation, wake: () => wake(), unsubscribe };
}

function countCalls(query: jest.Mock, sqlFragment: string) {
  return query.mock.calls.filter(([sql]: [TemplateStringsArray]) =>
    sql.join('').includes(sqlFragment),
  ).length;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each(['late acceptance', 'late rejection'] as const)(
  'finishes a stalled send once as unknown and ignores %s',
  async (late) => {
    const result = defer<SimulatedSendOutcome>();
    const send = jest.fn((_job: SimulatedWhatsAppSend, _signal?: AbortSignal) => result.promise);
    const { run, query } = sendRunner(send, 'unknown');
    const pending = run.tick();

    await jest.advanceTimersByTimeAsync(4_999);
    expect(send).toHaveBeenCalledTimes(1);
    expect(countCalls(query, 'finish_simulated_whatsapp_send')).toBe(0);
    await jest.advanceTimersByTimeAsync(1);
    expectFinish(query, 'unknown', '');
    await expect(pending).resolves.toBe('unknown');
    expect(send.mock.calls[0]?.[1]?.aborted).toBe(true);

    if (late === 'late acceptance') result.resolve({ kind: 'accepted', externalId: 'sim-late' });
    else result.reject(new Error('late provider rejection'));
    await jest.advanceTimersByTimeAsync(30_000);

    expectFinish(query, 'unknown', '');
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('retains unknown when the fixture resolves with acceptance on abort', async () => {
  const send = jest.fn(
    (_job: SimulatedWhatsAppSend, signal?: AbortSignal) =>
      new Promise<SimulatedSendOutcome>((resolve) => {
        signal?.addEventListener('abort', () =>
          resolve({ kind: 'accepted', externalId: 'sim-on-abort' }),
        );
      }),
  );
  const { run, query } = sendRunner(send, 'unknown');
  const pending = run.tick();

  await jest.advanceTimersByTimeAsync(5_000);
  expectFinish(query, 'unknown', '');
  await expect(pending).resolves.toBe('unknown');
});

it.each([
  [{ kind: 'accepted', externalId: 'sim-prompt' }, 'sim-prompt'],
  [{ kind: 'retryable' }, ''],
  [{ kind: 'rejected' }, ''],
] satisfies readonly (readonly [SimulatedSendOutcome, string])[])(
  'preserves prompt provider outcomes %j',
  async (outcome, external) => {
    const send = jest.fn((_job: SimulatedWhatsAppSend, _signal?: AbortSignal) =>
      Promise.resolve(outcome),
    );
    const { run, query } = sendRunner(send, outcome.kind);
    await expect(run.tick()).resolves.toBe(outcome.kind);
    await jest.advanceTimersByTimeAsync(5_000);

    expectFinish(query, outcome.kind, external);
    expect(send.mock.calls[0]?.[1]?.aborted).not.toBe(true);
  },
);

it('keeps independent workers polling during a stalled send and drains database finalization on stop', async () => {
  const finish = defer<{ state: string }[]>();
  const send = jest.fn(() => new Promise<SimulatedSendOutcome>(() => undefined));
  const query = jest.fn((sql: TemplateStringsArray) => {
    const statement = sql.join('');
    if (statement.includes('pg_roles')) return [{ safe: true }];
    if (statement.includes('claim_simulated_whatsapp_send')) return [claim];
    if (statement.includes('begin_simulated_whatsapp_send')) return [job];
    if (statement.includes('finish_simulated_whatsapp_send')) return finish.promise;
    return [];
  });
  const simulation = await profile(query, send);
  const onFailure = jest.fn();
  const stop = simulation.startWorkers(onFailure);
  try {
    await jest.advanceTimersByTimeAsync(750);
    simulation.wake();
    simulation.wake();
    await jest.advanceTimersByTimeAsync(0);

    expect(send).toHaveBeenCalledTimes(1);
    expect(countCalls(query, 'claim_simulated_whatsapp_send')).toBe(1);
    expect(countCalls(query, 'claim_simulated_whatsapp_batch')).toBe(5);
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(5);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(5);

    const stopped = jest.fn();
    const shutdown = stop().then(stopped);
    expect(simulation.unsubscribe).toHaveBeenCalledTimes(1);
    simulation.wake(); // Simulate a callback already queued when the listener was removed.
    await jest.advanceTimersByTimeAsync(4_250);

    expectFinish(query, 'unknown', '');
    expect(stopped).not.toHaveBeenCalled();
    expect(countCalls(query, 'claim_simulated_whatsapp_batch')).toBe(5);
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(5);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(5);

    finish.resolve([{ state: 'unknown' }]);
    await shutdown;
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    // Do not wait for a provider that intentionally never settles if the assertions fail.
    void stop();
    await simulation.io.close();
  }
});

it('reports an active stage failure once despite repeated wakeups', async () => {
  const receipt = defer<[]>();
  const send = jest.fn();
  const query = jest.fn((sql: TemplateStringsArray) => {
    const statement = sql.join('');
    if (statement.includes('pg_roles')) return [{ safe: true }];
    if (statement.includes('process_simulated_whatsapp_receipt')) return receipt.promise;
    return [];
  });
  const simulation = await profile(query, send);
  const onFailure = jest.fn();
  const stop = simulation.startWorkers(onFailure);
  try {
    await jest.advanceTimersByTimeAsync(250);
    simulation.wake();
    const error = new Error('fixture receipt unavailable');
    receipt.reject(error);

    await stop();
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(1);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(error);
  } finally {
    void stop();
    await simulation.io.close();
  }
});

it('coalesces ordered manual pumps and drains the rest of a started pass on stop', async () => {
  const batch = defer<[]>();
  const finish = defer<{ state: string }[]>();
  const receipt = defer<[]>();
  let manual = false;
  const query = jest.fn((sql: TemplateStringsArray) => {
    const statement = sql.join('');
    if (statement.includes('pg_roles')) return [{ safe: true }];
    if (!manual) return [];
    if (statement.includes('claim_simulated_whatsapp_batch')) return batch.promise;
    if (statement.includes('claim_simulated_whatsapp_send')) return [claim];
    if (statement.includes('begin_simulated_whatsapp_send')) return [job];
    if (statement.includes('finish_simulated_whatsapp_send')) return finish.promise;
    if (statement.includes('process_simulated_whatsapp_receipt')) return receipt.promise;
    return [];
  });
  const simulation = await profile(query, () =>
    Promise.resolve({ kind: 'accepted', externalId: 'sim-manual' }),
  );
  const stop = simulation.startWorkers();
  try {
    await jest.advanceTimersByTimeAsync(0);
    query.mockClear();
    manual = true;

    const pending = simulation.pump();
    expect(simulation.pump()).toBe(pending);
    const stopped = jest.fn();
    const shutdown = stop().then(stopped);
    await jest.advanceTimersByTimeAsync(0);
    expect(countCalls(query, 'claim_simulated_whatsapp_batch')).toBe(1);
    expect(countCalls(query, 'claim_simulated_whatsapp_send')).toBe(0);
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(0);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(0);

    batch.resolve([]);
    await jest.advanceTimersByTimeAsync(0);
    expectFinish(query, 'accepted', 'sim-manual');
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(0);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(0);
    expect(stopped).not.toHaveBeenCalled();

    finish.resolve([{ state: 'accepted' }]);
    await jest.advanceTimersByTimeAsync(0);
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(1);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(0);
    expect(stopped).not.toHaveBeenCalled();

    receipt.resolve([]);
    await expect(pending).resolves.toBeUndefined();
    await shutdown;
    expect(countCalls(query, 'process_simulated_whatsapp_receipt')).toBe(1);
    expect(countCalls(query, 'claim_simulated_whatsapp_media')).toBe(1);
    expect(stopped).toHaveBeenCalledTimes(1);
  } finally {
    batch.resolve([]);
    finish.resolve([{ state: 'accepted' }]);
    receipt.resolve([]);
    void stop();
    await simulation.io.close();
  }
});
