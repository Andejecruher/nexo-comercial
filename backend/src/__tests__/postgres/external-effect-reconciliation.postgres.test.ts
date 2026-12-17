import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import { ExternalEffectReconciliationService } from '../../services/external/external-effect-reconciliation.service';
import { ExternalOperationApprovalService } from '../../services/external/external-operation-approval.service';
import { computeExternalOperationIdentity } from '../../services/external/external-approval-reconciliation.policy';

/**
 * Phase 2.8F.4 - real PostgreSQL evidence for reconciliation and human
 * approval.
 *
 * Real migrated database, real triggers and real budget projections. Every
 * secret is synthetic, there is no provider, transport or network call, and no
 * test relies on the service to enforce what the database must enforce: the
 * adversarial cases go straight to SQL.
 */
const admin = new PrismaClient();
const database = `nexo_reconciliation_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;

const REQUEST_HASH = 'c'.repeat(64);
const POLICY_DIGEST = 'd'.repeat(64);

interface Fixture {
  tenantId: string;
  userId: string;
  approverId: string;
  outboxId: string;
  bindingId: string;
  reservationId: string;
  periodId: string;
}

async function makeTenant(name: string): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name,
      slug: `${name}-${randomUUID()}`,
      contactEmail: `${name}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  return tenant.id;
}

async function makeUser(tag: string): Promise<string> {
  const user = await db.user.create({
    data: {
      email: `${tag}-${randomUUID()}@example.test`,
      hashedPassword: 'not-a-real-hash',
      fullName: tag,
    },
  });
  return user.id;
}

async function makeOutbox(tenantId: string): Promise<string> {
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      displayName: 'Reconciliation line',
      externalIdentifier: `line-${randomUUID()}`,
    },
  });
  const citizen = await db.citizen.create({
    data: { tenantId, phone: `+529${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}` },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: line.id,
      isCanonical: true,
      meta: { create: { tenantId, communicationLineId: line.id } },
    },
  });
  const message = await db.message.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      direction: 'inbound',
      body: 'synthetic inbound',
      meta: { eventTimestamp: String(Math.floor(Date.now() / 1000)) },
    },
  });
  const event = await db.outboxEvent.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      messageId: message.id,
      communicationLineId: line.id,
      phone: '+529999999999',
      payload: { synthetic: true },
      idempotencyKey: `outbox-${randomUUID()}`,
    },
  });
  return event.id;
}

/**
 * One uncertain binding with one uncertain reservation of 5 input_tokens and a
 * period already holding it. Built with SQL so no service can hide a mistake.
 */
