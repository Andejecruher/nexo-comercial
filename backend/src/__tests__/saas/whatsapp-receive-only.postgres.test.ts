import { type Prisma, PrismaClient } from '@prisma/client';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';

import { isBotAllowed } from '../../ai/fsm/fsm-guards';
import { FsmRouterV2 } from '../../ai/fsm/fsm-router-v2';
import { AgentRegistry } from '../../ai/registry/agent.registry';
import { AIService } from '../../ai/services/ai.service';
import { conversationHistory } from '../../saas/conversation-history';
import { runInTenant } from '../../saas/context';
import { handleSaasError } from '../../saas/errors';
import { createWhatsappCredentialSealer } from '../../saas/whatsapp-credentials';
import { createSimulatedWhatsAppBatchRunner } from '../../saas/whatsapp-events/batches';
import { createEmulatedWhatsAppWakeups } from '../../saas/whatsapp-events/emulated-wakeups';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';
import { createReceiveOnlyWhatsAppInbox } from '../../saas/whatsapp-events/inbox';
import { simulatedWhatsAppAttention } from '../../saas/whatsapp-events/attention';
import { createSimulatedWhatsAppSendRunner } from '../../saas/whatsapp-events/send';
import {
  changeReceiveOnlyPilot,
  readReceiveOnlyPilotOperatorState,
} from '../../saas/whatsapp-events/pilot-operator';
import { createReceiveOnlyWhatsAppBatchRunner } from '../../saas/whatsapp-events/receive-only-batches';
import { createReceiveOnlyWhatsAppDirectory } from '../../saas/whatsapp-events/receive-only-directory';
import { mountReceiveOnlyWhatsAppIngress } from '../../saas/whatsapp-events/receive-only-ingress';
import { createReceiveOnlyWhatsAppProfile } from '../../saas/whatsapp-events/receive-only';
import { CampaignStatusService } from '../../services/campaigns/campaign-status.service';
import { CampaignWorkerService } from '../../services/campaigns/campaign-worker.service';
import { WhatsAppProvider } from '../../services/whatsapp/whatsapp.provider';

// Tripwires at the legacy composition boundaries. Accidental construction fails
// before a runtime, worker, or provider can start; even a caught failure is counted.
jest.mock('../../ai/fsm/fsm-router-v2', () => ({
  FsmRouterV2: jest.fn(() => { throw new Error('unexpected legacy FSM construction'); }),
}));
jest.mock('../../ai/services/ai.service', () => ({
  AIService: jest.fn(() => { throw new Error('unexpected legacy AI construction'); }),
}));
jest.mock('../../services/campaigns/campaign-status.service', () => ({
  CampaignStatusService: jest.fn(() => { throw new Error('unexpected campaign status construction'); }),
}));
jest.mock('../../services/campaigns/campaign-worker.service', () => ({
  CampaignWorkerService: jest.fn(() => { throw new Error('unexpected campaign worker construction'); }),
}));
jest.mock('../../services/whatsapp/whatsapp.provider', () => ({
  WhatsAppProvider: jest.fn(() => { throw new Error('unexpected WhatsApp provider construction'); }),
}));

function disposableUrl(setting: string, role: string, database = 'nexo_phase01_saas_test') {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== `/${database}` ||
    url.username !== role
  ) {
    throw new Error('Expected disposable SaaS database and role');
  }
  return url;
}

function disposable(setting: string, role: string, limit = 0) {
  const url = disposableUrl(setting, role);
  if (limit > 0) {
    url.searchParams.set('connection_limit', String(limit));
    url.searchParams.set('pool_timeout', '0');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
const receive = disposable('SAAS_TEST_RECEIVE_DATABASE_URL', 'nexo_receive');
const platform = disposable('SAAS_PLATFORM_DATABASE_URL', 'nexo_platform');

const credentialKey = Buffer.alloc(32, 0x4b);
const seal = (() => {
  const sealer = createWhatsappCredentialSealer(credentialKey);
  if (!sealer) throw new Error('Expected a fixture credential sealer');
  return sealer;
})();
const appSecret = 'fixture-receive-only-app-secret';
const verifyToken = 'fixture-receive-only-verify-token';

function only<T>(rows: T[]): T {
  const row = rows[0];
  if (!row || rows.length !== 1) throw new Error('Expected one fixture row');
  return row;
}

type Scope = {
  tenantId: string;
  integrationId: string;
  wabaId: string;
  lineId: string;
  metaAppId: string;
  metaWabaId: string;
  phoneNumberId: string;
  operator: { userId: string; sessionId: string };
  senders: string[];
};

async function seedTenant(gates: { receive: boolean; batches: boolean; send: boolean; media: boolean }): Promise<Scope> {
  const code = String(randomInt(100_000_000, 999_999_999));
  const { id: userId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.users (email, password_hash)
    VALUES (${'receive-only-' + randomUUID() + '@example.test'}, 'no-login') RETURNING id
  `,
  );
  const { id: tenantId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'receive-only-' + code}, 'Receive-only fixture', ${userId}::uuid, 'pro', gen_random_uuid()) AS id
  `,
  );
  const metaAppId = code + '1';
  const metaWabaId = code + '2';
  const phoneNumberId = code + '3';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId}),
      ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
  `;
  const { id: integrationId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Receive-only fixture') RETURNING id
  `,
  );
  const { id: wabaId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  const { id: lineId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
    VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Receive-only line')
    RETURNING id
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches, send, media, batch_window_ms)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${gates.receive}, ${gates.batches}, ${gates.send}, ${gates.media}, 0)
  `;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_credentials (tenant_id, integration_id, kind, encrypted)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, 'app_secret',
        ${seal(tenantId, integrationId, 'app_secret', appSecret)}),
      (${tenantId}::uuid, ${integrationId}::uuid, 'verify_token',
        ${seal(tenantId, integrationId, 'verify_token', verifyToken)})
  `;
  const operator = only(
    await migrator.$queryRaw<{ userId: string; sessionId: string }[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT u.id, saas.digest(gen_random_uuid()::text, 'sha256'), u.authz_version, now() + interval '1 hour'
    FROM saas.users u JOIN saas.platform_admins a ON a.user_id = u.id WHERE a.active LIMIT 1
    RETURNING user_id AS "userId", id AS "sessionId"
  `,
  );
  return {
    tenantId,
    integrationId,
    wabaId,
    lineId,
    metaAppId,
    metaWabaId,
    phoneNumberId,
    operator,
    senders: ['529622224466', '529622224477'],
  };
}

async function initReceiveOnly(scope: Scope, senders: string[] = scope.senders, tx: Prisma.TransactionClient = migrator) {
  await tx.$executeRaw`
    SELECT saas.initialize_receive_only_whatsapp_pilot(${scope.tenantId}::uuid,
      ${scope.integrationId}::uuid, ${scope.wabaId}::uuid, ${scope.lineId}::uuid, ${senders}::text[])
  `;
}

async function seedReceiveOnly() {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  await initReceiveOnly(scope);
  return scope;
}

function messageEvent(scope: Scope, overrides: Partial<InboundEvent & { kind: 'message' }> = {}): InboundEvent {
  return {
    tenantId: scope.tenantId,
    integrationId: scope.integrationId,
    wabaId: scope.wabaId,
    lineId: scope.lineId,
    metaAppId: scope.metaAppId,
    metaWabaId: scope.metaWabaId,
    phoneNumberId: scope.phoneNumberId,
    kind: 'message',
    phone: scope.senders[0]!,
    externalId: 'wamid.direct',
    occurredAt: '2026-11-15T15:00:00.000Z',
    messageType: 'text',
    body: 'direct',
    ...overrides,
  };
}

async function acceptReceiveOnly(events: InboundEvent[]) {
  return only(
    await receive.$queryRaw<{ count: number }[]>`
    SELECT saas.accept_receive_only_whatsapp_delivery(${JSON.stringify(events)}::jsonb) AS count
  `,
  ).count;
}

async function acceptSimulated(events: InboundEvent[], tx: Prisma.TransactionClient = worker) {
  return only(
    await tx.$queryRaw<{ count: number }[]>`
    SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb) AS count
  `,
  ).count;
}

async function currentEpoch() {
  return only(
    await migrator.$queryRaw<{ epoch: bigint }[]>`
    SELECT epoch FROM saas.whatsapp_pilot_controls WHERE id = 1
  `,
  ).epoch;
}

async function inboxCount(scope: Scope, externalId: string) {
  return only(
    await migrator.$queryRaw<{ value: number }[]>`
    SELECT count(*)::int AS value FROM saas.whatsapp_inbox
    WHERE (tenant_id, line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
      AND external_id = ${externalId}
  `,
  ).value;
}

async function messageCount(scope: Scope, externalId: string) {
  return only(
    await migrator.$queryRaw<{ value: number }[]>`
    SELECT count(*)::int AS value FROM saas.messages
    WHERE (tenant_id, line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
      AND external_message_id = ${externalId}
  `,
  ).value;
}

async function drain(scope: Scope, mode: 'simulated' | 'receive-only' = 'receive-only') {
  const runner =
    mode === 'receive-only'
      ? createReceiveOnlyWhatsAppBatchRunner(receive)
      : createSimulatedWhatsAppBatchRunner(worker);
  const batches = await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
      AND state = 'pending' ORDER BY generation
  `;
  for (const batch of batches) {
    await migrator.$executeRaw`
      UPDATE saas.whatsapp_batches SET available_at = clock_timestamp() WHERE id = ${batch.id}::uuid
    `;
    await expect(runner.tick(batch.id)).resolves.toBe('completed');
  }
  return batches.length;
}

type DeliveryValue = {
  messaging_product?: string;
  metadata?: { phone_number_id: string };
  messages?: unknown[];
};

type DeliveryBody = {
  object: string;
  entry: Array<{ id: string; changes: Array<{ field: string; value: DeliveryValue }> }>;
};

function delivery(scope: Scope, from = scope.senders[0], id = 'wamid.receive-only'): DeliveryBody {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: scope.metaWabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: scope.phoneNumberId },
              messages: [{ id, from, timestamp: '1760000000', type: 'text', text: { body: 'hello' } }],
            },
          },
        ],
      },
    ],
  };
}

function templateStatusUpdate(scope: Scope) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: scope.metaWabaId,
        changes: [
          {
            field: 'message_template_status_update',
            value: {
              message_template_id: '123456',
              message_template_name: 'fixture_template',
              event: 'approved',
            },
          },
        ],
      },
    ],
  };
}

