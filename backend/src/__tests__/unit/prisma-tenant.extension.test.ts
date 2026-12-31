import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  applyTenantScopeToArgs,
  HYBRID_TENANT_MODELS,
  TENANT_OPERATIONAL_MODELS,
  TENANT_SCOPED_MODELS,
} from '../../database/prisma-tenant.extension';
import { runAsSystem, runWithTenant, TenantSecurityError } from '../../database/tenant-context';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';

type Args = Record<string, unknown>;

function scope(model: string, operation: string, args: unknown): Args {
  return applyTenantScopeToArgs(model, operation, args) as Args;
}

function expectSecurityError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(TenantSecurityError);
    expect((err as TenantSecurityError).code).toBe(code);
    return;
  }
  throw new Error(`Expected TenantSecurityError ${code}`);
}

describe('prisma tenant isolation extension — argument scoping', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('documents 58 operational tenant-scoped models and 2 hybrid models', () => {
    expect(TENANT_OPERATIONAL_MODELS).toHaveLength(58);
    expect(TENANT_SCOPED_MODELS).toHaveLength(60);
    expect(HYBRID_TENANT_MODELS).toEqual(['AiTool', 'AuditLog']);
  });

  it.each(['Board', 'BoardColumn', 'BoardItem', 'BoardItemHistory', 'BoardView', 'BoardFile'])(
    'scopes %s to the active tenant',
    (model) => {
      expectSecurityError(() => scope(model, 'findMany', {}), 'TENANT_CONTEXT_MISSING');
      runWithTenant(T1, () => {
        expect(scope(model, 'findMany', {})).toEqual({ where: { tenantId: T1 } });
        expectSecurityError(
          () => scope(model, 'update', { where: { id: 'row', tenantId: T2 }, data: {} }),
          'TENANT_ISOLATION_VIOLATION',
        );
      });
    },
  );

  it('fails closed and scopes reads and writes for AiTraceStep', () => {
    expectSecurityError(() => scope('AiTraceStep', 'findMany', {}), 'TENANT_CONTEXT_MISSING');
    expectSecurityError(
      () => scope('AiTraceStep', 'create', { data: {} }),
      'TENANT_CONTEXT_MISSING',
    );
    runWithTenant(T1, () => {
      expect(scope('AiTraceStep', 'findMany', { where: { runId: 'run' } })).toEqual({
        where: { runId: 'run', tenantId: T1 },
      });
      expect(scope('AiTraceStep', 'create', { data: { runId: 'run' } })).toEqual({
        data: { runId: 'run', tenantId: T1 },
      });
      expectSecurityError(
        () => scope('AiTraceStep', 'create', { data: { tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });

  it('fails closed without context for tenant-scoped and hybrid models', () => {
    expectSecurityError(() => scope('Citizen', 'findMany', {}), 'TENANT_CONTEXT_MISSING');
    expectSecurityError(
      () => scope('WhatsAppSendReservation', 'updateMany', { where: { id: 'r1' } }),
      'TENANT_CONTEXT_MISSING',
    );
    runWithTenant(T1, () => {
      expect(scope('WhatsAppSendReservation', 'findUnique', { where: { id: 'r1' } })).toEqual({
        where: { id: 'r1', tenantId: T1 },
      });
      expect(
        scope('WhatsAppSendReservation', 'updateMany', { where: { id: 'r1', status: 'reserved' } }),
      ).toEqual({ where: { id: 'r1', status: 'reserved', tenantId: T1 } });
    });
    expectSecurityError(() => scope('AiTool', 'findMany', {}), 'TENANT_CONTEXT_MISSING');
    expectSecurityError(
      () => scope('Citizen', 'create', { data: { phone: 'x' } }),
      'TENANT_CONTEXT_MISSING',
    );
  });

  it('lets global models pass without tenant context', () => {
    const args = { where: { email: 'a@b.test' } };
    expect(scope('User', 'findMany', args)).toEqual(args);
    expect(scope('Tenant', 'findUnique', { where: { id: T2 } })).toEqual({
      where: { id: T2 },
    });
  });

  it('allows explicit system bypass through runAsSystem', () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const args = { where: { tenantId: T2 } };
    const result = runAsSystem(() => scope('Citizen', 'findMany', args), 'test:system-bypass');
    expect(result).toEqual(args);
  });

  it('injects tenantId into read filters and direct-id reads', () => {
    runWithTenant(T1, () => {
      expect(scope('Citizen', 'findMany', { where: { phone: '555' } })).toEqual({
        where: { phone: '555', tenantId: T1 },
      });
      expect(scope('Citizen', 'findUnique', { where: { id: 'c1' } })).toEqual({
        where: { id: 'c1', tenantId: T1 },
      });
      expect(scope('Citizen', 'findFirstOrThrow', {})).toEqual({ where: { tenantId: T1 } });
      expect(scope('Citizen', 'count', { where: { name: 'x' } })).toEqual({
        where: { name: 'x', tenantId: T1 },
      });
      expect(scope('Citizen', 'aggregate', { where: { name: 'x' } })).toEqual({
        where: { name: 'x', tenantId: T1 },
      });
      expect(scope('Citizen', 'groupBy', { where: { name: 'x' } })).toEqual({
        where: { name: 'x', tenantId: T1 },
      });
    });
  });

  it('scopes update/delete by unique and many mutations to the active tenant', () => {
    runWithTenant(T1, () => {
      expect(scope('Citizen', 'update', { where: { id: 'c1' }, data: { name: 'ok' } })).toEqual({
        where: { id: 'c1', tenantId: T1 },
        data: { name: 'ok' },
      });
      expect(scope('Citizen', 'delete', { where: { id: 'c1' } })).toEqual({
        where: { id: 'c1', tenantId: T1 },
      });
      expect(
        scope('Citizen', 'updateMany', { where: { phone: '555' }, data: { name: 'x' } }),
      ).toEqual({ where: { phone: '555', tenantId: T1 }, data: { name: 'x' } });
      expect(scope('Citizen', 'deleteMany', { where: { phone: '555' } })).toEqual({
        where: { phone: '555', tenantId: T1 },
      });
    });
  });

  it('blocks operations whose supplied tenantId differs from the context', () => {
    runWithTenant(T1, () => {
      expectSecurityError(
        () => scope('Citizen', 'findMany', { where: { tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('Citizen', 'findUnique', { where: { id: 'c1', tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () =>
          scope('Citizen', 'update', {
            where: { id: 'c1', tenantId: T2 },
            data: { name: 'x' },
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () =>
          scope('Citizen', 'update', {
            where: { id: 'c1' },
            data: { tenantId: T2 },
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('Citizen', 'deleteMany', { where: { tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('Citizen', 'findMany', { where: { tenantId: { in: [T2] } } }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });

  it('injects tenantId on creates, createMany, createManyAndReturn and upsert', () => {
    runWithTenant(T1, () => {
      expect(scope('Citizen', 'create', { data: { phone: '555' } })).toEqual({
        data: { phone: '555', tenantId: T1 },
      });
      expect(
        scope('Citizen', 'createMany', {
          data: [{ phone: '1' }, { phone: '2', tenantId: T1 }],
        }),
      ).toEqual({
        data: [
          { phone: '1', tenantId: T1 },
          { phone: '2', tenantId: T1 },
        ],
      });
      expect(scope('Citizen', 'createManyAndReturn', { data: [{ phone: '1' }] })).toEqual({
        data: [{ phone: '1', tenantId: T1 }],
      });
      expect(
        scope('Citizen', 'upsert', {
          where: { id: 'c1' },
          create: { phone: '555' },
          update: { name: 'x' },
        }),
      ).toEqual({
        where: { id: 'c1', tenantId: T1 },
        create: { phone: '555', tenantId: T1 },
        update: { name: 'x' },
      });
    });
  });

  it('blocks cross-tenant writes in create/createMany/upsert', () => {
    runWithTenant(T1, () => {
      expectSecurityError(
        () => scope('Citizen', 'create', { data: { tenantId: T2, phone: '555' } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('Citizen', 'createMany', { data: [{ tenantId: T2 }] }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () =>
          scope('Citizen', 'upsert', {
            where: { id: 'c1' },
            create: { tenantId: T2 },
            update: {},
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () =>
          scope('Citizen', 'update', {
            where: { id: 'c1' },
            data: { tenantId: null },
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });

  it('validates tenant relation connects and avoids mixing checked input with scalar tenantId', () => {
    runWithTenant(T1, () => {
      const same = scope('Citizen', 'create', {
        data: { phone: '555', tenant: { connect: { id: T1 } } },
      });
      expect(same).toEqual({ data: { phone: '555', tenant: { connect: { id: T1 } } } });

      expectSecurityError(
        () =>
          scope('Citizen', 'create', {
            data: { phone: '555', tenant: { connect: { id: T2 } } },
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });

  it('hybrid reads see tenant + global (null) records and never another tenant', () => {
    runWithTenant(T1, () => {
      const result = scope('AiTool', 'findMany', { where: { name: 'tool' } });
      expect(result).toMatchObject({
        where: {
          name: 'tool',
          AND: [{ OR: [{ tenantId: T1 }, { tenantId: null, kind: 'internal' }] }],
        },
      });

      const byId = scope('AiTool', 'findUnique', { where: { id: 'tool-1' } });
      expect(byId).toMatchObject({
        where: {
          id: 'tool-1',
          AND: [{ OR: [{ tenantId: T1 }, { tenantId: null, kind: 'internal' }] }],
        },
      });

      // Explicit valid narrowing filters are preserved.
      expect(scope('AiTool', 'findMany', { where: { tenantId: null } })).toMatchObject({
        where: {
          tenantId: null,
          AND: [{ OR: [{ tenantId: T1 }, { tenantId: null, kind: 'internal' }] }],
        },
      });

      // Another tenant is always rejected.
      expectSecurityError(
        () => scope('AiTool', 'findMany', { where: { tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('AuditLog', 'findMany', { where: { tenantId: T2 } }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });

  it('hybrid writes are scoped to the active tenant and cannot create global records', () => {
    runWithTenant(T1, () => {
      expect(
        scope('AiTool', 'create', {
          data: { name: 'tool', description: 'd', kind: 'external' },
        }),
      ).toEqual({
        data: { name: 'tool', description: 'd', kind: 'external', tenantId: T1 },
      });

      expectSecurityError(
        () => scope('AiTool', 'create', { data: { kind: 'internal' } }),
        'TENANT_ISOLATION_VIOLATION',
      );
      expectSecurityError(
        () => scope('AiTool', 'updateMany', { data: { kind: { set: 'internal' } } }),
        'TENANT_ISOLATION_VIOLATION',
      );

      expectSecurityError(
        () => scope('AiTool', 'create', { data: { name: 'global', tenantId: null } }),
        'TENANT_ISOLATION_VIOLATION',
      );

      expect(
        scope('AiTool', 'update', {
          where: { id: 'tool-1' },
          data: { description: 'new' },
        }),
      ).toEqual({
        where: { id: 'tool-1', tenantId: T1 },
        data: { description: 'new' },
      });
      expectSecurityError(
        () =>
          scope('AiTool', 'update', {
            where: { id: 'tool-1' },
            data: { tenantId: null },
          }),
        'TENANT_ISOLATION_VIOLATION',
      );
    });
  });
});
