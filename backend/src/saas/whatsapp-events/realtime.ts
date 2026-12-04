import type { Prisma, PrismaClient } from '@prisma/client';
import type { Server as HttpServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { Server } from 'socket.io';
import { z } from 'zod';

import type { createIdentity, SignedSaasAccess } from '../identity';

export const WHATSAPP_REALTIME_PATH = '/api/saas/whatsapp/realtime';
const DEFAULT_POLL_INTERVAL_MS = 500;
const MAX_TIMEOUT_MS = 2_147_483_647;
const TRANSACTION_BUDGET_MS = 2000;
const scopeSchema = z
  .object({ tenantId: z.uuid(), lineId: z.uuid(), conversationId: z.uuid().optional() })
  .strict()
  .transform(({ tenantId, lineId, conversationId }) => ({
    tenantId: tenantId.toLowerCase(),
    lineId: lineId.toLowerCase(),
    conversationId: conversationId?.toLowerCase(),
  }));

type Scope = z.infer<typeof scopeSchema>;
type LineScope = Pick<Scope, 'tenantId' | 'lineId'>;
type Kind = 'messages_changed' | 'delivery_changed' | 'attachment_changed' | 'assignment_changed';
type Snapshot = { id?: string; type?: Kind; version: bigint; validMs: number };

export type WhatsappRealtimeEvent = Readonly<
  LineScope & { conversationId: string; id: string; type: Kind; version: number }
>;

type Acknowledge = (response: { ok: boolean }) => void;
type ClientEvents = {
  'whatsapp:subscribe': (input: unknown, ack: Acknowledge) => void;
  'whatsapp:subscribe-line': (input: unknown, ack: Acknowledge) => void;
};
type ServerEvents = {
  'whatsapp:changed': (event: WhatsappRealtimeEvent) => void;
  'whatsapp:line-changed': (event: LineScope) => void;
  'whatsapp:subscription-ended': () => void;
};

interface Options {
  prisma: PrismaClient;
  identity: Pick<ReturnType<typeof createIdentity>, 'verifyAccessToken' | 'isSessionActive'>;
  allowedOrigins: readonly string[];
  pollIntervalMs?: number;
}

type Selection = { generation: number; scope: Scope; ack: Acknowledge };
type Subscription = { generation: number; scope: Scope; version: bigint };

function isFresh(access: SignedSaasAccess) {
  return Date.now() < access.expiresAt;
}

function withReadTransaction<T>(
  prisma: PrismaClient,
  work: (tx: Prisma.TransactionClient, deadline: number) => Promise<T>,
): Promise<T> {
  // Start before checkout so a delayed driver response cannot extend the lock window.
  const deadline = performance.now() + TRANSACTION_BUDGET_MS;
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
      SELECT set_config('statement_timeout', '1500ms', true),
        set_config('idle_in_transaction_session_timeout', '5000ms', true)
    `;
      return work(tx, deadline);
    },
    { isolationLevel: 'ReadCommitted', maxWait: 1000, timeout: TRANSACTION_BUDGET_MS },
  );
}

/** Queue notifications synchronously while the database transaction still owns the authorization locks. */
function withSnapshot(
  prisma: PrismaClient,
  access: SignedSaasAccess,
  scope: Scope,
  use: (snapshot: Snapshot) => undefined,
): Promise<boolean> {
  return withReadTransaction(prisma, async (tx, deadline) => {
    const start = performance.now();
    let snapshot: Snapshot | undefined;
    if (scope.conversationId) {
      const [row] = await tx.$queryRaw<
        { id: string | null; type: Kind | null; version: number; valid_ms: number }[]
      >`
        SELECT id, version, type, valid_ms FROM saas.read_simulated_whatsapp_realtime(
          ${access.userId}::uuid, ${access.sessionId}::uuid, ${scope.tenantId}::uuid,
          ${scope.lineId}::uuid, ${scope.conversationId}::uuid
        )
      `;
      if (row)
        snapshot = {
          id: row.id ?? undefined,
          type: row.type ?? undefined,
          version: BigInt(row.version),
          validMs: row.valid_ms,
        };
    } else {
      const [row] = await tx.$queryRaw<{ version: bigint; valid_ms: number }[]>`
        SELECT version, valid_ms FROM saas.read_simulated_whatsapp_line_realtime(
          ${access.userId}::uuid, ${access.sessionId}::uuid, ${scope.tenantId}::uuid, ${scope.lineId}::uuid
        )
      `;
      if (row) snapshot = { version: row.version, validMs: row.valid_ms };
    }
    if (
      !snapshot ||
      performance.now() >= Math.min(deadline, start + snapshot.validMs) ||
      !isFresh(access)
    )
      return false;
    use(snapshot);
    return true;
  });
}

/** An explicitly attached, instance-local, simulation-only transport. Does not modify the legacy server. */
type WhatsappRealtimeServer = Server<
  ClientEvents,
  ServerEvents,
  Record<never, never>,
  { access: SignedSaasAccess }
>;

export function attachWhatsappRealtime(
  http: HttpServer,
  { prisma, identity, allowedOrigins, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS }: Options,
): WhatsappRealtimeServer {
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 20 || pollIntervalMs > 60_000) {
    throw new RangeError('Invalid realtime poll interval');
  }

  const origins = new Set(allowedOrigins);
  const sessionActive = (access: SignedSaasAccess) =>
    withReadTransaction(prisma, (tx) => identity.isSessionActive(access, tx));
  const io = new Server<
    ClientEvents,
    ServerEvents,
    Record<never, never>,
    { access: SignedSaasAccess }
  >(http, {
    path: WHATSAPP_REALTIME_PATH,
    transports: ['websocket'],
    serveClient: false,
    maxHttpBufferSize: 4096,
    allowRequest: (request, done) => {
      const origin = request.headers.origin;
      done(null, origin === undefined || origins.has(origin));
    },
  });

  io.use((socket, next) => {
    void (async () => {
      const access = identity.verifyAccessToken(socket.handshake.auth.accessToken);
      if (!(await sessionActive(access)) || !isFresh(access)) throw new Error('unauthorized');
      socket.data.access = access;
    })().then(
      () => next(),
      () => next(new Error('unauthorized')), // Do not disclose authentication or infrastructure details.
    );
  });

  io.on('connection', (socket) => {
    const { access } = socket.data;
    let generation = 0;
    let subscription: Subscription | undefined;
    let pending: Selection | undefined;
    let busy = false;

    const isCurrent = (candidate: number) =>
      socket.connected && candidate === generation && isFresh(access);

    function endSubscription(candidate: Subscription) {
      if (subscription !== candidate || !isCurrent(candidate.generation)) return;
      subscription = undefined;
      socket.emit('whatsapp:subscription-ended');
    }

    async function reconcile(selection: Selection | undefined, current: Subscription | undefined) {
      if (!isFresh(access)) {
        socket.disconnect(true);
        return;
      }

      if (selection) {
        let accepted = false;
        try {
          await withSnapshot(prisma, access, selection.scope, (snapshot) => {
            if (!isCurrent(selection.generation)) return;
            subscription = {
              generation: selection.generation,
              scope: selection.scope,
              version: snapshot.version,
            };
            accepted = true;
            selection.ack({ ok: true });
          });
        } catch {
          if (accepted && subscription?.generation === selection.generation)
            endSubscription(subscription);
        }
        if (!accepted && socket.connected) selection.ack({ ok: false });
        return;
      }

      if (!current) {
        if (!(await sessionActive(access))) socket.disconnect(true);
        return;
      }

      try {
        const allowed = await withSnapshot(prisma, access, current.scope, (snapshot) => {
          if (!isCurrent(current.generation) || snapshot.version <= current.version) return;
          const { tenantId, lineId, conversationId } = current.scope;
          current.version = snapshot.version;
          if (!conversationId) {
            socket.emit('whatsapp:line-changed', { tenantId, lineId });
          } else if (snapshot.id && snapshot.type) {
            socket.emit('whatsapp:changed', {
              tenantId,
              lineId,
              conversationId,
              id: snapshot.id,
              type: snapshot.type,
              version: Number(snapshot.version),
            });
          }
        });
        if (allowed || !isCurrent(current.generation)) return;
        endSubscription(current);
        if (!(await sessionActive(access))) socket.disconnect(true);
      } catch {
        // A lock timeout or unavailable database must never preserve an authorization decision.
        endSubscription(current);
      }
    }

    function pump() {
      if (busy || !socket.connected) return;
      const selection = pending;
      pending = undefined;
      busy = true;
      void reconcile(selection, subscription)
        .catch(() => socket.disconnect(true))
        .finally(() => {
          busy = false;
          if (pending) pump();
        });
    }

    function expire() {
      const delay = access.expiresAt - Date.now();
      if (delay <= 0) socket.disconnect(true);
      else expiry = setTimeout(expire, Math.min(delay, MAX_TIMEOUT_MS));
    }

    let expiry: ReturnType<typeof setTimeout> | undefined;
    const poll = setInterval(pump, pollIntervalMs);

    function select(input: unknown, ack: Acknowledge, line: boolean) {
      if (typeof ack !== 'function') return;
      ++generation;
      subscription = undefined;
      pending?.ack({ ok: false });
      pending = undefined;
      if (!isFresh(access)) {
        socket.disconnect(true);
        return;
      }
      if (input === null) {
        ack({ ok: true });
        return;
      }
      const parsed = scopeSchema.safeParse(input);
      if (!parsed.success || line !== (parsed.data.conversationId === undefined)) {
        ack({ ok: false });
        return;
      }
      pending = { generation, scope: parsed.data, ack };
      pump();
    }
    socket.on('whatsapp:subscribe', (input, ack) => select(input, ack, false));
    socket.on('whatsapp:subscribe-line', (input, ack) => select(input, ack, true));

    socket.on('disconnect', () => {
      ++generation;
      subscription = undefined;
      pending = undefined;
      clearTimeout(expiry);
      clearInterval(poll);
    });
    expire();
  });

  return io;
}