async function server(
  scope: Scope,
  wake?: () => Promise<void>,
  worker: PrismaClient = receive,
) {
  const directory = await createReceiveOnlyWhatsAppDirectory(worker, credentialKey);
  const persist = await createReceiveOnlyWhatsAppInbox(worker);
  const app = express();
  mountReceiveOnlyWhatsAppIngress(app, {
    load: (callbackId) => directory.load(callbackId),
    persist,
    wake,
  });
  app.use(handleSaasError);
  return { app, directory, persist };
}

type ReceiveOnlyCommitFault = 'checkout' | 'before_commit' | 'after_commit';

/**
 * Narrow, typed fault decorator for the receive-only admission path. It
 * intercepts only `$transaction`, leaves every other Prisma method intact, and
 * applies exactly one fault to a chosen 1-based transaction ordinal after
 * `arm()`. A signed receive-only POST runs two transactions on this client:
 * the directory load (ordinal 1) and the admission persist (ordinal 2).
 *
 * The fault is injected at the application's database-driver boundary, which
 * models the receiver's uncertainty about a commit outcome. It is not a real
 * proxy/PostgreSQL wire loss; that would require an external fault injector.
 */
function withReceiveOnlyCommitFault(client: PrismaClient) {
  const transaction = client.$transaction.bind(client);
  let armed: { kind: ReceiveOnlyCommitFault; ordinal: number } | undefined;
  let ordinal = 0;
  let entered = 0;
  const decorated = new Proxy(client, {
    get(target, property, receiver) {
      if (property !== '$transaction') return Reflect.get(target, property, receiver);
      return async <T>(
        work: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: { maxWait?: number; timeout?: number },
      ) => {
        ordinal += 1;
        const fault = armed !== undefined && armed.ordinal === ordinal ? armed : undefined;
        if (fault !== undefined) armed = undefined;
        if (fault?.kind === 'checkout') {
          throw new Error('fixture receive-only admission fault before transaction checkout');
        }
        return transaction(async (tx) => {
          entered += 1;
          const value = await work(tx);
          if (fault?.kind === 'before_commit') {
            throw new Error('fixture receive-only admission fault before commit');
          }
          return value;
        }, options).then((result) => {
          if (fault?.kind === 'after_commit') {
            throw new Error('fixture receive-only commit acknowledgement lost');
          }
          return result;
        });
      };
    },
  });
  return {
    client: decorated,
    enteredTransactions: () => entered,
    arm(kind: ReceiveOnlyCommitFault, atOrdinal: number): void {
      ordinal = 0;
      entered = 0;
      armed = { kind, ordinal: atOrdinal };
    },
  };
}

function signed(body: object) {
  const raw = JSON.stringify(body);
  return {
    raw,
    signature: 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex'),
  };
}

function post(app: express.Express, scope: Scope, body: object, url = `/api/saas/webhooks/whatsapp/${scope.integrationId}`) {
  const { raw, signature } = signed(body);
  return request(app)
    .post(url)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature)
    .send(raw);
}

