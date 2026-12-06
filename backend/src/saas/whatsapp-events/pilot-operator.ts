import type { PrismaClient } from '@prisma/client';

import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

type Operator = Readonly<{ userId: string; sessionId: string }>;
type StopResult =
  | { status: 'suspended'; epoch: bigint }
  | { status: 'unconfirmed'; reason: 'denied' | 'serialization' | 'database_unavailable' };
type ControlState = { epoch: bigint; suspended: boolean; reason: string };
type ReceiveControlState = ControlState & { inbound_senders: string[] };
export type ReceiveOnlyPilotAction = 'suspend' | 'resume' | 'senders';
type ReceiveControlResult =
  | { status: 'changed'; epoch: bigint }
  | { status: 'unconfirmed'; reason: 'denied' | 'serialization' | 'database_unavailable' };

function disposition(error: unknown): 'denied' | 'serialization' | 'database_unavailable' {
  if (error instanceof Error) {
    if ('code' in error && error.code === 'P2034') return 'serialization';
    if ('meta' in error && typeof error.meta === 'object' && error.meta && 'code' in error.meta) {
      if (error.meta.code === '40001') return 'serialization';
      if (error.meta.code === '42501') return 'denied';
    }
  }
  return 'database_unavailable';
}

/** Internal platform port only; the caller must provide the authenticated operator's session. */
export async function suspendDryPilot(
  platform: PrismaClient,
  actor: Operator,
): Promise<StopResult> {
  const query = createSimulatedWhatsAppWorkerQuery(platform);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const [row] = await query<{ epoch: bigint }[]>`
        SELECT saas.change_simulated_whatsapp_pilot(
          ${actor.userId}::uuid, ${actor.sessionId}::uuid, NULL::bigint,
          'suspend', ARRAY[]::text[], NULL::uuid
        ) AS epoch
      `;
      if (!row) break;
      // The interactive transaction has committed before its promise resolves.
      return { status: 'suspended', epoch: row.epoch };
    } catch (error) {
      const reason = disposition(error);
      // Each retry is a new transaction and revalidates the live operator.
      // Never retry an unknown commit or an external effect.
      if (reason !== 'serialization' || attempt === 2) return { status: 'unconfirmed', reason };
    }
  }
  return { status: 'unconfirmed', reason: 'database_unavailable' };
}

export async function changeReceiveOnlyPilot(
  platform: PrismaClient,
  actor: Operator,
  action: ReceiveOnlyPilotAction,
  epoch: bigint,
  senders: readonly string[] = [],
): Promise<ReceiveControlResult> {
  const query = createSimulatedWhatsAppWorkerQuery(platform);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const [row] = await query<{ epoch: bigint }[]>`
        SELECT saas.change_receive_only_whatsapp_pilot(
          ${actor.userId}::uuid, ${actor.sessionId}::uuid,
          ${action === 'suspend' ? null : epoch}::bigint, ${action}, ${[...senders]}::text[]
        ) AS epoch
      `;
      if (!row) break;
      return { status: 'changed', epoch: row.epoch };
    } catch (error) {
      const reason = disposition(error);
      if (reason !== 'serialization' || action === 'suspend' || attempt === 2) {
        return { status: 'unconfirmed', reason };
      }
    }
  }
  return { status: 'unconfirmed', reason: 'database_unavailable' };
}

export async function readReceiveOnlyPilotOperatorState(
  platform: PrismaClient,
  actor: Operator,
): Promise<ReceiveControlState | undefined> {
  const query = createSimulatedWhatsAppWorkerQuery(platform);
  const [row] = await query<ReceiveControlState[]>`
    SELECT epoch, suspended, reason, inbound_senders
    FROM saas.read_receive_only_whatsapp_pilot_operator_state(
      ${actor.userId}::uuid, ${actor.sessionId}::uuid
    )
  `;
  return row;
}

export async function readDryPilotOperatorState(
  platform: PrismaClient,
  actor: Operator,
): Promise<ControlState | undefined> {
  const query = createSimulatedWhatsAppWorkerQuery(platform);
  const [row] = await query<ControlState[]>`
    SELECT epoch, suspended, reason
     FROM saas.read_simulated_whatsapp_pilot_operator_state(${actor.userId}::uuid, ${actor.sessionId}::uuid)
  `;
  return row;
}