async function makeUncertainFixture(name: string): Promise<Fixture> {
  const tenantId = await makeTenant(name);
  const userId = await makeUser(`${name}-requester`);
  const approverId = await makeUser(`${name}-approver`);
  const outboxId = await makeOutbox(tenantId);

  const credential = await db.providerCredential.create({
    data: {
      ownerScope: 'tenant',
      tenantId,
      providerId: 'openai',
      purpose: 'llm',
      credentialKind: 'api_key',
      createdByPrincipalKind: 'user',
      createdBy: userId,
    },
  });

  const policy = await db.resourceBudgetPolicy.create({
    data: {
      tenantId,
      providerId: 'openai',
      operation: 'ai.generate',
      unit: 'input_tokens',
      periodKind: 'monthly',
      limitAmount: 1_000_000n,
      version: 1,
      effectiveFrom: new Date('2020-01-01T00:00:00Z'),
      status: 'active',
      createdBy: userId,
      policyDigest: POLICY_DIGEST,
    },
  });
  const period = await db.resourceBudgetPeriod.create({
    data: {
      tenantId,
      policyId: policy.id,
      policyVersion: 1,
      providerId: 'openai',
      operation: 'ai.generate',
      unit: 'input_tokens',
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2027-01-01T00:00:00Z'),
      limitAmount: 1_000_000n,
      reservedAmount: 5n,
      uncertainAmount: 0n,
    },
  });
  const logicalRequestId = `logical-${randomUUID()}`;
  const reservation = await db.usageReservation.create({
    data: {
      tenantId,
      periodId: period.id,
      providerId: 'openai',
      operation: 'ai.generate',
      logicalRequestId,
      attemptOrdinal: 1,
      unit: 'input_tokens',
      policyVersion: 1,
      requestHash: REQUEST_HASH,
      reservedQuantity: 5n,
      status: 'reserved',
      correlationId: `corr-${randomUUID()}`,
      deadlineAt: new Date('2026-12-31T00:00:00Z'),
      createdBy: userId,
    },
  });

  const bindingId = randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO external_effect_bindings
       (id, tenant_id, effect_kind, effect_id, provider_id, operation,
        credential_reference_id, credential_version, attempt_token, attempt_ordinal,
        idempotency_mode, idempotency_key, request_hash, intent_snapshot,
        principal_kind, principal_id, correlation_id, status, updated_at)
     VALUES ($1::uuid, $2::uuid, 'outbox_event', $3::uuid, 'openai', 'llm.generate', $4::uuid, 1,
             gen_random_uuid(), 1, 'provider_key', $5, $6, '{"synthetic":true}',
             'ai', 'ai-1', 'corr-1', 'authorized', CURRENT_TIMESTAMP)`,
    bindingId,
    tenantId,
    outboxId,
    credential.id,
    logicalRequestId,
    REQUEST_HASH,
  );
  await db.$executeRawUnsafe(
    `INSERT INTO external_effect_budget_bindings
       (binding_id, reservation_id, tenant_id, unit)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'input_tokens')`,
    bindingId,
    reservation.id,
    tenantId,
  );
  // The hold becomes uncertain after it is linked, exactly like the real
  // dispatch path: the period keeps the reservation and projects uncertainty.
  await db.$executeRawUnsafe(
    `UPDATE resource_budget_periods
       SET uncertain_amount = uncertain_amount + 5, revision = revision + 1,
           updated_at = CURRENT_TIMESTAMP
     WHERE id = $1::uuid`,
    period.id,
  );
  await db.$executeRawUnsafe(
    `INSERT INTO usage_ledger_events
       (id, tenant_id, reservation_id, event_kind, unit, quantity, reserved_delta,
        consumed_delta, uncertain_delta, overage_delta, policy_version,
        logical_request_id, attempt_ordinal, request_hash, actor, reason,
        correlation_id, evidence, created_at)
     VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'usage_uncertain', 'input_tokens',
             5, 0, 0, 5, 0, 1, $3, 1, $4, $5, 'timeout', $6, '{}',
             CURRENT_TIMESTAMP)`,
    tenantId,
    reservation.id,
    logicalRequestId,
    REQUEST_HASH,
    userId,
    `corr-${randomUUID()}`,
  );
  await db.$executeRawUnsafe(
    `UPDATE usage_reservations
       SET status = 'uncertain', settled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
     WHERE id = $1::uuid`,
    reservation.id,
  );
  // The binding dispatches (in_flight) and then becomes uncertain, only after
  // its hold is linked.
  await db.$executeRawUnsafe(
    `UPDATE external_effect_bindings SET status = 'in_flight', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1::uuid`,
    bindingId,
  );
  await db.$executeRawUnsafe(
    `UPDATE external_effect_bindings
       SET status = 'uncertain', error_code = 'timeout', finished_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
     WHERE id = $1::uuid`,
    bindingId,
  );

  return {
    tenantId,
    userId,
    approverId,
    outboxId,
    bindingId,
    reservationId: reservation.id,
    periodId: period.id,
  };
}

function contextOf(fixture: Fixture, permissions: string[], userId = fixture.userId): TenantContext {
  return {
    kind: 'tenant',
    tenantStatus: 'active',
    requestId: randomUUID(),
    actorType: 'user',
    userId,
    membershipId: randomUUID(),
    membershipStatus: 'active',
    tenantId: fixture.tenantId,
    tenantSlug: 'synthetic',
    roles: [],
    permissions,
    operationalModulesEnabled: false,
    capabilities: {
      crm: false,
      tickets: false,
      campaigns: false,
      templates: false,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      messagingRealtime: false,
      aiExecution: false,
      workflowsExecution: false,
      externalTools: false,
      providerReconciliation: true,
      humanApproval: true,
      inventory: false,
    },
    branding: { primaryColor: null, secondaryColor: null, logoUrl: null },
  } as unknown as TenantContext;
}

const READER = [
  'tenant.tools.external.read',
  'tenant.tools.external.request',
  'tenant.tools.external.approve',
  'tenant.tools.external.reconcile',
];

function services() {
  return {
    reconciliation: new ExternalEffectReconciliationService({ prisma: db, gate: () => true }),
    approvals: new ExternalOperationApprovalService({ prisma: db, gate: () => true }),
  };
}

async function rawError(sql: string, ...values: unknown[]): Promise<string> {
  try {
    await db.$executeRawUnsafe(sql, ...values);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the database to reject the statement');
}


/** Authorized (pre-dispatch) binding for approval-consumption checks. */
async function insertAuthorizedBinding(
  tenantId: string,
  source: {
    effectId: string;
    effectKind?: 'outbox_event' | 'ai_tool_call' | 'quotation_request' | 'workflow_step_effect';
    providerId?: string;
    operation?: string;
    approvalRequestHash?: string;
    approvalInputDigest?: string;
  },
): Promise<string> {
  const id = randomUUID();
  const providerId = source.providerId ?? 'openai';
  const operation = source.operation ?? 'llm.generate';
  await db.$executeRawUnsafe(
    `INSERT INTO external_effect_bindings
       (id, tenant_id, effect_kind, effect_id, provider_id, operation,
        credential_reference_id, credential_version, attempt_token, attempt_ordinal,
        idempotency_mode, idempotency_key, request_hash, intent_snapshot,
        principal_kind, principal_id, correlation_id, status,
        approval_request_hash, approval_input_digest, updated_at)
     SELECT $1::uuid, $2::uuid, $3::external_effect_kind, $4::uuid, $5, $6, credential_reference_id, 1,
            gen_random_uuid(), 9, 'provider_key', $7, $8,
            '{"synthetic":true,"requiresHumanApproval":true}', 'ai', 'ai-1',
            'corr-approval', 'authorized', $9, $10, CURRENT_TIMESTAMP
     FROM external_effect_bindings WHERE tenant_id = $2::uuid LIMIT 1`,
    id,
    tenantId,
    source.effectKind ?? 'outbox_event',
    source.effectId,
    providerId,
    operation,
    `idem-${randomUUID()}`,
    REQUEST_HASH,
    source.approvalRequestHash ?? null,
    source.approvalInputDigest ?? null,
  );
  return id;
}

describe('External effect reconciliation and human approval (PostgreSQL)', () => {
  beforeAll(async () => {
    await migrateIsolatedDatabase(admin, database).then((url) => {
      db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    });
  }, 180_000);

  afterAll(async () => {
    await db?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });

  it('settles an uncertain reservation only through a decisive reconciliation', async () => {
    const fixture = await makeUncertainFixture('settle');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);

    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-1',
      reason: 'provider outcome unknown',
    });
    expect(opened.replayed).toBe(false);
    expect(opened.reconciliation.status).toBe('pending');

    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'receipt-1',
      source: 'provider_receipt',
      payloadDigest: 'e'.repeat(64),
      observedAt: new Date().toISOString(),
      detail: { providerStatus: 'accepted' },
    });

    const decided = await reconciliation.decide(ctx, opened.reconciliation.id, {
      outcome: 'confirmed_executed',
      reason: 'provider receipt proves execution',
      consumption: { certainty: 'known', quantities: [{ unit: 'input_tokens', quantity: 5 }] },
    });
    expect(decided.reconciliation.status).toBe('decided');
    expect(decided.reconciliation.outcome).toBe('confirmed_executed');

    const reservation = await db.usageReservation.findUniqueOrThrow({
      where: { id: fixture.reservationId },
    });
    expect(reservation.status).toBe('settled');
    expect(reservation.settledQuantity).toBe(5n);

    const period = await db.resourceBudgetPeriod.findUniqueOrThrow({ where: { id: fixture.periodId } });
    expect(period.reservedAmount).toBe(0n);
    expect(period.uncertainAmount).toBe(0n);
    expect(period.consumedAmount).toBe(5n);
    expect(period.overageAmount).toBe(0n);

    const claims = await db.externalEffectBinding.findUniqueOrThrow({
      where: { id: fixture.bindingId },
    });
    expect(claims.status).toBe('uncertain');
  });

  it('releases an uncertain hold when reconciliation proves non-execution', async () => {
    const fixture = await makeUncertainFixture('release');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);

    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-2',
      reason: 'no execution evidence',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'status-1',
      source: 'provider_status_response',
      payloadDigest: 'f'.repeat(64),
      observedAt: new Date().toISOString(),
    });
    await reconciliation.decide(ctx, opened.reconciliation.id, {
      outcome: 'confirmed_not_executed',
      reason: 'provider reports no request',
    });

    const reservation = await db.usageReservation.findUniqueOrThrow({
      where: { id: fixture.reservationId },
    });
    expect(reservation.status).toBe('released');
    const period = await db.resourceBudgetPeriod.findUniqueOrThrow({ where: { id: fixture.periodId } });
    expect(period.reservedAmount).toBe(0n);
    expect(period.uncertainAmount).toBe(0n);
    expect(period.consumedAmount).toBe(0n);
  });

  it('keeps an uncertain reservation uncertain for non-decisive outcomes', async () => {
    const fixture = await makeUncertainFixture('insufficient');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);

    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-3',
      reason: 'uncertain',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'checkpoint-1',
      source: 'local_checkpoint',
      payloadDigest: 'a'.repeat(64),
      observedAt: new Date().toISOString(),
    });
    await reconciliation.decide(ctx, opened.reconciliation.id, {
      outcome: 'insufficient_evidence',
      reason: 'nothing conclusive',
    });

    const reservation = await db.usageReservation.findUniqueOrThrow({
      where: { id: fixture.reservationId },
    });
    expect(reservation.status).toBe('uncertain');
    const settlements = await db.externalEffectReconciliationSettlement.count({
      where: { tenantId: fixture.tenantId },
    });
    expect(settlements).toBe(0);
  });

  it('never leaks another tenant effect through the service', async () => {
    const owner = await makeUncertainFixture('owner');
    const stranger = await makeUncertainFixture('stranger');
    const { reconciliation } = services();

    await expect(
      reconciliation.requestReconciliation(
        contextOf(stranger, READER),
        owner.bindingId,
        { reconciliationKey: 'recon-cross', reason: 'cross tenant' },
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects a cross-tenant reconciliation written directly in SQL', async () => {
    const owner = await makeUncertainFixture('sql-owner');
    const stranger = await makeUncertainFixture('sql-stranger');
    const message = await rawError(
      `INSERT INTO external_effect_reconciliations
         (id, tenant_id, binding_id, reconciliation_key, requested_by_user_id,
          requested_principal_kind, request_reason, correlation_id,
          provider_policy_version, evidence_policy_version, status, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'raw-cross', $3::uuid, 'user', 'raw', 'corr',
               1, 1, 'pending', CURRENT_TIMESTAMP)`,
      stranger.tenantId,
      owner.bindingId,
      stranger.userId,
    );
    expect(message).toMatch(/does not belong to tenant/);
  });

  it('requires evidence before a decision', async () => {
    const fixture = await makeUncertainFixture('no-evidence');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-4',
      reason: 'no evidence',
    });
    await expect(
      reconciliation.decide(ctx, opened.reconciliation.id, {
        outcome: 'confirmed_executed',
        reason: 'bare claim',
        consumption: { certainty: 'known', quantities: [{ unit: 'input_tokens', quantity: 5 }] },
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('requires two sources for contradictory evidence', async () => {
    const fixture = await makeUncertainFixture('contradiction');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-5',
      reason: 'contradiction',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'receipt-1',
      source: 'provider_receipt',
      payloadDigest: 'b'.repeat(64),
      observedAt: new Date().toISOString(),
    });
    await expect(
      reconciliation.decide(ctx, opened.reconciliation.id, {
        outcome: 'contradictory_evidence',
        reason: 'conflicting',
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('refuses to reconcile a binding that is not uncertain', async () => {
    const fixture = await makeUncertainFixture('bound');
    const deniedId = randomUUID();
    await db.$executeRawUnsafe(
      `INSERT INTO external_effect_bindings
         (id, tenant_id, effect_kind, effect_id, provider_id, operation,
          credential_reference_id, credential_version, attempt_token, attempt_ordinal,
          idempotency_mode, idempotency_key, request_hash, intent_snapshot,
          principal_kind, principal_id, correlation_id, status, error_code,
          finished_at, updated_at)
       SELECT $1::uuid, tenant_id, 'outbox_event', effect_id, provider_id, operation,
              credential_reference_id, 1, gen_random_uuid(), 2, 'provider_key', $2,
              $3, '{"synthetic":true}', 'ai', 'ai-1', 'corr-2', 'denied',
              'denied', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
       FROM external_effect_bindings WHERE id = $4::uuid`,
      deniedId,
      `idem-${randomUUID()}`,
      REQUEST_HASH,
      fixture.bindingId,
    );
    const { reconciliation } = services();
    await expect(
      reconciliation.requestReconciliation(contextOf(fixture, READER), deniedId, {
        reconciliationKey: 'recon-6',
        reason: 'already final',
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('forbids two decisive reconciliations for one binding at the database level', async () => {
    const fixture = await makeUncertainFixture('double-decision');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const first = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-7a',
      reason: 'first',
    });
    await reconciliation.attachEvidence(ctx, first.reconciliation.id, {
      evidenceKey: 'receipt-1',
      source: 'provider_receipt',
      payloadDigest: 'b'.repeat(64),
      observedAt: new Date().toISOString(),
    });
    await reconciliation.decide(ctx, first.reconciliation.id, {
      outcome: 'confirmed_executed',
      reason: 'executed',
      consumption: { certainty: 'known', quantities: [{ unit: 'input_tokens', quantity: 5 }] },
    });

    const message = await rawError(
      `INSERT INTO external_effect_reconciliations
         (id, tenant_id, binding_id, reconciliation_key, requested_by_user_id,
          requested_principal_kind, request_reason, correlation_id,
          provider_policy_version, evidence_policy_version, status, decided_outcome,
          decided_by_user_id, decision_reason, decided_at, updated_at)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'raw-second', $3::uuid, 'user', 'second', 'corr',
               1, 1, 'decided', 'confirmed_not_executed', $3::uuid, 'second', CURRENT_TIMESTAMP,
               CURRENT_TIMESTAMP)`,
      fixture.tenantId,
      fixture.bindingId,
      fixture.userId,
    );
    expect(message).toMatch(/already exists|duplicate key|unique/i);
  });

  it('forbids resolving an uncertain reservation without a settlement', async () => {
    const fixture = await makeUncertainFixture('no-settlement');
    const message = await rawError(
      `UPDATE usage_reservations SET status = 'settled', settled_quantity = 5,
         settled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1::uuid`,
      fixture.reservationId,
    );
    expect(message).toMatch(/authorized reconciliation/);
  });

  it('forbids a settlement whose outcome contradicts the decision', async () => {
    const fixture = await makeUncertainFixture('mismatch');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-8',
      reason: 'release path',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'status-1',
      source: 'provider_status_response',
      payloadDigest: 'f'.repeat(64),
      observedAt: new Date().toISOString(),
    });
    await reconciliation.decide(ctx, opened.reconciliation.id, {
      outcome: 'confirmed_not_executed',
      reason: 'not executed',
    });
    const message = await rawError(
      `INSERT INTO external_effect_reconciliation_settlements
         (tenant_id, reconciliation_id, reservation_id, outcome, confirmed_quantity)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'settled', 5)`,
      fixture.tenantId,
      opened.reconciliation.id,
      fixture.reservationId,
    );
    expect(message).toMatch(/does not match reconciliation outcome/);
  });

  describe('human approval', () => {
    function approvalDto(fixture: Fixture) {
      return {
        requestKey: `approval-${randomUUID()}`,
        executionPrincipalKind: 'ai' as const,
        executionPrincipalId: 'ai-1',
        effectKind: 'outbox_event' as const,
        effectId: fixture.outboxId,
        providerId: 'openai',
        operation: 'llm.generate',
        payload: { prompt: 'synthetic' },
      };
    }

    it('never allows self-approval and lets a distinct approver decide', async () => {
      const fixture = await makeUncertainFixture('approval-duty');
      const { approvals } = services();
      const requester = contextOf(fixture, READER);
      const { approval } = await approvals.request(requester, approvalDto(fixture));

      await expect(
        approvals.decide(requester, approval.id, { decision: 'approve', reason: 'self' }),
      ).rejects.toMatchObject({ statusCode: 409 });

      const approver = contextOf(fixture, READER, fixture.approverId);
      const decided = await approvals.decide(approver, approval.id, {
        decision: 'approve',
        reason: 'reviewed',
      });
      expect(decided.status).toBe('approved');
      expect(decided.decidedByUserId).toBe(fixture.approverId);
    });

    it('binds the approval to the exact request hash', async () => {
      const fixture = await makeUncertainFixture('approval-hash');
      const { approvals } = services();
      const { approval } = await approvals.request(contextOf(fixture, READER), approvalDto(fixture));
      const expected = computeExternalOperationIdentity({
        tenantId: fixture.tenantId,
        effectKind: 'outbox_event',
        effectId: fixture.outboxId,
        providerId: 'openai',
        operation: 'llm.generate',
        providerPolicyVersion: 1,
        payload: { prompt: 'synthetic' },
      });
      expect(approval.requestHash).toBe(expected.requestHash);
      expect(approval.inputDigest).toBe(expected.inputDigest);
    });

    it('consumes an approved approval only for the matching dispatched binding', async () => {
      const fixture = await makeUncertainFixture('approval-consume');
      const { approvals } = services();
      const { approval } = await approvals.request(contextOf(fixture, READER), approvalDto(fixture));
      await approvals.decide(contextOf(fixture, READER, fixture.approverId), approval.id, {
        decision: 'approve',
        reason: 'reviewed',
      });

      const bindingId = await insertAuthorizedBinding(fixture.tenantId, {
        effectId: fixture.outboxId,
        approvalRequestHash: approval.requestHash,
        approvalInputDigest: approval.inputDigest,
      });
      await db.$executeRawUnsafe(
        `UPDATE external_operation_approvals
           SET status = 'consumed', consumed_at = CURRENT_TIMESTAMP,
               consumed_by_binding_id = $1::uuid, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2::uuid`,
        bindingId,
        approval.id,
      );

      const consumed = await db.externalOperationApproval.findUniqueOrThrow({
        where: { id: approval.id },
      });
      expect(consumed.status).toBe('consumed');
      expect(consumed.consumedByBindingId).toBe(bindingId);

      // A consumed approval is terminal and can never reopen.
      const message = await rawError(
        `UPDATE external_operation_approvals SET status = 'approved'
         WHERE id = $1::uuid`,
        approval.id,
      );
      expect(message).toMatch(/terminal/);
    });

    it('rejects consumption by a binding it did not approve', async () => {
      const fixture = await makeUncertainFixture('approval-wrong-binding');
      const other = await makeUncertainFixture('approval-other-binding');
      const { approvals } = services();
      const { approval } = await approvals.request(contextOf(fixture, READER), approvalDto(fixture));
      await approvals.decide(contextOf(fixture, READER, fixture.approverId), approval.id, {
        decision: 'approve',
        reason: 'reviewed',
      });

      const foreignTenant = await rawError(
        `UPDATE external_operation_approvals
           SET status = 'consumed', consumed_at = CURRENT_TIMESTAMP,
               consumed_by_binding_id = $1::uuid, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2::uuid`,
        other.bindingId,
        approval.id,
      );
      expect(foreignTenant).toMatch(/does not belong to tenant/);

      // Same tenant, different operation identity: the approval must not apply.
      const sameTenantOtherEffect = await insertAuthorizedBinding(fixture.tenantId, {
        effectId: (await makeOutbox(fixture.tenantId)),
      });
      const mismatch = await rawError(
        `UPDATE external_operation_approvals
           SET status = 'consumed', consumed_at = CURRENT_TIMESTAMP,
               consumed_by_binding_id = $1::uuid, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2::uuid`,
        sameTenantOtherEffect,
        approval.id,
      );
      expect(mismatch).toMatch(/does not match the consuming effect binding/);
    });

    it('refuses to consume an expired approval', async () => {
      const fixture = await makeUncertainFixture('approval-expired');
      const { approvals } = services();
      const payload = { prompt: 'synthetic' };
      const identity = computeExternalOperationIdentity({
        tenantId: fixture.tenantId,
        effectKind: 'outbox_event',
        effectId: fixture.outboxId,
        providerId: 'openai',
        operation: 'llm.generate',
        providerPolicyVersion: 1,
        payload,
      });
      // The insert trigger only admits `pending`, and `expires_at` is immutable
      // after that, so the expiry window is opened at insert time.
      const approvalId = randomUUID();
      await db.$executeRawUnsafe(
        `INSERT INTO external_operation_approvals
           (id, tenant_id, request_key, requested_by_user_id, requested_principal_kind,
            execution_principal_kind, execution_principal_id, provider_id, operation,
            effect_kind, effect_id, request_hash, input_digest, provider_policy_version,
            approval_policy_version, separation_required, status, expires_at, updated_at)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, 'user', 'ai', 'ai-1', 'openai',
                 'llm.generate', 'outbox_event', $5::uuid, $6, $7, 1, 1, TRUE,
                 'pending', CURRENT_TIMESTAMP + interval '2 seconds', CURRENT_TIMESTAMP)`,
        approvalId,
        fixture.tenantId,
        `approval-${randomUUID()}`,
        fixture.userId,
        fixture.outboxId,
        identity.requestHash,
        identity.inputDigest,
      );
      await approvals.decide(contextOf(fixture, READER, fixture.approverId), approvalId, {
        decision: 'approve',
        reason: 'reviewed',
      });
      const bindingId = await insertAuthorizedBinding(fixture.tenantId, {
        effectId: fixture.outboxId,
        approvalRequestHash: identity.requestHash,
        approvalInputDigest: identity.inputDigest,
      });
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const message = await rawError(
        `UPDATE external_operation_approvals
           SET status = 'consumed', consumed_at = CURRENT_TIMESTAMP,
               consumed_by_binding_id = $1::uuid, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2::uuid`,
        bindingId,
        approvalId,
      );
      expect(message).toMatch(/expired approval cannot be consumed/);
    });

    it('rejects a decision after the approval window closed', async () => {
      const fixture = await makeUncertainFixture('approval-late');
      const { approvals } = services();
      const { approval } = await approvals.request(contextOf(fixture, READER), approvalDto(fixture));
      // A service whose clock is past the pinned 15 minute window; the update
      // filter proves no row mutates and the lifecycle stays pending.
      const late = new ExternalOperationApprovalService({
        prisma: db,
        gate: () => true,
        now: () => new Date(Date.now() + 16 * 60_000),
      });
      await expect(
        late.decide(contextOf(fixture, READER, fixture.approverId), approval.id, {
          decision: 'approve',
          reason: 'late',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      const row = await db.externalOperationApproval.findUniqueOrThrow({
        where: { id: approval.id },
      });
      expect(row.status).toBe('pending');
    });
  });

  it('rolls back a reconciliation killed mid-transaction in another process', async () => {
    const fixture = await makeUncertainFixture('crash');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-crash',
      reason: 'crash',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'receipt-1',
      source: 'provider_receipt',
      payloadDigest: 'b'.repeat(64),
      observedAt: new Date().toISOString(),
    });

    const backendRoot = path.resolve(__dirname, '../../..');
    const scriptPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-crash-')),
      'child.cjs',
    );
    fs.writeFileSync(
      scriptPath,
      `