async function withHeldTransaction<T>(
  client: PrismaClient,
  takeLock: (tx: Prisma.TransactionClient) => Promise<unknown>,
  run: () => Promise<T>,
) {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { enter = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  const held = client.$transaction(async (tx) => {
    await takeLock(tx);
    enter();
    await released;
  });
  try {
    await Promise.race([entered, held]);
    return await run();
  } finally {
    release();
    await held;
  }
}

async function reader(scope: Scope) {
  return only(
    await migrator.$queryRaw<{ userId: string; sessionId: string }[]>`
    WITH person AS (
      INSERT INTO saas.users (email, password_hash)
      VALUES (${'reader-' + randomUUID() + '@example.test'}, 'no-login') RETURNING id, authz_version
    ), member AS (
      INSERT INTO saas.tenant_memberships (tenant_id, user_id)
      SELECT ${scope.tenantId}::uuid, id FROM person RETURNING id, tenant_id
    ), grant_role AS (
      INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
      SELECT member.tenant_id, member.id, r.id FROM member
      JOIN saas.roles r ON r.tenant_id = member.tenant_id AND r.slug = 'admin'
    ), grant_line AS (
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      SELECT member.tenant_id, ${scope.lineId}::uuid, member.id FROM member
    )
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT id, saas.digest(gen_random_uuid()::text, 'sha256'), authz_version, now() + interval '1 day'
    FROM person RETURNING user_id AS "userId", id AS "sessionId"
  `,
  );
}

/**
 * Creates a fully referenced pending outbound send for the tenant, exercising the
 * designation's pending-outbound guard without violating any foreign key.
 */
async function seedPendingSend(scope: Scope) {
  await acceptSimulated([messageEvent(scope, { externalId: 'wamid.pending-send-source' })]);
  await drain(scope, 'simulated');
  const [actor] = await migrator.$queryRaw<
    { userId: string; membershipId: string; sessionId: string }[]
  >`
    WITH member AS (SELECT id, user_id FROM saas.tenant_memberships WHERE tenant_id = ${scope.tenantId}::uuid),
    session AS (
      INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
      SELECT user_id, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''), 'hex'),
        1, now() + interval '1 day' FROM member RETURNING id, user_id
    )
    SELECT session.user_id AS "userId", session.id AS "sessionId", member.id AS "membershipId"
    FROM member JOIN session USING (user_id)
  `;
  if (!actor) throw new Error('Missing dispatch actor');
  const conversation = only(
    await migrator.$queryRaw<{ id: string; messageId: string }[]>`
    SELECT c.id, m.id AS "messageId" FROM saas.conversations c
    JOIN saas.messages m ON (m.tenant_id, m.line_id, m.conversation_id) = (c.tenant_id, c.line_id, c.id)
    WHERE (c.tenant_id, c.line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_sends (tenant_id, line_id, conversation_id, message_id, integration_id,
      actor_member_id, actor_user_id, actor_session_id, request_key, dispatch_phone, state)
    VALUES (${scope.tenantId}::uuid, ${scope.lineId}::uuid, ${conversation.id}::uuid, ${conversation.messageId}::uuid,
      ${scope.integrationId}::uuid, ${actor.membershipId}::uuid, ${actor.userId}::uuid, ${actor.sessionId}::uuid,
      'pending-before-designation', '529622224466', 'queued')
  `;
}

beforeAll(async () => {
  await expect(
    migrator.$queryRaw<{ cluster: string; role: string }[]>`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `,
  ).resolves.toEqual([
    { cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' },
  ]);
});
afterEach(async () => {
  // This suite owns only receive-only designations and its one simulated
  // outbound fixture. Leave the shared test database clean for P43.
  await migrator.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM saas.whatsapp_pilot_attempts
      WHERE control_id IN (SELECT id FROM saas.whatsapp_pilot_controls WHERE mode = 'receive_only')`;
    await tx.$executeRaw`DELETE FROM saas.whatsapp_pilot_audit
      WHERE control_id IN (SELECT id FROM saas.whatsapp_pilot_controls WHERE mode = 'receive_only')`;
    await tx.$executeRaw`DELETE FROM saas.whatsapp_pilot_controls WHERE mode = 'receive_only'`;
    await tx.$executeRaw`DELETE FROM saas.whatsapp_sends WHERE request_key = 'pending-before-designation'`;
  });
});

afterAll(async () =>
  Promise.all([
    migrator.$disconnect(),
    runtime.$disconnect(),
    worker.$disconnect(),
    receive.$disconnect(),
    platform.$disconnect(),
  ]),
);

const receivePorts = [
  'accept_receive_only_whatsapp_delivery(jsonb)',
  'claim_receive_only_whatsapp_batch(uuid, integer)',
  'process_receive_only_whatsapp_batch(uuid, uuid)',
  'read_receive_only_whatsapp_directory(uuid)',
  'retry_receive_only_whatsapp_batch(uuid, uuid)',
];

it('T3 dry: proves the exact receive principal ACL and security-definer boundary from PostgreSQL', async () => {
  await expect(receive.$queryRaw`
    SELECT current_user::text AS role, session_user::text AS login, rolcanlogin AS "canLogin",
      (rolsuper OR rolbypassrls OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication) AS elevated,
      EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid) AS member,
      EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
        AND refobjid = r.oid AND deptype = 'o') AS owns_objects,
      has_database_privilege(current_user, current_database(), 'CONNECT') AS connects,
      has_database_privilege(current_user, current_database(), 'CREATE,TEMP') AS db_write,
      has_schema_privilege(current_user, 'saas', 'USAGE') AS saas_usage,
      has_schema_privilege(current_user, 'saas', 'CREATE') AS saas_write,
      has_schema_privilege(current_user, 'public', 'USAGE,CREATE') AS public_access,
      (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'saas') AS saas_owner
    FROM pg_roles r WHERE r.rolname = current_user
  `).resolves.toEqual([{
    role: 'nexo_receive', login: 'nexo_receive', canLogin: true, elevated: false, member: false,
    owns_objects: false, connects: true, db_write: false, saas_usage: true, saas_write: false,
    public_access: false, saas_owner: 'nexo_migrator',
  }]);

  // has_*_privilege includes effective rights from ownership, roles and PUBLIC;
  // aclexplode below independently verifies the direct grantee and grant option.
  const functions = await receive.$queryRaw<{
    signature: string; owner: string; definer: boolean; settings: string[] | null;
    direct: boolean; extra: boolean; extension: string | null; publicOnly: boolean;
  }[]>`
    SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS signature,
      p.proowner::regrole::text AS owner, p.prosecdef AS definer, p.proconfig AS settings,
      EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee = current_user::regrole
        AND a.grantor = p.proowner AND a.privilege_type = 'EXECUTE' AND NOT a.is_grantable) AS direct,
      EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee NOT IN (p.proowner, current_user::regrole)) AS extra,
      e.extname AS extension,
      NOT EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee <> p.proowner AND (a.grantee <> 0 OR a.is_grantable)) AS "publicOnly"
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    LEFT JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid
      AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e'
    LEFT JOIN pg_extension e ON e.oid = d.refobjid
    WHERE n.nspname = 'saas' AND has_function_privilege(current_user, p.oid, 'EXECUTE')
    ORDER BY signature
  `;
  expect(functions.filter((port) => port.extension === null)).toEqual(receivePorts.map((signature) => ({
    signature, owner: 'nexo_migrator', definer: true, settings: ['search_path=pg_catalog, saas, pg_temp'],
    direct: true, extra: false, extension: null, publicOnly: false,
  })));
  // pgcrypto is installed by migration 00. Its invoker-only primitives retain
  // PUBLIC EXECUTE in PG16; this is effective access, not another receive grant.
  const extensions = functions.filter((port) => port.extension !== null);
  expect(extensions).toHaveLength(36);
  for (const fn of extensions) {
    expect(fn).toMatchObject({ extension: 'pgcrypto', definer: false, direct: false, extra: true, publicOnly: true });
  }
  await expect(receive.$queryRaw`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('saas', 'public') AND CASE
      WHEN c.relkind IN ('r','p','v','m','f') THEN
        has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      WHEN c.relkind = 'S' THEN has_sequence_privilege(current_user, c.oid, 'USAGE,SELECT,UPDATE')
      ELSE false END
  `).resolves.toEqual([]);
  const protectedTables = [
    'conversation_meta', 'conversations', 'messages', 'whatsapp_batches', 'whatsapp_credentials',
    'whatsapp_inbox', 'whatsapp_media_jobs', 'whatsapp_pilot_attempts', 'whatsapp_pilot_controls',
    'whatsapp_sends',
  ];
  await expect(receive.$queryRaw`
    SELECT c.relname AS name, c.relowner::regrole::text AS owner,
      c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'saas' AND c.relkind = 'r' AND c.relname = ANY(${protectedTables}::text[])
    ORDER BY name
  `).resolves.toEqual(protectedTables.map((name) => ({ name, owner: 'nexo_migrator', rls: true, forced: true })));
});

it('T3 dry: scopes tenant contact RLS and clears request identity on the same pooled connection', async () => {
  const designated = await seedReceiveOnly();
  const other = await seedTenant({ receive: true, batches: true, send: false, media: false });
  const eventId = 'wamid.t3-scoped';
  await acceptSimulated([messageEvent(other, { externalId: eventId })]);
  expect(await drain(other, 'simulated')).toBe(1);
  const epoch = await currentEpoch();
  await expect(changeReceiveOnlyPilot(platform, designated.operator, 'resume', epoch)).resolves.toEqual({
    status: 'changed', epoch: epoch + 1n,
  });
  expect(await acceptReceiveOnly([messageEvent(designated, { externalId: eventId })])).toBe(1);
  expect(await drain(designated)).toBe(1);
  const a = await reader(designated);
  const b = await reader(other);
  const single = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime', 1);
  const phone = designated.senders[0]!;
  const snapshot = async (tx: Prisma.TransactionClient) => only(await tx.$queryRaw<{
    pid: number; tenant: string | null; session: string | null; tenants: string[];
  }[]>`
    SELECT pg_backend_pid() AS pid, nullif(current_setting('nexo.tenant_id', true), '') AS tenant,
      nullif(current_setting('nexo.session_id', true), '') AS session,
      ARRAY(SELECT tenant_id::text FROM saas.citizens WHERE phone = ${phone}
        AND tenant_id IN (${designated.tenantId}::uuid, ${other.tenantId}::uuid)) AS tenants
  `);
  try {
    const initial = await snapshot(single);
    expect(initial).toEqual({ pid: expect.any(Number), tenant: null, session: null, tenants: [] });
    await expect(runInTenant(single, a, designated.tenantId, randomUUID(), undefined, snapshot)).resolves.toEqual({
      pid: initial.pid, tenant: designated.tenantId, session: a.sessionId, tenants: [designated.tenantId],
    });
    await expect(snapshot(single)).resolves.toEqual(initial);
    await expect(runInTenant(single, a, other.tenantId, randomUUID(), undefined, snapshot)).rejects.toMatchObject({
      status: 403, message: 'tenant_access_denied',
    });
    await expect(runInTenant(single, b, other.tenantId, randomUUID(), undefined, snapshot)).resolves.toEqual({
      pid: initial.pid, tenant: other.tenantId, session: b.sessionId, tenants: [other.tenantId],
    });
    await expect(snapshot(single)).resolves.toEqual(initial);
  } finally {
    await single.$disconnect();
  }
});

// The existing SaaS-only runner need not deploy the separate legacy database.
// The dual-schema dry acceptance run explicitly opts in; a skip is not evidence.
const legacyAcceptance = process.env.SAAS_TEST_LEGACY_DATABASE_URL ? it : it.skip;
legacyAcceptance('T3 dry: projects signed bot-eligible input without touching configured legacy AI or queued campaigns', async () => {
  const legacyUrl = disposableUrl('SAAS_TEST_LEGACY_DATABASE_URL', 'nexo_migrator', 'nexo_phase01_legacy_test');
  const legacy = new PrismaClient({ datasources: { db: { url: legacyUrl.toString() } } });
  const receiveUrl = disposableUrl('SAAS_TEST_RECEIVE_DATABASE_URL', 'nexo_receive');
  const auditedReceive = new PrismaClient({
    datasources: { db: { url: receiveUrl.toString() } },
    log: [{ emit: 'event', level: 'query' }],
  });
  const receiveQueries: string[] = [];
  auditedReceive.$on('query', ({ query }) => receiveQueries.push(query));
  const outbound = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected outbound fetch'));
  const tcp = jest.spyOn(Socket.prototype, 'connect');
  let profile: Awaited<ReturnType<typeof createReceiveOnlyWhatsAppProfile>> | undefined;
  let stopWorkers: (() => Promise<void>) | undefined;
  try {
    const cluster = await migrator.$queryRaw`SELECT current_setting('cluster_name') AS cluster`;
    await expect(legacy.$queryRaw`SELECT current_setting('cluster_name') AS cluster`).resolves.toEqual(cluster);
    await expect(legacy.$queryRaw`SELECT current_schema()::text AS schema`).resolves.toEqual([{ schema: 'public' }]);
    const scope = await seedReceiveOnly();
    const member = await reader(scope);
    await expect(runInTenant(runtime, member, scope.tenantId, randomUUID(), undefined, (tx) => tx.$queryRaw`
      SELECT slug, contracted, available FROM saas.entitlements(${scope.tenantId}::uuid)
      WHERE slug IN ('ai_agents', 'whatsapp.campaigns') ORDER BY slug
    `)).resolves.toEqual([
      { slug: 'ai_agents', contracted: true, available: false },
      { slug: 'whatsapp.campaigns', contracted: true, available: false },
    ]);
    await expect(migrator.$queryRaw`
      SELECT p.code, p.version, l.value FROM saas.subscriptions s JOIN saas.plans p ON p.id = s.plan_id
      JOIN saas.plan_limits l ON l.plan_id = p.id
      WHERE s.tenant_id = ${scope.tenantId}::uuid AND l.limit_key = 'ai_agents'
    `).resolves.toEqual([{ code: 'pro', version: 1, value: 10n }]);

    // The external line/phone and sender are deliberately the same across the
    // boundary, but no legacy workers, credentials, or API routes are mounted.
    const phone = scope.senders[0]!;
    const agent = await legacy.aiAgent.create({ data: {
      slug: `inbound-${scope.phoneNumberId}`, name: 'Dry agent', provider: 'openai', model: 'gpt-4o-mini',
    } });
    const line = await legacy.communicationLine.create({ data: {
      channel: 'whatsapp', externalIdentifier: scope.phoneNumberId, whatsappPhoneNumberId: scope.phoneNumberId,
      whatsappBusinessAccountId: scope.metaWabaId, displayName: 'Dry legacy line', provider: 'meta',
      agentId: agent.id, aiEnabled: false,
    } });
    const citizen = await legacy.citizen.create({ data: { phone } });
    const conversation = await legacy.conversation.create({ data: {
      citizenId: citizen.id, attendanceMode: 'bot', botEnabled: true,
      meta: { create: { communicationLineId: line.id, flowState: 'BOT_FLOW' } },
    }, include: { meta: true } });
    expect(conversation.meta).toMatchObject({ communicationLineId: line.id, flowState: 'BOT_FLOW', version: 0 });
    expect(isBotAllowed({
      flowState: conversation.meta!.flowState, attendanceMode: conversation.attendanceMode,
      botEnabled: conversation.botEnabled,
    })).toBe(true);
    // This is a read-only call to the real resolver, not an AI runtime invocation.
    const registry = new AgentRegistry(legacy as ConstructorParameters<typeof AgentRegistry>[0]);
    await expect(registry.resolveLineAgent({ channel: 'whatsapp', externalIdentifier: scope.phoneNumberId }))
      .resolves.toBeUndefined();
    const author = await legacy.user.create({ data: {
      email: `${randomUUID()}@example.invalid`, hashedPassword: 'no-login',
    } });
    const campaign = await legacy.campaign.create({ data: {
      name: 'Dry queued campaign', purpose: 'Receive boundary fixture', lineId: line.id,
      phoneNumberId: scope.phoneNumberId, templateId: '123',
      templateSnapshot: {
        id: '123', name: 'saludo', language: 'es_MX', category: 'UTILITY', status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Hola' }],
      },
      mappings: {}, source: 'csv', total: 1, createdBy: author.id, idempotencyKey: randomUUID(),
      requestHash: 'dry-fixture', consentConfirmedAt: new Date(),
      recipients: { create: { phone, citizenId: citizen.id, variables: {} } },
    } });
    const legacySnapshot = () => legacy.$transaction([
      legacy.conversation.findUniqueOrThrow({ where: { id: conversation.id }, include: { meta: true } }),
      legacy.communicationLine.findUniqueOrThrow({ where: { id: line.id }, include: { agent: true } }),
      legacy.campaign.findUniqueOrThrow({ where: { id: campaign.id }, include: { recipients: true } }),
      legacy.message.count(), legacy.inboxEvent.count(), legacy.aiRun.count(), legacy.aiToolCall.count(),
      legacy.outboxEvent.count(),
    ]);
    const legacyBefore = await legacySnapshot();
    expect(legacyBefore[1]).toMatchObject({ aiEnabled: false, agent: { id: agent.id, isActive: true } });
    expect(legacyBefore[2]).toMatchObject({
      status: 'queued', recipients: [{ status: 'pending', dispatchState: 'queued', attempts: 0, messageId: null }],
    });
    expect(legacyBefore.slice(3)).toEqual([0, 0, 0, 0, 0]);

    const effectSnapshot = () => migrator.$queryRaw`
      SELECT g.send, g.media, c.armed_until,
        (SELECT count(*)::int FROM saas.whatsapp_sends WHERE tenant_id = c.tenant_id) AS sends,
        (SELECT count(*)::int FROM saas.whatsapp_pilot_attempts WHERE control_id = c.id) AS attempts,
        (SELECT count(*)::int FROM saas.messages WHERE tenant_id = c.tenant_id AND direction = 'outbound') AS outgoing,
        (SELECT count(*)::int FROM saas.whatsapp_media_jobs WHERE tenant_id = c.tenant_id) AS media_jobs
      FROM saas.whatsapp_pilot_controls c JOIN saas.whatsapp_simulation_gates g USING (tenant_id, integration_id)
      WHERE c.tenant_id = ${scope.tenantId}::uuid
    `;
    const epoch = await currentEpoch();
    await expect(changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch)).resolves.toEqual({
      status: 'changed', epoch: epoch + 1n,
    });
    const effectsBefore = await effectSnapshot();
    expect(effectsBefore).toEqual([{
      send: false, media: false, armed_until: null, sends: 0, attempts: 0, outgoing: 0, media_jobs: 0,
    }]);
    const profileOptions = {
      runtime, worker: auditedReceive, credentialKey, jwtSecret: 'dry-fixture-not-a-real-signing-secret',
      secureCookies: false, webOrigin: 'http://127.0.0.1',
    };
    profile = await createReceiveOnlyWhatsAppProfile(profileOptions);
    const first = `wamid.t3-first-${scope.phoneNumberId}`;
    const second = `wamid.t3-second-${scope.phoneNumberId}`;
    const projected = () => migrator.$queryRaw`
      SELECT m.external_message_id AS id, m.direction, m.body, cm.flow_state, cm.version,
        cm.fsm_lock_token, cm.fsm_locked_at
      FROM saas.messages m JOIN saas.conversation_meta cm USING (tenant_id, line_id, conversation_id)
      WHERE m.tenant_id = ${scope.tenantId}::uuid AND m.line_id = ${scope.lineId}::uuid
      ORDER BY m.external_message_id
    `;
    const inbound = { direction: 'inbound', body: 'hello', flow_state: 'BOT_FLOW',
      fsm_lock_token: null, fsm_locked_at: null };
    await post(profile.app, scope, delivery(scope, phone, first)).expect(204, '');
    expect(await inboxCount(scope, first)).toBe(1);
    await profile.pump();
    await expect(projected()).resolves.toEqual([{ id: first, ...inbound, version: 1 }]);
    // The shared projection advances the metadata version once per inbound
    // batch. A second delivery enters the same BOT_FLOW; its replay adds none.
    await post(profile.app, scope, delivery(scope, phone, second)).expect(204, '');
    await post(profile.app, scope, delivery(scope, phone, second)).expect(204, '');
    expect(await inboxCount(scope, second)).toBe(1);
    expect(await messageCount(scope, second)).toBe(0);
    await profile.io.close();
    profile = await createReceiveOnlyWhatsAppProfile(profileOptions);
    const workerFailure = jest.fn();
    stopWorkers = profile.startWorkers(workerFailure);
    for (let i = 0; i < 20 && !(await messageCount(scope, second)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await stopWorkers();
    stopWorkers = undefined;
    expect(workerFailure).not.toHaveBeenCalled();
    await expect(projected()).resolves.toEqual([
      { id: first, ...inbound, version: 2 }, { id: second, ...inbound, version: 2 },
    ]);
    await expect(effectSnapshot()).resolves.toEqual(effectsBefore);
    await expect(legacySnapshot()).resolves.toEqual(legacyBefore);
    // Capture actual DB port calls, not parameters or output. A denied call to a
    // dispatch port also fails the allowlist, even if swallowed by the caller.
    const sqlPorts = receiveQueries.flatMap((query) =>
      Array.from(query.matchAll(/(?:SELECT\s+|FROM\s+)saas\.(\w+)\(/gi), ([, port]) => port),
    );
    // An extra idle poll is harmless; all non-claim calls must still match exactly.
    expect(sqlPorts.filter((port) => port === 'claim_receive_only_whatsapp_batch').length).toBeGreaterThanOrEqual(2);
    expect(sqlPorts.filter((port) => port !== 'claim_receive_only_whatsapp_batch')).toEqual([
      'read_receive_only_whatsapp_directory', 'accept_receive_only_whatsapp_delivery',
      'process_receive_only_whatsapp_batch',
      'read_receive_only_whatsapp_directory', 'accept_receive_only_whatsapp_delivery',
      'read_receive_only_whatsapp_directory', 'accept_receive_only_whatsapp_delivery',
      'process_receive_only_whatsapp_batch',
    ]);
    for (const boundary of [FsmRouterV2, AIService, CampaignWorkerService, CampaignStatusService, WhatsAppProvider, outbound]) {
      expect(boundary).not.toHaveBeenCalled();
    }
    // Supertest exercises real loopback sockets (positive control); any JS
    // TCP destination outside that namespace's loopback fails the scenario.
    const observedHosts = tcp.mock.calls.map((args: unknown[]) => {
      const [arg, host] = Array.isArray(args[0]) ? args[0] : args;
      return typeof arg === 'object' && arg !== null && 'host' in arg ? arg.host : host;
    });
    expect(observedHosts.length).toBeGreaterThan(0);
    expect(observedHosts.every((host) => host === '127.0.0.1' || host === '::1')).toBe(true);
  } finally {
    await stopWorkers?.();
    await profile?.io.close();
    tcp.mockRestore();
    outbound.mockRestore();
    await Promise.all([legacy.$disconnect(), auditedReceive.$disconnect()]);
  }
});

it('designates a closed receive-only pilot', async () => {
  const scope = await seedReceiveOnly();
  const control = only(
    await migrator.$queryRaw<{ mode: string; reason: string; armed: Date | null; senders: string[] }[]>`
    SELECT mode, inbound_suspended_reason AS reason, armed_until AS armed, inbound_senders AS senders
    FROM saas.whatsapp_pilot_controls WHERE id = 1
  `,
  );
  expect(control).toEqual({
    mode: 'receive_only',
    reason: 'manual',
    armed: null,
    senders: scope.senders,
  });
});

it('rejects send-enabled tenants for receive-only designation', async () => {
  const sendEnabled = await seedTenant({ receive: true, batches: true, send: true, media: false });
  await expect(initReceiveOnly(sendEnabled)).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('rejects media-enabled tenants for receive-only designation', async () => {
  const mediaEnabled = await seedTenant({ receive: true, batches: true, send: false, media: true });
  await expect(initReceiveOnly(mediaEnabled)).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('refuses designation when pending outbound work exists', async () => {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  await seedPendingSend(scope);
  const sends = () => migrator.$queryRaw`
    SELECT to_jsonb(s) AS row FROM saas.whatsapp_sends s WHERE tenant_id = ${scope.tenantId}::uuid
  `;
  const before = await sends();
  expect(before).toEqual([{ row: expect.objectContaining({ state: 'queued' }) }]);
  await expect(initReceiveOnly(scope)).rejects.toMatchObject({ meta: { code: '23514' } });
  await expect(sends()).resolves.toEqual(before);
  await expect(migrator.$queryRaw`
    SELECT (SELECT count(*)::int FROM saas.whatsapp_pilot_controls WHERE tenant_id = t.id) AS designations,
      (SELECT count(*)::int FROM saas.whatsapp_pilot_attempts a
        JOIN saas.whatsapp_sends s ON s.id = a.job_id WHERE s.tenant_id = t.id) AS attempts
    FROM saas.tenants t WHERE t.id = ${scope.tenantId}::uuid
  `).resolves.toEqual([{ designations: 0, attempts: 0 }]);
});

it.each(['designation', 'admission'] as const)('serializes receive-only designation against in-flight simulation %s', async (first) => {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  const event = messageEvent(scope, { externalId: 'wamid.concurrent-designation' });
  let holder = 0;
  let waiting = 0;
  let contender: Promise<string> | undefined;
  const pid = async (tx: Prisma.TransactionClient) =>
    only(await tx.$queryRaw<{ id: number }[]>`SELECT pg_backend_pid() AS id`).id;
  await withHeldTransaction(first === 'designation' ? migrator : worker, async (tx) => {
    holder = await pid(tx);
    if (first === 'designation') await initReceiveOnly(scope, scope.senders, tx);
    else await expect(acceptSimulated([event], tx)).resolves.toBe(1);
  }, async () => {
    const client = first === 'designation' ? worker : migrator;
    contender = client.$transaction(async (tx) => {
      waiting = await pid(tx);
      if (first === 'designation') await acceptSimulated([event], tx);
      else await initReceiveOnly(scope, scope.senders, tx);
    }).then(() => 'unexpected_commit', (error: { meta?: { code?: string } }) => error.meta?.code ?? 'unclassified');
    let blocked = false;
    for (let i = 0; i < 30 && !blocked; i++) {
      if (waiting) {
        const [state] = await migrator.$queryRaw<{ blocked: boolean }[]>`
          SELECT ${holder}::int = ANY(pg_blocking_pids(${waiting}::int)) AS blocked
        `;
        blocked = state?.blocked ?? false;
      }
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(blocked).toBe(true);
  });
  expect(await contender).toBe(first === 'designation' ? '42501' : '23514');
  expect(await inboxCount(scope, event.externalId)).toBe(first === 'designation' ? 0 : 1);
  if (first === 'admission') await expect(drain(scope, 'simulated')).resolves.toBe(1);
});

it('refuses designation when the line carries unresolved inbound work', async () => {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  expect(await acceptSimulated([messageEvent(scope, { externalId: 'wamid.pending-inbound' })])).toBe(1);
  await expect(initReceiveOnly(scope)).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('refuses designation when the line has visible history outside the declared senders', async () => {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  expect(
    await acceptSimulated([
      messageEvent(scope, { externalId: 'wamid.third-party-history', phone: '529622224488' }),
    ]),
  ).toBe(1);
  await drain(scope, 'simulated');
  await expect(initReceiveOnly(scope)).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('refuses designation when the line has preexisting visible history from a declared sender', async () => {
  const scope = await seedTenant({ receive: true, batches: true, send: false, media: false });
  expect(await acceptSimulated([messageEvent(scope, { externalId: 'wamid.declared-history' })])).toBe(1);
  await drain(scope, 'simulated');
  await expect(initReceiveOnly(scope)).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('projects a message from a newly rotated sender without a pre-provisioned contact', async () => {
  const scope = await seedReceiveOnly();
  const nextSender = '529622224488';
  const epoch = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch),
  ).resolves.toEqual({ status: 'changed', epoch: epoch + 1n });
  const rotated = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'senders', rotated, [nextSender]),
  ).resolves.toEqual({ status: 'changed', epoch: rotated + 1n });
  const suspended = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'resume', suspended),
  ).resolves.toEqual({ status: 'changed', epoch: suspended + 1n });

  await acceptReceiveOnly([messageEvent(scope, { phone: nextSender, externalId: 'wamid.post-rotation-new' })]);
  await drain(scope);
  expect(await messageCount(scope, 'wamid.post-rotation-new')).toBe(1);
  const contact = only(
    await migrator.$queryRaw<{ phone: string }[]>`
    SELECT phone FROM saas.citizens WHERE (tenant_id, phone) = (${scope.tenantId}::uuid, ${nextSender})
  `,
  );
  expect(contact.phone).toBe(nextSender);
  await expect(
    migrator.$queryRaw`SELECT count(*)::int AS value FROM saas.whatsapp_contact_creations WHERE tenant_id = ${scope.tenantId}::uuid`,
  ).resolves.toEqual([{ value: 1 }]);
});

it('drains a pre-rotation ACKed event from a sender removed by rotation', async () => {
  const scope = await seedReceiveOnly();
  const removed = scope.senders[0]!;
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await acceptReceiveOnly([messageEvent(scope, { phone: removed, externalId: 'wamid.pre-rotation' })]);
  const afterAdmit = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'senders', afterAdmit, [scope.senders[1]!]);

  await drain(scope);
  expect(await messageCount(scope, 'wamid.pre-rotation')).toBe(1);
  const contact = only(
    await migrator.$queryRaw<{ phone: string }[]>`
    SELECT phone FROM saas.citizens WHERE (tenant_id, phone) = (${scope.tenantId}::uuid, ${removed})
  `,
  );
  expect(contact.phone).toBe(removed);
});


it('keeps another tenant simulation active while the receive-only pilot is suspended', async () => {
  const scope = await seedReceiveOnly();
  const simulation = await seedTenant({ receive: true, batches: true, send: true, media: false });
  expect(
    await acceptSimulated([messageEvent(simulation, { externalId: 'wamid.simulation-while-suspended' })]),
  ).toBe(1);
  expect(await inboxCount(simulation, 'wamid.simulation-while-suspended')).toBe(1);
});

it('returns exactly one encrypted directory tuple and isolates the receive principal', async () => {
  const scope = await seedReceiveOnly();
  const rows = await receive.$queryRaw<
    { app_secret: Buffer; verify_token: Buffer; inbound_senders: string[]; ingress_suspended: boolean }[]
  >`
    SELECT app_secret, verify_token, inbound_senders, ingress_suspended
    FROM saas.read_receive_only_whatsapp_directory(${scope.integrationId}::uuid)
  `;
  expect(rows).toHaveLength(1);
  const row = only(rows);
  expect(row.app_secret).toBeInstanceOf(Buffer);
  expect(row.verify_token).toBeInstanceOf(Buffer);
  expect(row.app_secret.toString('utf8')).not.toContain(appSecret);
  expect(row.verify_token.toString('utf8')).not.toContain(verifyToken);
  expect(row.inbound_senders).toEqual(scope.senders);
  expect(row.ingress_suspended).toBe(true);

  const privileges = only(
    await migrator.$queryRaw<{
      receive_accept_receive_only: boolean;
      receive_read_directory: boolean;
      receive_claim: boolean;
      receive_process: boolean;
      receive_retry: boolean;
      receive_accept_simulated: boolean;
      receive_accept_engine: boolean;
      receive_claim_simulated: boolean;
      receive_process_simulated: boolean;
      receive_claim_send: boolean;
      receive_claim_media: boolean;
      receive_process_receipt: boolean;
      receive_credentials_select: boolean;
      receive_controls_select: boolean;
      receive_inbox_select: boolean;
      receive_messages_select: boolean;
      worker_accept_receive_only: boolean;
      worker_accept_simulated: boolean;
      worker_accept_engine: boolean;
      worker_credentials_select: boolean;
      worker_controls_select: boolean;
    }[]>`
    SELECT has_function_privilege('nexo_receive', 'saas.accept_receive_only_whatsapp_delivery(jsonb)', 'EXECUTE') AS receive_accept_receive_only,
      has_function_privilege('nexo_receive', 'saas.read_receive_only_whatsapp_directory(uuid)', 'EXECUTE') AS receive_read_directory,
      has_function_privilege('nexo_receive', 'saas.claim_receive_only_whatsapp_batch(uuid, integer)', 'EXECUTE') AS receive_claim,
      has_function_privilege('nexo_receive', 'saas.process_receive_only_whatsapp_batch(uuid, uuid)', 'EXECUTE') AS receive_process,
      has_function_privilege('nexo_receive', 'saas.retry_receive_only_whatsapp_batch(uuid, uuid)', 'EXECUTE') AS receive_retry,
      has_function_privilege('nexo_receive', 'saas.accept_simulated_whatsapp_delivery(jsonb)', 'EXECUTE') AS receive_accept_simulated,
      has_function_privilege('nexo_receive', 'saas.accept_simulated_whatsapp_delivery_engine(jsonb)', 'EXECUTE') AS receive_accept_engine,
      has_function_privilege('nexo_receive', 'saas.claim_simulated_whatsapp_batch(uuid, integer)', 'EXECUTE') AS receive_claim_simulated,
      has_function_privilege('nexo_receive', 'saas.process_simulated_whatsapp_batch(uuid, uuid)', 'EXECUTE') AS receive_process_simulated,
      has_function_privilege('nexo_receive', 'saas.claim_simulated_whatsapp_send(uuid)', 'EXECUTE') AS receive_claim_send,
      has_function_privilege('nexo_receive', 'saas.claim_simulated_whatsapp_media(uuid)', 'EXECUTE') AS receive_claim_media,
      has_function_privilege('nexo_receive', 'saas.process_simulated_whatsapp_receipt(uuid)', 'EXECUTE') AS receive_process_receipt,
      has_table_privilege('nexo_receive', 'saas.whatsapp_credentials', 'SELECT') AS receive_credentials_select,
      has_table_privilege('nexo_receive', 'saas.whatsapp_pilot_controls', 'SELECT') AS receive_controls_select,
      has_table_privilege('nexo_receive', 'saas.whatsapp_inbox', 'SELECT') AS receive_inbox_select,
      has_table_privilege('nexo_receive', 'saas.messages', 'SELECT') AS receive_messages_select,
      has_function_privilege('nexo_worker', 'saas.accept_receive_only_whatsapp_delivery(jsonb)', 'EXECUTE') AS worker_accept_receive_only,
      has_function_privilege('nexo_worker', 'saas.accept_simulated_whatsapp_delivery(jsonb)', 'EXECUTE') AS worker_accept_simulated,
      has_function_privilege('nexo_worker', 'saas.accept_simulated_whatsapp_delivery_engine(jsonb)', 'EXECUTE') AS worker_accept_engine,
      has_table_privilege('nexo_worker', 'saas.whatsapp_credentials', 'SELECT') AS worker_credentials_select,
      has_table_privilege('nexo_worker', 'saas.whatsapp_pilot_controls', 'SELECT') AS worker_controls_select
  `,
  );
  expect(privileges).toEqual({
    receive_accept_receive_only: true,
    receive_read_directory: true,
    receive_claim: true,
    receive_process: true,
    receive_retry: true,
    receive_accept_simulated: false,
    receive_accept_engine: false,
    receive_claim_simulated: false,
    receive_process_simulated: false,
    receive_claim_send: false,
    receive_claim_media: false,
    receive_process_receipt: false,
    receive_credentials_select: false,
    receive_controls_select: false,
    receive_inbox_select: false,
    receive_messages_select: false,
    worker_accept_receive_only: false,
    worker_accept_simulated: true,
    worker_accept_engine: false,
    worker_credentials_select: false,
    worker_controls_select: false,
  });
  // The receive principal has no table read at all: the privilege itself is
  // absent, so the store fails closed instead of reaching row-level security.
  await expect(receive.$queryRaw`SELECT count(*) FROM saas.whatsapp_credentials`).rejects.toThrow();
  await expect(receive.$queryRaw`SELECT count(*) FROM saas.whatsapp_pilot_controls`).rejects.toThrow();
  await expect(receive.$queryRaw`SELECT count(*) FROM saas.whatsapp_inbox`).rejects.toThrow();
});

it('keeps GET read-only during suspension and fails POST closed until resumed', async () => {
  const scope = await seedReceiveOnly();
  const { app, persist } = await server(scope);
  const challenge = request(app)
    .get(`/api/saas/webhooks/whatsapp/${scope.integrationId}`)
    .query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1158201444' });
  await challenge.expect(200).expect('1158201444');

  await post(app, scope, delivery(scope)).expect(503);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(0);

  const epoch = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch),
  ).resolves.toEqual({ status: 'changed', epoch: epoch + 1n });
  await post(app, scope, delivery(scope)).expect(204);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(1);
  expect(persist).toBeDefined();
});

it('supports suspend/resume/senders with CAS and emergency suspend without CAS', async () => {
  const scope = await seedReceiveOnly();
  const first = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'resume', first + 5n),
  ).resolves.toEqual({ status: 'unconfirmed', reason: 'serialization' });
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'suspend', 999n),
  ).resolves.toEqual({ status: 'changed', epoch: first });
  expect(await readReceiveOnlyPilotOperatorState(platform, scope.operator)).toEqual({
    epoch: first,
    suspended: true,
    reason: 'manual',
    inbound_senders: scope.senders,
  });

  const second = await currentEpoch();
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'resume', second),
  ).resolves.toEqual({ status: 'changed', epoch: second + 1n });
  const revised = ['529622224466'];
  await expect(
    changeReceiveOnlyPilot(platform, scope.operator, 'senders', second + 1n, revised),
  ).resolves.toEqual({ status: 'changed', epoch: second + 2n });
  expect(await readReceiveOnlyPilotOperatorState(platform, scope.operator)).toEqual({
    epoch: second + 2n,
    suspended: true,
    reason: 'senders_changed',
    inbound_senders: revised,
  });
  const control = only(
    await migrator.$queryRaw<{ armed: Date | null; reason: string }[]>`
    SELECT armed_until AS armed, suspended_reason AS reason FROM saas.whatsapp_pilot_controls WHERE id = 1
  `,
  );
  expect(control).toEqual({ armed: null, reason: 'manual' });
});

it('enforces an independent inbound sender allowlist with atomic mixed rejection', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);

  const { app } = await server(scope);
  await post(app, scope, delivery(scope, '529622224488')).expect(403);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(0);

  const mixed = delivery(scope);
  mixed.entry[0].changes.push({
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: scope.phoneNumberId },
      messages: [
        { id: 'wamid.third-party', from: '529622224488', timestamp: '1760000000', type: 'text', text: { body: 'no' } },
      ],
    },
  });
  await post(app, scope, mixed).expect(403);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(0);
  expect(await inboxCount(scope, 'wamid.third-party')).toBe(0);
});

it('isolates tenants and lines and leaves ordinary simulation tenants unchanged', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);

  const otherLine = await seedTenant({ receive: true, batches: true, send: false, media: false });
  const { app } = await server(scope);
  const wrongWaba = delivery(scope, scope.senders[0], 'wamid.wrong-waba');
  wrongWaba.entry[0]!.id = otherLine.metaWabaId;
  await post(app, scope, wrongWaba).expect(403, { error: 'unresolved_context' });
  const wrongLine = delivery(scope, scope.senders[0], 'wamid.wrong-line');
  wrongLine.entry[0]!.changes[0]!.value.metadata = { phone_number_id: otherLine.phoneNumberId };
  await post(app, scope, wrongLine).expect(403, { error: 'unresolved_context' });
  for (const id of ['wamid.wrong-waba', 'wamid.wrong-line']) {
    expect(await inboxCount(scope, id)).toBe(0);
    expect(await inboxCount(otherLine, id)).toBe(0);
  }
  await expect(
    receive.$queryRaw`SELECT saas.accept_receive_only_whatsapp_delivery(${JSON.stringify([
      messageEvent(scope, { lineId: otherLine.lineId, wabaId: otherLine.wabaId, phoneNumberId: otherLine.phoneNumberId }),
    ])}::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(
    receive.$queryRaw`SELECT saas.accept_receive_only_whatsapp_delivery(${JSON.stringify([
      messageEvent(otherLine),
    ])}::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });

  const simulation = await seedTenant({ receive: true, batches: true, send: true, media: false });
  expect(await acceptSimulated([messageEvent(simulation, { externalId: 'wamid.simulation' })])).toBe(1);
  expect(await inboxCount(simulation, 'wamid.simulation')).toBe(1);
});

it('denies direct dispatch and leaves zero sends after full reception', async () => {
  const scope = await seedReceiveOnly();
  await expect(
    migrator.$executeRaw`
    INSERT INTO saas.whatsapp_sends (tenant_id, line_id, conversation_id, message_id, integration_id,
      actor_member_id, actor_user_id, actor_session_id, request_key, dispatch_phone, state)
    VALUES (${scope.tenantId}::uuid, ${scope.lineId}::uuid, gen_random_uuid(), gen_random_uuid(),
      ${scope.integrationId}::uuid, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
      'direct-dispatch', '529622224466', 'queued')
  `,
  ).rejects.toMatchObject({ meta: { code: '42501' } });

  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await acceptReceiveOnly([messageEvent(scope, { externalId: 'wamid.zero-dispatch' })]);
  await drain(scope);
  await expect(
    migrator.$queryRaw`SELECT count(*)::int AS value FROM saas.whatsapp_sends WHERE tenant_id = ${scope.tenantId}::uuid`,
  ).resolves.toEqual([{ value: 0 }]);
});

it('persists durably before ACK, deduplicates retries, and admits multi-event deliveries', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  const { app } = await server(scope);

  await post(app, scope, delivery(scope)).expect(204);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(1);
  await post(app, scope, delivery(scope)).expect(204);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(1);

  const multi = delivery(scope);
  multi.entry[0].changes[0].value.messages = [
    { id: 'wamid.multi-1', from: scope.senders[0], timestamp: '1760000000', type: 'text', text: { body: 'one' } },
    { id: 'wamid.multi-2', from: scope.senders[1], timestamp: '1760000001', type: 'text', text: { body: 'two' } },
  ];
  await post(app, scope, multi).expect(204);
  expect(await inboxCount(scope, 'wamid.multi-1')).toBe(1);
  expect(await inboxCount(scope, 'wamid.multi-2')).toBe(1);
  expect(await drain(scope)).toBeGreaterThan(0);
  expect(await messageCount(scope, 'wamid.multi-1')).toBe(1);
  expect(await messageCount(scope, 'wamid.multi-2')).toBe(1);
});

it('commits before ACK and recovers through polling after a failed wake hint', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  const wake = jest.fn(async () => {
    throw new Error('fixture broker unavailable');
  });
  const { app } = await server(scope, wake);
  await post(app, scope, delivery(scope)).expect(204);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(1);
  expect(wake).toHaveBeenCalledTimes(1);
  await drain(scope);
  expect(await messageCount(scope, 'wamid.receive-only')).toBe(1);
});

it.each(['row', 'pool'] as const)('fails without ACK under receive-only %s contention and recovers', async (kind) => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await expect(changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch)).resolves.toEqual({
    status: 'changed', epoch: epoch + 1n,
  });
  const single = disposable('SAAS_TEST_RECEIVE_DATABASE_URL', 'nexo_receive', 1);
  const profile = await createReceiveOnlyWhatsAppProfile({
    runtime, worker: single, credentialKey, jwtSecret: 'fixture-only-receive-contention-secret',
    secureCookies: false, webOrigin: 'http://127.0.0.1',
  });
  const id = `wamid.contention-${kind}`;
  const body = delivery(scope, scope.senders[0], id);
  try {
    await withHeldTransaction(kind === 'row' ? migrator : single, (tx) => kind === 'row'
      ? tx.$queryRaw`SELECT id FROM saas.whatsapp_lines WHERE id = ${scope.lineId}::uuid FOR UPDATE`
      : tx.$queryRaw`SELECT 1`, async () => {
      await post(profile.app, scope, body).expect(503, {
        error: kind === 'row' ? 'inbox_unavailable' : 'directory_unavailable',
      });
      expect(await inboxCount(scope, id)).toBe(0);
    });
    expect(await inboxCount(scope, id)).toBe(0);
    await post(profile.app, scope, body).expect(204);
    expect(await inboxCount(scope, id)).toBe(1);
  } finally {
    await profile.io.close();
    await single.$disconnect();
  }
}, 10_000);

it('cannot dispatch if the operator cannot confirm receive-only suspension', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await expect(changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch)).resolves.toEqual({
    status: 'changed', epoch: epoch + 1n,
  });
  await withHeldTransaction(migrator, (tx) => tx.$queryRaw`
    SELECT id FROM saas.whatsapp_pilot_controls WHERE tenant_id = ${scope.tenantId}::uuid FOR UPDATE
  `, async () => {
    await expect(changeReceiveOnlyPilot(platform, scope.operator, 'suspend', epoch + 1n)).resolves.toEqual({
      status: 'unconfirmed', reason: 'database_unavailable',
    });
    const row = only(await migrator.$queryRaw<{ active: boolean; canSend: boolean; jobs: number }[]>`
      SELECT c.inbound_suspended_reason = 'active' AS active,
        c.armed_until IS NOT NULL OR g.send AS "canSend",
        (SELECT count(*)::int FROM saas.whatsapp_sends s WHERE s.tenant_id = c.tenant_id) AS jobs
      FROM saas.whatsapp_pilot_controls c JOIN saas.whatsapp_simulation_gates g USING (tenant_id, integration_id)
      WHERE c.tenant_id = ${scope.tenantId}::uuid
    `);
    expect(row).toEqual({ active: true, canSend: false, jobs: 0 });
  });
  await expect(changeReceiveOnlyPilot(platform, scope.operator, 'suspend', epoch + 1n)).resolves.toEqual({
    status: 'changed', epoch: epoch + 2n,
  });
});

it('recovers a durably ACKed message through the composed poller after restart, with read access but no send', async () => {
  const scope = await seedReceiveOnly();
  const unrelated = await seedTenant({ receive: true, batches: true, send: false, media: false });
  const readerSession = await reader(scope);
  const outsider = await reader(unrelated);
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET realtime = true WHERE integration_id = ${scope.integrationId}::uuid
  `;
  const epoch = await currentEpoch();
  await expect(changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch)).resolves.toEqual({
    status: 'changed', epoch: epoch + 1n,
  });
  const jwtSecret = 'disposable-receive-only-jwt-secret';
  const token = ({ userId, sessionId }: typeof readerSession) =>
    jwt.sign({ sid: sessionId, typ: 'access' }, jwtSecret, {
      subject: userId, issuer: 'nexo-saas', audience: 'nexo-saas-api', expiresIn: '5m',
    });
  const broker = await createEmulatedWhatsAppWakeups(`receive-${randomUUID()}`);
  // Remove this test's topic so the real loopback emulator rejects publishing.
  await broker.close();
  const publish = jest.fn(() => broker.wakeups.publish());
  const fetchOriginal = globalThis.fetch;
  const outbound = jest.fn();
  const emulatorOrigin = `http://${process.env.PUBSUB_EMULATOR_HOST}`;
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof input === 'string' && new URL(input).origin === emulatorOrigin) return fetchOriginal(input, init);
    outbound(input);
    return Promise.reject(new Error('unexpected outbound request'));
  });
  const options = { runtime, worker: receive, credentialKey, jwtSecret, secureCookies: false, webOrigin: 'http://127.0.0.1' };
  let initial: Awaited<ReturnType<typeof createReceiveOnlyWhatsAppProfile>> | undefined;
  let restarted: Awaited<ReturnType<typeof createReceiveOnlyWhatsAppProfile>> | undefined;
  let stop: (() => Promise<void>) | undefined;
  const externalId = 'wamid.poll-after-restart';
  const lines = '/api/saas/communications/lines';
  try {
    initial = await createReceiveOnlyWhatsAppProfile({ ...options, wakeups: { ...broker.wakeups, publish } });
    const accepted = await post(initial.app, scope, delivery(scope, scope.senders[0], externalId));
    expect({ status: accepted.status, body: accepted.body }).toEqual({ status: 204, body: {} });
    expect(publish).toHaveBeenCalledTimes(1);
    await expect(publish.mock.results[0]?.value).rejects.toThrow('Pub/Sub emulator rejected a simulation request');
    expect(await inboxCount(scope, externalId)).toBe(1);
    expect(await messageCount(scope, externalId)).toBe(0);
    await initial.io.close();

    await migrator.$executeRaw`
      UPDATE saas.whatsapp_batches SET available_at = clock_timestamp()
      WHERE (tenant_id, line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
    `;
    restarted = await createReceiveOnlyWhatsAppProfile(options);
    const workerFailed = jest.fn();
    stop = restarted.startWorkers(workerFailed);
    for (let i = 0; i < 30 && !(await messageCount(scope, externalId)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await messageCount(scope, externalId)).toBe(1);
    expect(workerFailed).not.toHaveBeenCalled();

    const http = request(restarted.app);
    const access = token(readerSession);
    const listing = await http.get(lines).set('Authorization', `Bearer ${access}`).set('X-Tenant-Id', scope.tenantId).expect(200);
    expect(listing.body).toMatchObject({ mode: 'receive-only', items: [{ id: scope.lineId, realtime: true }] });
    const item = only(await migrator.$queryRaw<{ id: string }[]>`
      SELECT conversation_id AS id FROM saas.messages
      WHERE (tenant_id, line_id, external_message_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid, ${externalId})
    `);
    const conversation = `${lines}/${scope.lineId}/conversations/${item.id}`;
    const readDetail = () => http.get(conversation).set('Authorization', `Bearer ${access}`).set('X-Tenant-Id', scope.tenantId).expect(200);
    expect((await readDetail()).body.unreadCount).toBe('1');
    await http.post(`${conversation}/simulation/read`).set('Authorization', `Bearer ${access}`).set('X-Tenant-Id', scope.tenantId).expect(204);
    expect((await readDetail()).body.unreadCount).toBe('0');
    const forbidden = await http.post(`${conversation}/simulation/read`).set('Authorization', `Bearer ${token(outsider)}`).set('X-Tenant-Id', scope.tenantId);
    expect([403, 404]).toContain(forbidden.status);
    await http.post(`${conversation}/simulation/messages`).set('Authorization', `Bearer ${access}`).set('X-Tenant-Id', scope.tenantId).expect(404);
    const sends = only(await migrator.$queryRaw<{ value: number }[]>`
      SELECT count(*)::int AS value FROM saas.whatsapp_sends WHERE tenant_id = ${scope.tenantId}::uuid
    `);
    expect(sends.value).toBe(0);
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    await stop?.();
    if (restarted) await restarted.io.close();
    else await initial?.io.close();
    fetchSpy.mockRestore();
  }
});

