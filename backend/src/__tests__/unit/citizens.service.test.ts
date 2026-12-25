import { describe, expect, it, jest } from '@jest/globals';
import { CitizenRepository } from '../../repositories';
import {
  CitizenListFiltersSchema,
  CitizensService,
  CreateCitizenSchema,
  UpdateCitizenSchema,
} from '../../services/citizens.service';
import { runWithTenant } from '../../database/tenant-context';

function makePrismaMock() {
  const asyncMock = <T = unknown>() => jest.fn<(...args: unknown[]) => Promise<T>>();
  const store: Record<string, any> = {};

  return {
    citizen: {
      findUnique: jest.fn(async ({ where }: { where: any }) => {
        // lookup by phone or id
        if (where.phone) return store[where.phone] ?? null;
        if (where.id) return Object.values(store).find((c: any) => c.id === where.id) ?? null;
        return null;
      }),
      create: jest.fn(async ({ data }: { data: any }) => {
        const id = `cit-${Date.now()}`;
        const obj = { id, ...data, createdAt: new Date(), updatedAt: new Date() };
        store[data.phone] = obj;
        return obj;
      }),
      findFirst: asyncMock(),
      findMany: asyncMock(),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: object }) => {
        const current = Object.values(store).find((citizen) => citizen.id === where.id);
        return Object.assign(current, data);
      }),
    },
    neighborhood: {
      findUnique: asyncMock<{ name: string } | null>(),
    },
    geoAsentamiento: {
      findUnique: asyncMock(),
    },
    tag: {
      findUnique: asyncMock(),
      findMany: asyncMock(),
    },
    citizenTag: {
      findFirst: asyncMock(),
      create: asyncMock(),
      delete: asyncMock(),
      findMany: jest.fn(
        async () => [] as Array<{ citizenId: string; tag: Record<string, unknown> }>,
      ),
    },
    conversation: {
      count: asyncMock(),
      findFirst: asyncMock(),
    },
    eventRegistration: {
      findMany: asyncMock(),
    },
    _store: store,
  };
}

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
/** Ejecuta el cuerpo del test dentro de un contexto de tenant (extensión Prisma / requireTenantId). */
const itTenant = (name: string, fn: () => unknown): void => {
  it(name, async () => {
    await runWithTenant(TEST_TENANT_ID, async () => fn());
  });
};

