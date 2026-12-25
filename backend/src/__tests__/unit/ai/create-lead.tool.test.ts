import { CreateLeadTool } from '../../../ai/tools/create-lead.tool';
import { ToolExecutionContext } from '../../../ai/core/tool-execution-context';
import { CatalogRepository } from '../../../repositories/catalog.repository';
import { DepartmentRepository } from '../../../repositories/department.repository';
import { LeadRepository } from '../../../repositories/lead.repository';
import { PrismaService } from '../../../services/prisma.service';
import { runWithTenant } from '../../../database/tenant-context';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const session: ToolExecutionContext = {
  tenantId: TENANT_A,
  conversationId: 'conv-a',
  citizenId: 'cit-a',
  phone: '525512345678',
  topicId: 'topic-ventas',
};

type LeadRow = { id: string; folio: string; status: string; assignedDepartmentId: string | null };

function fixture() {
  const findFirst = jest.fn().mockResolvedValue(null);
  const create = jest.fn().mockImplementation((args: { data: { folio: string } }) =>
    Promise.resolve({
      id: 'lead-1',
      folio: args.data.folio,
      status: 'open',
      assignedDepartmentId: (args.data as { assignedDepartmentId?: string }).assignedDepartmentId ?? null,
    }),
  );
  const update = jest.fn().mockResolvedValue({
    id: 'lead-1',
    folio: 'LD-2026-123456',
    status: 'open',
    assignedDepartmentId: null,
  } satisfies LeadRow);

  const catalogFindMany = jest.fn().mockResolvedValue([{ id: 'valid-1', sku: 'S1', name: 'Item' }]);
  const departmentFindFirst = jest.fn().mockResolvedValue({ id: 'dept-ventas', slug: 'ventas' });

  const prisma = {
    commercialLead: { findFirst, create, update },
    catalogItem: { findMany: catalogFindMany },
    department: { findFirst: departmentFindFirst },
  };

  const leads = new LeadRepository(prisma as unknown as PrismaService);
  const catalog = new CatalogRepository(prisma as unknown as PrismaService);
  const departments = new DepartmentRepository(prisma as unknown as PrismaService);
  const tool = new CreateLeadTool(leads, catalog, departments);

  return { tool, findFirst, create, update, catalogFindMany, departmentFindFirst, prisma };
}

describe('CreateLeadTool', () => {
  it('crea un lead con folio y enlaza el departamento activo de ventas', async () => {
    const { tool, create } = fixture();

    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'quote', summary: 'Cotización de perfumes' }, session),
    )) as { created: boolean; deduplicated: boolean; folio: string; assignedDepartment: string };

    expect(result.created).toBe(true);
    expect(result.deduplicated).toBe(false);
    expect(result.assignedDepartment).toBe('ventas');

    const data = create.mock.calls[0][0].data;
    expect(data.folio).toMatch(/^LD-\d{4}-\d{6}$/);
    expect(data.tenantId).toBe(TENANT_A);
    expect(data.conversationId).toBe('conv-a');
    expect(data.citizenId).toBe('cit-a');
    expect(data.assignedDepartmentId).toBe('dept-ventas');
  });

  it('deduplica la segunda llamada sobre la misma conversación e intento', async () => {
    const { tool, findFirst, create, update } = fixture();
    findFirst.mockResolvedValueOnce(null);
    findFirst.mockResolvedValueOnce({
      id: 'lead-1',
      folio: 'LD-2026-123456',
      status: 'open',
      assignedDepartmentId: null,
    });

    const first = (await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'order_intent', summary: 'Quiero pedir' }, session),
    )) as { created: boolean; deduplicated: boolean };
    const second = (await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'order_intent', summary: 'Quiero pedir' }, session),
    )) as { created: boolean; deduplicated: boolean };

    expect(first).toMatchObject({ created: true, deduplicated: false });
    expect(second).toMatchObject({ created: false, deduplicated: true });
    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('deduplica cuando el insert pierde la carrera contra el índice único parcial', async () => {
    const { tool, findFirst, create, update } = fixture();
    // Pre-chequeo sin lead abierto; el create rechaza con P2002 (índice parcial).
    findFirst.mockResolvedValueOnce(null);
    create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    // La re-búsqueda en el catch encuentra el lead que abrió la llamada concurrente.
    findFirst.mockResolvedValueOnce({
      id: 'lead-1',
      folio: 'LD-2026-123456',
      status: 'open',
      assignedDepartmentId: null,
    });

    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'quote', summary: 'Cotización concurrente' }, session),
    )) as { created: boolean; deduplicated: boolean; folio: string };

    expect(result).toMatchObject({ created: false, deduplicated: true, folio: 'LD-2026-123456' });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('descarta catalogItemId ajenos o inexistentes conservando name y quantity', async () => {
    const { tool, create } = fixture();

    await runWithTenant(TENANT_A, () =>
      tool.execute(
        {
          intentType: 'quote',
          summary: 'Cotización',
          items: [
            { catalogItemId: 'valid-1', name: 'Perfume A', quantity: 2 },
            { catalogItemId: 'inventado-999', name: 'Perfume B', quantity: 1 },
          ],
        },
        session,
      ),
    );

    const items = create.mock.calls[0][0].data.items as Array<Record<string, unknown>>;
    expect(items).toEqual([
      { catalogItemId: 'valid-1', name: 'Perfume A', quantity: 2 },
      { name: 'Perfume B', quantity: 1 },
    ]);
  });

  it('aísla entre Tenant A y Tenant B', async () => {
    const { tool, findFirst, create } = fixture();

    await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'quote', summary: 'Cotización A' }, session),
    );
    await runWithTenant(TENANT_B, () =>
      tool.execute({ intentType: 'quote', summary: 'Cotización B' }, { ...session, tenantId: TENANT_B }),
    );

    expect(findFirst.mock.calls[0][0].where.tenantId).toBe(TENANT_A);
    expect(findFirst.mock.calls[1][0].where.tenantId).toBe(TENANT_B);
    expect(create.mock.calls[0][0].data.tenantId).toBe(TENANT_A);
    expect(create.mock.calls[1][0].data.tenantId).toBe(TENANT_B);
  });

  it('exige un contacto registrado antes de crear el lead', async () => {
    const { tool, create, findFirst } = fixture();

    const result = (await runWithTenant(TENANT_A, () =>
      tool.execute({ intentType: 'quote', summary: 'Cotización' }, { ...session, citizenId: undefined }),
    )) as { error: string; action: string };

    expect(result.error).toBe('CONTACT_NOT_REGISTERED');
    expect(result.action).toBe('upsertContactProfile');
    expect(create).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });
});