it('keeps media pending without download', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  const { app } = await server(scope);
  const media = delivery(scope, scope.senders[0], 'wamid.media');
  media.entry[0].changes[0].value.messages = [
    {
      id: 'wamid.media',
      from: scope.senders[0],
      timestamp: '1760000000',
      type: 'image',
      image: { id: 'media-123', mime_type: 'image/png', caption: 'pic' },
    },
  ];
  await post(app, scope, media).expect(204);
  await drain(scope);
  const jobs = await migrator.$queryRaw<{ state: string; attachment_id: string | null; content: Buffer | null }[]>`
    SELECT j.state, j.attachment_id, j.content FROM saas.whatsapp_media_jobs j
    JOIN saas.whatsapp_inbox i ON i.id = j.inbox_id
    WHERE i.external_id = 'wamid.media'
  `;
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toEqual({ state: 'pending', attachment_id: null, content: null });
  await expect(
    migrator.$queryRaw`SELECT count(*)::int AS value FROM saas.conversation_attachments`,
  ).resolves.toEqual([{ value: 0 }]);
});

it('projects to canonical conversation/ticket/messages and authorized unread history', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await acceptReceiveOnly([messageEvent(scope, { externalId: 'wamid.history', body: 'hello history' })]);
  await drain(scope);

  const conversation = only(
    await migrator.$queryRaw<{ id: string; is_canonical: boolean }[]>`
    SELECT id, is_canonical FROM saas.conversations WHERE line_id = ${scope.lineId}::uuid
  `,
  );
  expect(conversation.is_canonical).toBe(true);
  await expect(
    migrator.$queryRaw`
    SELECT count(*)::int AS tickets, count(*)::int AS messages FROM saas.tickets
    WHERE line_id = ${scope.lineId}::uuid
  `,
  ).resolves.toEqual([{ tickets: 1, messages: 1 }]);

  const principal = await reader(scope);
  const detail = () =>
    runInTenant(runtime, principal, scope.tenantId, randomUUID(), undefined, (tx, ctx) =>
      conversationHistory.detail(tx, {
        tenantId: ctx.tenantId,
        lineId: scope.lineId,
        conversationId: conversation.id,
        membershipId: ctx.membershipId,
      }),
    );
  const history = () =>
    runInTenant(runtime, principal, scope.tenantId, randomUUID(), undefined, (tx, ctx) =>
      conversationHistory.messages(
        tx,
        {
          tenantId: ctx.tenantId,
          lineId: scope.lineId,
          conversationId: conversation.id,
          membershipId: ctx.membershipId,
        },
        { limit: 5 },
      ),
    );
  await expect(detail()).resolves.toMatchObject({ unreadCount: '1' });
  await expect(history()).resolves.toMatchObject({ items: [{ body: 'hello history' }] });
  await runInTenant(runtime, principal, scope.tenantId, randomUUID(), undefined, (tx) =>
    simulatedWhatsAppAttention.markRead(tx, {
      tenantId: scope.tenantId,
      lineId: scope.lineId,
      conversationId: conversation.id,
    }),
  );
  await expect(detail()).resolves.toMatchObject({ unreadCount: '0' });
});

