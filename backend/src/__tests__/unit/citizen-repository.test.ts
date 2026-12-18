/**
 * Unit tests: CitizenRepository
 *
 * Cubre el bug de duplicados por formato de teléfono:
 * - "+52..." y "52..." deben encontrar el mismo citizen
 * - findOrCreate con +52 y 52 no genera dos registros
 * - phone se almacena siempre sin + (formato canónico)
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { LeadStatus, SourceChannel } from '@prisma/client';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { runWithTenant } from '../../database/tenant-context';

function makePrismaMock() {
  const store: Record<string, object> = {};
  return {
    citizen: {
      findUnique: jest.fn(
        async ({ where }: { where: { phone?: string; tenantId_phone?: { phone: string } } }) => {
          const phone = where.phone ?? where.tenantId_phone?.phone;
          return phone ? (store[phone] ?? null) : null;
        },
      ),
      create: jest.fn(
        async ({
          data,
        }: {
          data: {
            phone: string;
            name?: string;
            lastName?: string;
            sourceChannel: SourceChannel;
            leadStatus: LeadStatus;
          };
        }) => {
          const citizen = { id: `cit-${Date.now()}`, ...data };
          store[data.phone] = citizen;
          return citizen;
        },
      ),
      update: jest.fn(),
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

describe('CitizenRepository — normalización canónica de teléfono', () => {
  let prisma: ReturnType<typeof makePrismaMock>;
  let repo: CitizenRepository;

  beforeEach(() => {
    prisma = makePrismaMock();
    // @ts-ignore — mock parcial
    repo = new CitizenRepository(prisma);
  });

  itTenant(
    'findByPhone("+521234567890") y findByPhone("521234567890") encuentran el mismo registro',
    async () => {
      // Crear con formato canónico (sin +)
      await prisma.citizen.create({
        data: {
          phone: '521234567890',
          sourceChannel: SourceChannel.whatsapp,
          leadStatus: LeadStatus.new,
        },
      });

      const withPlus = await repo.findByPhone('+521234567890');
      const withoutPlus = await repo.findByPhone('521234567890');

      expect(withPlus).not.toBeNull();
      expect(withoutPlus).not.toBeNull();
      expect((withPlus as { phone: string }).phone).toBe('521234567890');
      expect(withPlus).toEqual(withoutPlus);
    },
  );

  itTenant(
    'findOrCreate con "+52..." retorna ciudadano existente (sin crear duplicado)',
    async () => {
      // Pre-crear con formato sin +
      await repo.findOrCreate('521234567890');
      const callCountAfterFirst = prisma.citizen.create.mock.calls.length;
      expect(callCountAfterFirst).toBe(1);

      // findOrCreate con mismo número pero con + → debe encontrar existente
      await repo.findOrCreate('+521234567890');
      expect(prisma.citizen.create).toHaveBeenCalledTimes(1); // NO crea un segundo registro
    },
  );

  itTenant(
    'findOrCreate con "52..." retorna ciudadano existente si fue creado con "+52..."',
    async () => {
      await repo.findOrCreate('+521234567890');
      expect(prisma.citizen.create).toHaveBeenCalledTimes(1);

      await repo.findOrCreate('521234567890');
      expect(prisma.citizen.create).toHaveBeenCalledTimes(1); // sin duplicado
    },
  );

  itTenant('phone guardado en DB no tiene "+" — formato solo dígitos', async () => {
    await repo.findOrCreate('+521234567890');

    const createCall = prisma.citizen.create.mock.calls[0][0];
    expect(createCall.data.phone).toBe('521234567890');
    expect(createCall.data.phone).not.toContain('+');
  });

  itTenant('phone guardado en DB sin + cuando se pasa sin + de entrada', async () => {
    await repo.findOrCreate('521234567890');

    const createCall = prisma.citizen.create.mock.calls[0][0];
    expect(createCall.data.phone).toBe('521234567890');
  });

  itTenant(
    'findOrCreate recupera el ciudadano existente ante carrera de creación (P2002)',
    async () => {
      const existingCitizen = {
        id: 'cit-existing',
        phone: '521234567890',
        sourceChannel: SourceChannel.whatsapp,
        leadStatus: LeadStatus.new,
      };

      prisma.citizen.findUnique
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce(existingCitizen as never);
      prisma.citizen.create.mockRejectedValueOnce({ code: 'P2002' } as never);

      const result = await repo.findOrCreate('+521234567890');

      expect(prisma.citizen.create).toHaveBeenCalledTimes(1);
      expect(result).toEqual(existingCitizen);
    },
  );
});