const { createRequire } = require('node:module');
const req = createRequire(process.argv[2] + '/');
const { PrismaClient } = req('@prisma/client');
const [, , , reconciliationId, reservationId, userId] = process.argv;
const prisma = new PrismaClient();
(async () => {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      \`UPDATE external_effect_reconciliations
         SET status = 'decided', decided_outcome = 'confirmed_executed',
             decided_by_user_id = $1::uuid, decided_at = clock_timestamp(),
             decision_reason = 'killed child', updated_at = clock_timestamp()
       WHERE id = $2::uuid\`,
      userId, reconciliationId,
    );
    await tx.$executeRawUnsafe(
      \`INSERT INTO external_effect_reconciliation_settlements
         (tenant_id, reconciliation_id, reservation_id, outcome, confirmed_quantity)
       SELECT tenant_id, id, $1::uuid, 'settled', 5
       FROM external_effect_reconciliations WHERE id = $2::uuid\`,
      reservationId, reconciliationId,
    );
    await tx.$executeRawUnsafe(
      \`UPDATE usage_reservations
         SET status = 'settled', settled_quantity = 5, settled_at = clock_timestamp(),
             updated_at = clock_timestamp()
       WHERE id = $1::uuid\`,
      reservationId,
    );
    process.stdout.write('READY');
    await new Promise(() => {});
  }, { timeout: 120000 });
})().catch((error) => { console.error(error); process.exit(1); });
`,
    );

    const child = spawn(
      process.execPath,
      [scriptPath, backendRoot, opened.reconciliation.id, fixture.reservationId, fixture.userId],
      { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(`child never became ready: ${output}`)), 30_000);
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString();
          if (output.includes('READY')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          output += chunk.toString();
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`child exited early (${code}): ${output}`));
        });
      });
      const exited = new Promise((resolve) => child.on('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      fs.rmSync(path.dirname(scriptPath), { recursive: true, force: true });
    }

    // Nothing of the killed transaction survived.
    const after = await db.externalEffectReconciliation.findUniqueOrThrow({
      where: { id: opened.reconciliation.id },
    });
    expect(after.status).toBe('pending');
    expect(after.decidedOutcome).toBeNull();
    expect(
      await db.externalEffectReconciliationSettlement.count({ where: { reconciliationId: after.id } }),
    ).toBe(0);
    const reservation = await db.usageReservation.findUniqueOrThrow({
      where: { id: fixture.reservationId },
    });
    expect(reservation.status).toBe('uncertain');

    // And the effect can still be reconciled correctly afterwards.
    const decided = await reconciliation.decide(ctx, opened.reconciliation.id, {
      outcome: 'confirmed_executed',
      reason: 'after crash',
      consumption: { certainty: 'known', quantities: [{ unit: 'input_tokens', quantity: 5 }] },
    });
    expect(decided.reconciliation.status).toBe('decided');
  });

  it('resolves a reconciliation and a double decision from independent connections exactly once', async () => {
    const fixture = await makeUncertainFixture('race');
    const { reconciliation } = services();
    const ctx = contextOf(fixture, READER);
    const opened = await reconciliation.requestReconciliation(ctx, fixture.bindingId, {
      reconciliationKey: 'recon-race',
      reason: 'race',
    });
    await reconciliation.attachEvidence(ctx, opened.reconciliation.id, {
      evidenceKey: 'receipt-1',
      source: 'provider_receipt',
      payloadDigest: 'b'.repeat(64),
      observedAt: new Date().toISOString(),
    });

    // Two independent Prisma clients hold independent pools/backends.
    const second = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL! } },
    });
    try {
      const secondService = new ExternalEffectReconciliationService({
        prisma: second,
        gate: () => true,
      });
      const decision = {
        outcome: 'confirmed_executed' as const,
        reason: 'executed',
        consumption: {
          certainty: 'known' as const,
          quantities: [{ unit: 'input_tokens', quantity: 5 }],
        },
      };
      const results = await Promise.allSettled([
        reconciliation.decide(ctx, opened.reconciliation.id, decision),
        secondService.decide(ctx, opened.reconciliation.id, decision),
      ]);
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);

      const settlements = await db.externalEffectReconciliationSettlement.count({
        where: { reconciliationId: opened.reconciliation.id },
      });
      expect(settlements).toBe(1);
      const reservation = await db.usageReservation.findUniqueOrThrow({
        where: { id: fixture.reservationId },
      });
      expect(reservation.status).toBe('settled');
      // usage_uncertain (fixture) + usage_settled exactly once; the losing
      // concurrent decision writes no ledger row.
      expect(
        await db.usageLedgerEvent.count({
          where: {
            tenantId: fixture.tenantId,
            reservationId: fixture.reservationId,
            eventKind: 'usage_settled',
          },
        }),
      ).toBe(1);
      expect(
        await db.usageLedgerEvent.count({
          where: { tenantId: fixture.tenantId, reservationId: fixture.reservationId },
        }),
      ).toBe(2);
    } finally {
      await second.$disconnect();
    }
  });
});