it('preserves quotas, kill-switch state and never resets pilot attempts', async () => {
  const scope = await seedReceiveOnly();
  await expect(
    migrator.$queryRaw`SELECT count(*)::int AS value FROM saas.whatsapp_pilot_attempts`,
  ).resolves.toEqual([{ value: 0 }]);
  const quota = only(
    await migrator.$queryRaw<{ value: number }[]>`
    SELECT l.value FROM saas.plan_limits l JOIN saas.subscriptions s ON s.plan_id = l.plan_id
    WHERE s.tenant_id = ${scope.tenantId}::uuid AND l.limit_key = 'contacts'
  `,
  );

  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await changeReceiveOnlyPilot(platform, scope.operator, 'senders', epoch + 1n, ['529622224466']);
  await changeReceiveOnlyPilot(platform, scope.operator, 'suspend', 0n);

  const control = only(
    await migrator.$queryRaw<{ armed: Date | null; reason: string; mode: string }[]>`
    SELECT armed_until AS armed, suspended_reason AS reason, mode FROM saas.whatsapp_pilot_controls WHERE id = 1
  `,
  );
  expect(control).toEqual({ armed: null, reason: 'manual', mode: 'receive_only' });
  await expect(
    migrator.$queryRaw`SELECT count(*)::int AS value FROM saas.whatsapp_pilot_attempts`,
  ).resolves.toEqual([{ value: 0 }]);
  await expect(
    migrator.$queryRaw`
    SELECT l.value FROM saas.plan_limits l JOIN saas.subscriptions s ON s.plan_id = l.plan_id
    WHERE s.tenant_id = ${scope.tenantId}::uuid AND l.limit_key = 'contacts'
  `,
  ).resolves.toEqual([{ value: quota.value }]);
});