describe('CitizensService — unit', () => {
  itTenant(
    'builds a WHERE clause from SEPOMEX filters and strips the retired barrio filter',
    async () => {
      const prisma = makePrismaMock();
      prisma.citizen.findMany.mockResolvedValue([]);
      const svc = new CitizensService(new CitizenRepository(prisma as never));
      const filters = {
        asentamientoId: '4850e55c-4270-4a13-8ffb-b38df3b65847',
        codigoPostal: '03400',
      };
      const parsed = CitizenListFiltersSchema.parse({
        ...filters,
        neighborhoodId: '6a1db9a4-de16-46db-8981-5d38a2e8d680',
      });
      expect(parsed).toEqual(filters);
      await svc.list({
        cursor: undefined,
        limit: 20,
        filters: parsed,
      });
      expect(prisma.citizen.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { AND: [filters, { tenantId: TEST_TENANT_ID }] } }),
      );
    },
  );
  itTenant('writes canonical SEPOMEX snapshots on create and update', async () => {
    const prisma = makePrismaMock();
    const svc = new CitizensService(new CitizenRepository(prisma as never));
    const asignado = '8e50bb2b-92fd-4581-9eb7-d6ee35de5599';
    const nuevo = 'd70d54c6-9858-4ee6-93de-9b80e866eee8';
    prisma.geoAsentamiento.findUnique
      .mockResolvedValueOnce({
        codigoPostal: '03400',
        estado: { nombre: 'Chiapas' },
        municipio: { nombre: 'Cintalapa' },
        nombre: 'Centro',
      })
      .mockResolvedValueOnce({
        codigoPostal: '30401',
        estado: { nombre: 'Chiapas' },
        municipio: { nombre: 'Jiquipilas' },
        nombre: 'La Unión',
      });
    const created = await svc.create(
      CreateCitizenSchema.parse({
        phone: '521234567891',
        asentamientoId: asignado,
        colonia: 'No oficial',
      }),
    );
    expect(created).toMatchObject({
      asentamientoId: asignado,
      codigoPostal: '03400',
      estado: 'Chiapas',
      municipio: 'Cintalapa',
      colonia: 'Centro',
      neighborhood: 'Centro',
    });
    const updated = await svc.update(
      created.id,
      UpdateCitizenSchema.parse({
        asentamientoId: nuevo,
        codigoPostal: '00000',
      }),
    );
    expect(updated).toMatchObject({
      asentamientoId: nuevo,
      codigoPostal: '30401',
      municipio: 'Jiquipilas',
      colonia: 'La Unión',
      neighborhood: 'La Unión',
    });
  });

  itTenant('crea un ciudadano normalizando el teléfono', async () => {
    const prisma = makePrismaMock();
    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    const created = await svc.create({ phone: '+521234567890', name: 'Juan' });

    expect(prisma.citizen.create).toHaveBeenCalledTimes(1);
    const call = (prisma.citizen.create as jest.Mock).mock.calls[0][0] as {
      data: { phone: string };
    };
    expect(call.data.phone).toBe('521234567890');
    expect(created.phone).toBe('521234567890');
  });

  itTenant('list devuelve paginación cursor-based correctamente', async () => {
    const prisma = makePrismaMock();
    const rows = [
      {
        id: 'c1',
        phone: '521',
        name: 'A',
        lastName: 'X',
        email: null,
        sourceChannel: 'whatsapp',
        leadStatus: 'new',
        consentGiven: false,
        consentAt: null,
        neighborhood: null,
        neighborhoodId: null,
        interests: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'c2',
        phone: '522',
        name: 'B',
        lastName: 'Y',
        email: null,
        sourceChannel: 'whatsapp',
        leadStatus: 'new',
        consentGiven: false,
        consentAt: null,
        neighborhood: null,
        neighborhoodId: null,
        interests: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    prisma.citizen.findMany.mockResolvedValue(rows);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    const result = await svc.list({ cursor: undefined, limit: 1, filters: {} });

    expect(result.items.length).toBe(1);
    expect(result.meta.hasNextPage).toBe(true);
    expect(result.meta.nextCursor).toBe('c1');
  });

  itTenant('list aplica elegibilidad para campañas en el mismo where compartido', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    await svc.list({
      cursor: undefined,
      limit: 50,
      filters: { consentGiven: true, hasPhone: true },
    });

    expect(prisma.citizen.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ consentGiven: true, phone: { not: null } }, { tenantId: TEST_TENANT_ID }],
        },
        take: 51,
      }),
    );
  });

  itTenant('list no agrega contains vacío de teléfono en búsquedas por nombre', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    await svc.list({ cursor: undefined, limit: 20, filters: { search: 'Ana' } });

    const call = (prisma.citizen.findMany as jest.Mock).mock.calls[0][0] as {
      where: { AND: [{ OR: Array<Record<string, unknown>> }, { tenantId: string }] };
    };
    expect(call.where.AND[1]).toEqual({ tenantId: TEST_TENANT_ID });
    expect(call.where.AND[0].OR).toEqual([
      { name: { contains: 'Ana', mode: 'insensitive' } },
      { lastName: { contains: 'Ana', mode: 'insensitive' } },
      { email: { contains: 'Ana', mode: 'insensitive' } },
    ]);
  });

  itTenant('list normaliza el teléfono cuando search contiene dígitos', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    await svc.list({
      cursor: undefined,
      limit: 20,
      filters: { search: '+52 1 961 123 4567' },
    });

    const call = (prisma.citizen.findMany as jest.Mock).mock.calls[0][0] as {
      where: { AND: [{ OR: Array<Record<string, unknown>> }, { tenantId: string }] };
    };
    expect(call.where.AND[1]).toEqual({ tenantId: TEST_TENANT_ID });
    expect(call.where.AND[0].OR).toContainEqual({ phone: { contains: '529611234567' } });
  });

  itTenant('parsea filtros booleanos desde query params HTTP', () => {
    expect(
      CitizenListFiltersSchema.parse({ consentGiven: 'true', hasPhone: 'true' }),
    ).toMatchObject({ consentGiven: true, hasPhone: true });
  });

  itTenant('asigna una etiqueta a un ciudadano', async () => {
    const prisma = makePrismaMock();

    // preparar citizen y tag
    prisma.citizen.findUnique.mockResolvedValue({ id: 'cit-1' });
    prisma.tag.findUnique.mockResolvedValue({ id: 'tag-1', name: 'Etiqueta' });
    prisma.citizenTag.findFirst.mockResolvedValue(null);
    prisma.citizenTag.create.mockResolvedValue({
      id: 'ct-1',
      citizenId: 'cit-1',
      tagId: 'tag-1',
      assignedAt: new Date(),
    });

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    const created = await svc.assignTag('cit-1', 'tag-1', 'user-1');

    expect(prisma.citizen.findUnique).toHaveBeenCalled();
    expect(prisma.tag.findUnique).toHaveBeenCalled();
    expect(prisma.citizenTag.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          tenantId: TEST_TENANT_ID,
          citizenId: 'cit-1',
          tagId: 'tag-1',
          assignedById: 'user-1',
        },
      }),
    );
    expect(created).toBeDefined();
  });

  itTenant('list aplica filtros phone y tagIds al where', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    await svc.list({
      cursor: undefined,
      limit: 20,
      filters: {
        phone: '+52 966 123 4567',
        tagIds: ['tag-1'],
      },
    });

    expect(prisma.citizen.findMany).toHaveBeenCalledTimes(1);

    const call = (prisma.citizen.findMany as jest.Mock).mock.calls[0][0] as {
      where: {
        AND: [
          {
            phone?: { contains: string };
            citizenTags?: { some: { tagId: { in: string[] } } };
          },
          { tenantId: string },
        ];
      };
    };

    expect(call.where.AND[1]).toEqual({ tenantId: TEST_TENANT_ID });
    expect(call.where.AND[0].phone).toEqual({ contains: '529661234567' });
    expect(call.where.AND[0].citizenTags).toEqual({
      some: {
        tagId: { in: ['tag-1'] },
      },
    });
  });

  itTenant('bulkTagAssignmentPartial procesa parcialmente y reporta errores por item', async () => {
    const prisma = makePrismaMock();

    prisma.citizen.findMany.mockResolvedValue([{ id: 'cit-1' }]);
    prisma.tag.findMany.mockResolvedValue([{ id: 'tag-1' }]);
    prisma.citizenTag.findFirst.mockResolvedValue(null);
    prisma.citizenTag.create.mockResolvedValue({ id: 'ct-1' });

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    const result = await svc.bulkTagAssignmentPartial({
      citizenIds: ['cit-1', 'cit-2'],
      tagIds: ['tag-1', 'tag-2'],
      operation: 'assign',
    });

    expect(result.operation).toBe('assign');
    expect(result.processed).toBe(4);
    expect(result.updated).toBe(1);
    expect(result.skipped).toBe(3);
    expect(result.errors).toEqual([
      {
        citizenId: 'cit-1',
        tagId: 'tag-2',
        code: 'TAG_NOT_FOUND',
        message: 'Etiqueta no encontrada',
      },
      {
        citizenId: 'cit-2',
        tagId: 'tag-1',
        code: 'CITIZEN_NOT_FOUND',
        message: 'Ciudadano no encontrado',
      },
      {
        citizenId: 'cit-2',
        tagId: 'tag-2',
        code: 'CITIZEN_NOT_FOUND',
        message: 'Ciudadano no encontrado',
      },
    ]);
    expect(prisma.citizenTag.create).toHaveBeenCalledTimes(1);
  });

  // ── CRM (PR2): esquemas, filtros y backward-compat ───────────────────────────
  itTenant('acepta sourceChannel "campaign" (nuevo valor del enum)', () => {
    const parsed = CreateCitizenSchema.parse({
      phone: '521234567891',
      sourceChannel: 'campaign',
    });
    expect(parsed.sourceChannel).toBe('campaign');
  });

  itTenant('rechaza crmStage inválido en update', () => {
    expect(() => UpdateCitizenSchema.parse({ crmStage: 'invalid-stage' })).toThrow();
  });

  itTenant('list mapea crmStage y assignedUserId al where', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);
    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    const filters = CitizenListFiltersSchema.parse({
      crmStage: 'customer',
      assignedUserId: '8e50bb2b-92fd-4581-9eb7-d6ee35de5599',
    });

    await svc.list({ cursor: undefined, limit: 20, filters });

    expect(prisma.citizen.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { crmStage: 'customer', assignedUserId: '8e50bb2b-92fd-4581-9eb7-d6ee35de5599' },
            { tenantId: TEST_TENANT_ID },
          ],
        },
      }),
    );
  });

  itTenant('list mapea assignedUserId "unassigned" a null', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([]);
    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    const filters = CitizenListFiltersSchema.parse({ assignedUserId: 'unassigned' });

    await svc.list({ cursor: undefined, limit: 20, filters });

    expect(prisma.citizen.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ assignedUserId: null }, { tenantId: TEST_TENANT_ID }] },
      }),
    );
  });

  itTenant('payload heredado sin campos CRM sigue parseando y creando', async () => {
    const prisma = makePrismaMock();
    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    const parsed = CreateCitizenSchema.parse({ phone: '521234567891', name: 'Legacy' });
    expect(parsed.crmStage).toBeUndefined();
    expect(parsed.assignedUserId).toBeUndefined();
    expect(parsed.notes).toBeUndefined();

    const created = await svc.create(parsed);
    expect(prisma.citizen.create).toHaveBeenCalledTimes(1);
    expect(created.phone).toBe('521234567891');
  });

  itTenant('create propaga crmStage, assignedUserId y notes al repositorio', async () => {
    const prisma = makePrismaMock();
    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));

    await svc.create(
      CreateCitizenSchema.parse({
        phone: '521234567891',
        crmStage: 'prospect',
        assignedUserId: '8e50bb2b-92fd-4581-9eb7-d6ee35de5599',
        notes: 'Llamar la próxima semana',
      }),
    );

    const call = (prisma.citizen.create as jest.Mock).mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(call.data.crmStage).toBe('prospect');
    expect(call.data.assignedUserId).toBe('8e50bb2b-92fd-4581-9eb7-d6ee35de5599');
    expect(call.data.notes).toBe('Llamar la próxima semana');
  });

  itTenant('list incluye tags resueltas para los chips de la tabla', async () => {
    const prisma = makePrismaMock();
    prisma.citizen.findMany.mockResolvedValue([
      {
        id: 'c1',
        phone: '521',
        name: 'A',
        lastName: null,
        email: null,
        sourceChannel: 'whatsapp',
        leadStatus: 'new',
        consentGiven: false,
        consentAt: null,
        interests: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    prisma.citizenTag.findMany.mockResolvedValue([
      {
        citizenId: 'c1',
        tag: {
          id: 't1',
          name: 'VIP',
          description: null,
          color: '#ff0000',
          createdAt: new Date(),
        },
      },
    ]);

    // @ts-ignore
    const svc = new CitizensService(new CitizenRepository(prisma));
    const result = await svc.list({ cursor: undefined, limit: 20, filters: {} });

    expect(result.items[0].tags).toEqual([{ id: 't1', name: 'VIP', color: '#ff0000' }]);
  });
});
