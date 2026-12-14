import { describe, expect, it } from '@jest/globals';
import {
  AI_EXECUTION_DENIAL_REASON,
  denialError,
  publicProjectionFor,
  type AiExecutionDenialReason,
} from '../../../ai/security/ai-execution-denials';

/**
 * Phase 2.8D.1 (PRE-4) — closed denial taxonomy.
 *
 * Every internal reason maps to a small public projection. The internal reason
 * must never reach the HTTP body, and foreign/unknown resources must be
 * indistinguishable so a caller cannot enumerate another tenant's identifiers.
 */

const REASONS = Object.values(AI_EXECUTION_DENIAL_REASON);

describe('AI execution denial taxonomy', () => {
  it('covers every closed reason with a stable public projection', () => {
    expect(REASONS.length).toBeGreaterThan(0);
    expect(new Set(REASONS).size).toBe(REASONS.length);
    for (const reason of REASONS) {
      const projection = publicProjectionFor(reason as AiExecutionDenialReason);
      expect(projection.status).toBeGreaterThanOrEqual(400);
      expect(projection.status).toBeLessThanOrEqual(503);
      expect(projection.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(projection.message.length).toBeGreaterThan(0);
    }
  });

  const table: Array<[AiExecutionDenialReason, number, string]> = [
    ['gate_disabled', 403, 'FEATURE_UNAVAILABLE'],
    ['capability_disabled', 403, 'FEATURE_UNAVAILABLE'],
    ['permission_missing', 403, 'TENANT_ACCESS_DENIED'],
    ['session_invalid', 401, 'SESSION_INVALID'],
    ['membership_invalid', 403, 'TENANT_ACCESS_DENIED'],
    ['resource_not_found', 404, 'NOT_FOUND'],
    ['resource_foreign', 404, 'NOT_FOUND'],
    ['agent_disabled', 404, 'NOT_FOUND'],
    ['delegation_invalid', 403, 'TENANT_ACCESS_DENIED'],
    ['idempotency_conflict', 409, 'IDEMPOTENCY_CONFLICT'],
    ['execution_terminal', 409, 'EXECUTION_TERMINAL'],
    ['domain_state_incompatible', 409, 'EXECUTION_STATE_INCOMPATIBLE'],
    ['invalid_request', 400, 'VALIDATION_ERROR'],
    ['consumer_unavailable', 503, 'EXECUTION_CONSUMER_UNAVAILABLE'],
  ];
  it.each(table)('%s maps to %d %s', (reason, status, code) => {
    const projection = publicProjectionFor(reason);
    expect(projection).toMatchObject({ status, code });
  });

  it('makes foreign, missing and disabled targets indistinguishable', () => {
    const missing = publicProjectionFor(AI_EXECUTION_DENIAL_REASON.resourceNotFound);
    const foreign = publicProjectionFor(AI_EXECUTION_DENIAL_REASON.resourceForeign);
    const disabled = publicProjectionFor(AI_EXECUTION_DENIAL_REASON.agentDisabled);
    expect(foreign).toEqual(missing);
    expect(disabled).toEqual(missing);
  });

  it('never leaks the internal reason identifier in the HTTP projection', () => {
    for (const reason of REASONS) {
      const projection = publicProjectionFor(reason as AiExecutionDenialReason);
      expect(projection.message.toLowerCase()).not.toContain(reason);
      // The public code is an intentional uppercase projection (e.g.
      // SESSION_INVALID); the internal lowercase reason is never a field.
      expect(Object.keys(projection).sort()).toEqual(['code', 'message', 'status']);
      expect(JSON.stringify(projection)).not.toContain('reason');
    }
  });

  it('builds an AppError that drops the internal reason', () => {
    const error = denialError(AI_EXECUTION_DENIAL_REASON.resourceForeign);
    expect(error).toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Execution target not found',
    });
    expect(error.message).not.toContain('resource_foreign');
    expect(JSON.stringify(error.details)).toBeUndefined();
  });
});