it('guards the shared engine against a direct worker call', async () => {
  const scope = await seedReceiveOnly();
  await expect(
    worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([
      messageEvent(scope, { externalId: 'wamid.bypass-suspended' }),
    ])}::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });

  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  // The designated tenant never uses the unauthenticated simulation route,
  // even with an authorized sender and an active ingress.
  await expect(
    worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([
      messageEvent(scope, { externalId: 'wamid.bypass-unauthorized', phone: '529622224488' }),
    ])}::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(
    worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([
      messageEvent(scope, { externalId: 'wamid.bypass-valid' }),
    ])}::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  expect(await inboxCount(scope, 'wamid.bypass-valid')).toBe(0);

  // The dedicated authenticated port remains the only admission path for the
  // designated tenant.
  expect(await acceptReceiveOnly([messageEvent(scope, { externalId: 'wamid.bypass-valid' })])).toBe(1);
  expect(await inboxCount(scope, 'wamid.bypass-valid')).toBe(1);
});

it('does not persist prior send receipts through the dedicated inbox port', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  const externalId = 'wamid.prior-send';
  const receipt = { ...messageEvent(scope, { externalId }), kind: 'receipt' as const, status: 'delivered' as const };
  await expect(acceptReceiveOnly([receipt])).rejects.toMatchObject({ meta: { code: '42501' } });
  expect(await inboxCount(scope, externalId)).toBe(0);
});

