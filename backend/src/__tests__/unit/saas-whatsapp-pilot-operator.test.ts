import type { PrismaClient } from '@prisma/client';

import { suspendDryPilot } from '../../saas/whatsapp-events/pilot-operator';

const actor = {
  userId: '60000000-0000-4000-8000-000000000001',
  sessionId: '60000000-0000-4000-8000-000000000002',
};

function serialization() {
  return Object.assign(new Error('synthetic serialization failure'), { meta: { code: '40001' } });
}

function stub() {
  const transaction = jest.fn();
  const client = { $transaction: transaction } as unknown as PrismaClient;
  return { transaction, client };
}

it('retries serialization in a fresh transaction, and only reports success after its commit', async () => {
  const { transaction, client } = stub();
  transaction.mockRejectedValueOnce(serialization()).mockResolvedValueOnce([{ epoch: 4n }]);
  await expect(suspendDryPilot(client, actor)).resolves.toEqual({ status: 'suspended', epoch: 4n });
  expect(transaction).toHaveBeenCalledTimes(2);
});

it('reports unconfirmed after exhaustion without an unbounded retry', async () => {
  const { transaction, client } = stub();
  transaction.mockRejectedValue(serialization());
  await expect(suspendDryPilot(client, actor)).resolves.toEqual({
    status: 'unconfirmed',
    reason: 'serialization',
  });
  expect(transaction).toHaveBeenCalledTimes(3);
});

it('does not retry a database outage or mistake an unconfirmed commit for suspension', async () => {
  const { transaction, client } = stub();
  transaction.mockRejectedValue(new Error('synthetic connection failure'));
  await expect(suspendDryPilot(client, actor)).resolves.toEqual({
    status: 'unconfirmed',
    reason: 'database_unavailable',
  });
  expect(transaction).toHaveBeenCalledTimes(1);
});