it('rejects a signed template-status delivery with zero persistable events', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  const { app } = await server(scope);
  await post(app, scope, templateStatusUpdate(scope)).expect(400);
  expect(await inboxCount(scope, 'wamid.receive-only')).toBe(0);
});

it('keeps receive-only batch ports dormant without a designation', async () => {
  await seedTenant({ receive: true, batches: true, send: false, media: false });
  await expect(
    receive.$queryRaw`SELECT * FROM saas.claim_receive_only_whatsapp_batch(NULL, 30)`,
  ).resolves.toEqual([]);
  await expect(
    receive.$queryRaw`SELECT saas.process_receive_only_whatsapp_batch(gen_random_uuid(), gen_random_uuid()) AS result`,
  ).resolves.toEqual([{ result: 'stale' }]);
  await expect(
    receive.$queryRaw`SELECT saas.retry_receive_only_whatsapp_batch(gen_random_uuid(), gen_random_uuid()) AS result`,
  ).resolves.toEqual([{ result: false }]);
});

it('scopes expired-lease recovery to the designated pilot', async () => {
  const scope = await seedReceiveOnly();
  const other = await seedTenant({ receive: true, batches: true, send: false, media: false });
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await acceptReceiveOnly([messageEvent(scope, { externalId: 'wamid.pilot-batch' })]);
  await acceptSimulated([messageEvent(other, { externalId: 'wamid.other-batch' })]);

  // Both batches expire at max attempts. Only the pilot's may be recovered.
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET state = 'leased', attempts = 8, lease_token = gen_random_uuid(),
      lease_until = clock_timestamp() - interval '1 second',
      available_at = clock_timestamp() - interval '1 second'
  `;
  await expect(
    receive.$queryRaw`SELECT * FROM saas.claim_receive_only_whatsapp_batch(NULL, 30)`,
  ).resolves.toEqual([]);

  const pilotBatch = only(
    await migrator.$queryRaw<{ state: string }[]>`
    SELECT state FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id) = (${scope.tenantId}::uuid, ${scope.lineId}::uuid)
  `,
  );
  expect(pilotBatch.state).toBe('failed');
  const otherBatch = only(
    await migrator.$queryRaw<{ state: string }[]>`
    SELECT state FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id) = (${other.tenantId}::uuid, ${other.lineId}::uuid)
  `,
  );
  expect(otherBatch.state).toBe('leased');
});

it('projects admitted batches even while intake is suspended', async () => {
  const scope = await seedReceiveOnly();
  const epoch = await currentEpoch();
  await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
  await acceptReceiveOnly([
    messageEvent(scope, { externalId: 'wamid.suspend-projection', body: 'before suspend' }),
  ]);

  await changeReceiveOnlyPilot(platform, scope.operator, 'suspend', 0n);
  await expect(readReceiveOnlyPilotOperatorState(platform, scope.operator)).resolves.toMatchObject({
    suspended: true,
  });
  await drain(scope);
  expect(await messageCount(scope, 'wamid.suspend-projection')).toBe(1);

  // New intake stays closed while already-admitted work keeps projecting.
  await expect(
    acceptReceiveOnly([messageEvent(scope, { externalId: 'wamid.suspend-new' })]),
  ).rejects.toMatchObject({ meta: { code: '42501' } });
});

function acceptanceOutboundCounts(scope: Scope) {
  return migrator.$queryRaw`
    SELECT (SELECT count(*)::int FROM saas.whatsapp_sends WHERE tenant_id = ${scope.tenantId}::uuid) AS sends,
      (SELECT count(*)::int FROM saas.whatsapp_pilot_attempts a JOIN saas.whatsapp_pilot_controls c ON c.id = a.control_id
        WHERE c.tenant_id = ${scope.tenantId}::uuid) AS attempts,
      (SELECT count(*)::int FROM saas.messages WHERE tenant_id = ${scope.tenantId}::uuid AND direction = 'outbound') AS outgoing,
      (SELECT count(*)::int FROM saas.whatsapp_media_jobs WHERE tenant_id = ${scope.tenantId}::uuid) AS media_jobs
  `;
}

// S2/S4: case #20 runs the uncertain-commit scenario through the production
// receive-only ingress and createReceiveOnlyWhatsAppInbox on a single-connection
// nexo_receive client. The fault is injected at the typed `$transaction`
// decorator boundary, not a mock exception before commit: 'checkout' rejects
// before the admission callback enters, 'before_commit' rolls back after the
// mutating callback, and 'after_commit' discards a real commit confirmation.
it.each(['checkout', 'before_commit', 'after_commit'] as const)(
  'case #20: returns a uniform retryable 503 without ACK on a receive-only %s commit fault, then replays 204 and projects one logical effect',
  async (kind) => {
    const scope = await seedReceiveOnly();
    const epoch = await currentEpoch();
    await changeReceiveOnlyPilot(platform, scope.operator, 'resume', epoch);
    const externalId = `wamid.commit-fault-${kind}`;
    const single = disposable('SAAS_TEST_RECEIVE_DATABASE_URL', 'nexo_receive', 1);
    const fault = withReceiveOnlyCommitFault(single);
    const wake = jest.fn(async () => undefined);
    const outbound = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected outbound fetch'));
    const { app } = await server(scope, wake, fault.client);
    try {
      // A signed POST is two transactions on this client: the directory load
      // (ordinal 1) and the admission persist (ordinal 2).
      fault.arm(kind, 2);
      await post(app, scope, delivery(scope, scope.senders[0], externalId)).expect(503, {
        error: 'inbox_unavailable',
      });
      expect(wake).not.toHaveBeenCalled();
      expect(await inboxCount(scope, externalId)).toBe(kind === 'after_commit' ? 1 : 0);
      // `checkout` never enters the admission callback; the other two do.
      expect(fault.enteredTransactions()).toBe(kind === 'checkout' ? 1 : 2);
      expect(outbound).not.toHaveBeenCalled();
      expect(WhatsAppProvider).not.toHaveBeenCalled();

      // The one-connection pool must stay usable after the injected fault; the
      // committed-but-acknowledgement-lost case also releases its connection.
      await expect(single.$queryRaw`SELECT 1 AS value`).resolves.toEqual([{ value: 1 }]);

      // The authenticated retry observes the same durable outcome and ACKs 204.
      await post(app, scope, delivery(scope, scope.senders[0], externalId)).expect(204);
      expect(wake).toHaveBeenCalledTimes(1);
      await post(app, scope, delivery(scope, scope.senders[0], externalId)).expect(204);
      expect(await inboxCount(scope, externalId)).toBe(1);
      await drain(scope);
      expect(await messageCount(scope, externalId)).toBe(1);
      await expect(acceptanceOutboundCounts(scope)).resolves.toEqual([{ sends: 0, attempts: 0, outgoing: 0, media_jobs: 0 }]);
      expect(outbound).not.toHaveBeenCalled();
      expect(WhatsAppProvider).not.toHaveBeenCalled();
    } finally {
      outbound.mockRestore();
      await single.$disconnect();
    }
  },
  20_000,
);

// S3/S4: case #30 invokes the effective dispatch entry point directly under the
// authentic nexo_receive client with only a throwing mock adapter. No profile
// startup, token, send gate, or provider is used.
//
// Limit: the queued fixture is a candidate for the claim port, but nexo_receive
// lacks EXECUTE on claim_simulated_whatsapp_send, so PostgreSQL raises 42501 at
// the ACL boundary before the function body runs. This proves the boundary and
// its side effects; it does not exercise the send-off eligibility path that the
// begin port would evaluate (covered by the ordinary simulation suites).
it('case #30: invokes the send runner under the receive principal, fails closed at the ACL boundary, and keeps inbound processing alive', async () => {
  // A designated scope legitimately refuses pre-existing outbound jobs, so the
  // approved pending-send fixture lives on a SEPARATE, never-designated tenant.
  const designated = await seedReceiveOnly();
  const pending = await seedTenant({ receive: true, batches: true, send: false, media: false });
  await seedPendingSend(pending);

  const sendGate = () =>
    migrator.$queryRaw<{ send: boolean; media: boolean; receive: boolean; batches: boolean }[]>`
    SELECT send, media, receive, batches FROM saas.whatsapp_simulation_gates
    WHERE (tenant_id, integration_id) IN (
      (${designated.tenantId}::uuid, ${designated.integrationId}::uuid),
      (${pending.tenantId}::uuid, ${pending.integrationId}::uuid)
    )
  `;
  const assertSendOff = async () => {
    const gates = await sendGate();
    expect(gates).toHaveLength(2);
    for (const gate of gates) {
      expect(gate).toEqual({ send: false, media: false, receive: true, batches: true });
    }
  };
  await assertSendOff();

  const pendingSend = () =>
    migrator.$queryRaw<{ id: string; ready: boolean; row: Record<string, unknown> }[]>`
    SELECT s.id::text AS id, s.available_at <= clock_timestamp()
      AND NOT EXISTS (SELECT FROM saas.whatsapp_pilot_controls c WHERE c.tenant_id = s.tenant_id) AS ready,
      to_jsonb(s) AS row FROM saas.whatsapp_sends s
    WHERE s.tenant_id = ${pending.tenantId}::uuid AND request_key = 'pending-before-designation'
  `;
  const beforeSend = await pendingSend();
  expect(beforeSend).toEqual([{
    id: expect.any(String), ready: true,
    row: expect.objectContaining({ state: 'queued', attempts: 0, lease_token: null, lease_until: null }),
  }]);
  const jobId = only(beforeSend).id;

  const quota = () =>
    migrator.$queryRaw<{ row: Record<string, unknown> }[]>`
    SELECT to_jsonb(l) AS row FROM saas.plan_limits l
    JOIN saas.subscriptions s ON s.plan_id = l.plan_id
    WHERE s.tenant_id = ${pending.tenantId}::uuid ORDER BY l.limit_key
  `;
  const beforeQuota = await quota();

  const providerSend = jest.fn(async (): Promise<never> => {
    throw new Error('unexpected send provider invocation');
  });
  const outbound = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('unexpected outbound fetch'));
  try {
    const runner = createSimulatedWhatsAppSendRunner(receive, { mode: 'simulation', send: providerSend });
    await expect(runner.tick(jobId)).rejects.toMatchObject({
      meta: { code: '42501', message: expect.stringContaining('permission denied for function claim_simulated_whatsapp_send') },
    });
    expect(providerSend).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();

    // The ACL rejection writes nothing: the queued fixture row, its attempts
    // and lease columns, the gates and the quotas are all unchanged.
    await expect(pendingSend()).resolves.toEqual(beforeSend);
    await assertSendOff();
    await expect(quota()).resolves.toEqual(beforeQuota);
    await expect(acceptanceOutboundCounts(pending)).resolves.toEqual([{ sends: 1, attempts: 0, outgoing: 0, media_jobs: 0 }]);

    // The receive principal remains exactly nexo_receive, non-inheriting, on
    // the pooled connection the runner just used.
    await expect(receive.$queryRaw<{ role: string; login: string; inherits: boolean }[]>`
      SELECT current_user::text AS role, session_user::text AS login, rolinherit AS inherits
      FROM pg_roles WHERE rolname = current_user
    `).resolves.toEqual([{ role: 'nexo_receive', login: 'nexo_receive', inherits: false }]);

    // Authorized inbound processing on the designated scope still drains.
    const epoch = await currentEpoch();
    await changeReceiveOnlyPilot(platform, designated.operator, 'resume', epoch);
    const { app } = await server(designated);
    await post(app, designated, delivery(designated, designated.senders[0], 'wamid.post-42501')).expect(204);
    expect(await inboxCount(designated, 'wamid.post-42501')).toBe(1);
    await drain(designated);
    expect(await messageCount(designated, 'wamid.post-42501')).toBe(1);
    await expect(acceptanceOutboundCounts(designated)).resolves.toEqual([{ sends: 0, attempts: 0, outgoing: 0, media_jobs: 0 }]);
    await expect(pendingSend()).resolves.toEqual(beforeSend);
    await assertSendOff();
    expect(providerSend).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    outbound.mockRestore();
  }
}, 20_000);
