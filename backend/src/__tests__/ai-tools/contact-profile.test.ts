import { UpsertContactProfileTool } from '../../ai/tools/upsert-contact-profile.tool';
import { ConfirmContactRegistrationTool } from '../../ai/tools/confirm-contact-registration.tool';
import { TagContactTool } from '../../ai/tools/tag-contact.tool';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { PrismaService } from '../../services/prisma.service';
import { AuditService } from '../../services/audit.service';
import { runWithTenant } from '../../database/tenant-context';

const session = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  citizenId: '33333333-3333-4333-8333-333333333333',
  phone: '525512345678',
};
const contact = {
  id: session.citizenId,
  tenantId: session.tenantId,
  phone: session.phone,
  name: 'Ana',
};

function profileFixture() {
  const repo = {
    findByIdOrPhone: jest.fn().mockResolvedValue(contact),
    findById: jest.fn().mockResolvedValue(contact),
    findOrCreate: jest.fn().mockResolvedValue(contact),
    updateCitizen: jest.fn().mockImplementation(async (_id, data) => ({ ...contact, ...data })),
    updateLeadStatus: jest.fn().mockResolvedValue({ ...contact, leadStatus: 'converted' }),
    findSettlementAddress: jest.fn().mockResolvedValue({
      codigoPostal: '01000',
      nombre: 'Centro',
      estado: { nombre: 'CDMX' },
      municipio: { nombre: 'Álvaro Obregón' },
    }),
  };
  const geo = { findExactSettlements: jest.fn().mockResolvedValue([{ id: 'settlement-1' }]) };
  const tool = new UpsertContactProfileTool(repo as unknown as CitizenRepository, geo);
  return { repo, geo, tool };
}

describe('upsertContactProfile', () => {
  it('updates only supplied fields and ignores every model identity override', async () => {
    const { repo, tool } = profileFixture();
    await runWithTenant(session.tenantId, () =>
      tool.execute(
        {
          phone: '9999999',
          citizenId: 'foreign',
          conversationId: 'foreign',
          tenantId: 'foreign',
          name: 'Andrea',
        },
        session,
      ),
    );
    expect(repo.findByIdOrPhone).toHaveBeenCalledWith({
      citizenId: session.citizenId,
      normalizedPhone: session.phone,
    });
    expect(repo.updateCitizen).toHaveBeenCalledWith(session.citizenId, { name: 'Andrea' });
    expect(repo.findOrCreate).not.toHaveBeenCalled();
  });

  it('creates by the session phone when no contact is resolved', async () => {
    const { repo, tool } = profileFixture();
    repo.findByIdOrPhone.mockResolvedValue(undefined);
    const result = await runWithTenant(session.tenantId, () =>
      tool.execute(
        { name: 'Ana', lastName: 'López', consentGiven: true },
        { ...session, citizenId: undefined },
      ),
    );
    expect(result).toMatchObject({ created: true, updated: true });
    expect(repo.findOrCreate).toHaveBeenCalledWith(session.phone);
    expect(repo.updateCitizen).toHaveBeenCalledWith(session.citizenId, {
      name: 'Ana',
      lastName: 'López',
      consentGiven: true,
    });
  });

  it('preserves false consent and permits clearing interests', async () => {
    const { repo, tool } = profileFixture();
    await runWithTenant(session.tenantId, () =>
      tool.execute({ consentGiven: false, interests: [] }, session),
    );
    expect(repo.updateCitizen).toHaveBeenCalledWith(session.citizenId, {
      consentGiven: false,
      interests: [],
    });
  });

  it('resolves colonia and postal code through the existing address service', async () => {
    const { repo, geo, tool } = profileFixture();
    await runWithTenant(session.tenantId, () =>
      tool.execute({ neighborhood: 'Centro', codigoPostal: '01000' }, session),
    );
    expect(geo.findExactSettlements).toHaveBeenCalledWith({ matchKey: 'centro', cp: '01000' });
    expect(repo.findSettlementAddress).toHaveBeenCalledWith('settlement-1');
    expect(repo.updateCitizen).toHaveBeenCalledWith(session.citizenId, {
      asentamientoId: 'settlement-1',
      codigoPostal: '01000',
      colonia: 'Centro',
      estado: 'CDMX',
      municipio: 'Álvaro Obregón',
    });
  });

  it('supports a postal-code-only update', async () => {
    const { repo, tool } = profileFixture();
    await runWithTenant(session.tenantId, () => tool.execute({ codigoPostal: '01000' }, session));
    expect(repo.updateCitizen).toHaveBeenCalledWith(
      session.citizenId,
      expect.objectContaining({ codigoPostal: '01000' }),
    );
  });

  it('rejects ambiguous addresses before creating or updating', async () => {
    const { repo, geo, tool } = profileFixture();
    geo.findExactSettlements.mockResolvedValue([]);
    expect(
      await runWithTenant(session.tenantId, () =>
        tool.execute({ neighborhood: 'Unknown' }, session),
      ),
    ).toMatchObject({ error: 'INVALID_NEIGHBORHOOD' });
    expect(repo.updateCitizen).not.toHaveBeenCalled();
    expect(repo.findOrCreate).not.toHaveBeenCalled();
  });

  it.each([{}, { email: 'invalid' }, { codigoPostal: '123' }, { phone: '9999999' }])(
    'rejects invalid/empty profile input %p',
    async (input) => {
      const { repo, tool } = profileFixture();
      expect(
        await runWithTenant(session.tenantId, () => tool.execute(input, session)),
      ).toMatchObject({ error: 'INVALID_INPUT' });
      expect(repo.updateCitizen).not.toHaveBeenCalled();
    },
  );

  it('does not fall back to phone when the session contact ID is invisible', async () => {
    const { repo, tool } = profileFixture();
    repo.findByIdOrPhone.mockResolvedValue(undefined);
    expect(
      await runWithTenant(session.tenantId, () => tool.execute({ name: 'Ana' }, session)),
    ).toMatchObject({ error: 'CONTACT_NOT_FOUND' });
    expect(repo.findOrCreate).not.toHaveBeenCalled();
    expect(repo.updateCitizen).not.toHaveBeenCalled();
  });

  it('explicitly rejects a contact from another tenant before changing its lead status', async () => {
    const { repo } = profileFixture();
    repo.findById.mockResolvedValue({ ...contact, tenantId: 'foreign' });
    const tool = new ConfirmContactRegistrationTool(repo as unknown as CitizenRepository);
    const result = await runWithTenant(session.tenantId, () => tool.execute({}, session));
    expect(result).toMatchObject({ error: 'CONTACT_NOT_FOUND' });
    expect(repo.updateLeadStatus).not.toHaveBeenCalled();
  });
});

describe('tagContact isolation without the Prisma extension', () => {
  function fixture() {
    const ownContact = { ...contact };
    const lookup = jest.fn(async ({ where }) =>
      where.id === ownContact.id && where.tenantId === ownContact.tenantId ? ownContact : undefined,
    );
    const tx = {
      citizen: { findUniqueOrThrow: jest.fn().mockResolvedValue(ownContact) },
      tag: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockImplementation(async ({ create }) => ({ id: 'tag-1', ...create })),
      },
      citizenTag: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      citizen: { findUnique: lookup },
      $transaction: jest.fn(async (fn) => fn(tx)),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    return {
      prisma,
      tx,
      audit,
      tool: new TagContactTool(
        prisma as unknown as PrismaService,
        audit as unknown as AuditService,
      ),
    };
  }

  it('normalizes tags, ignores model citizen/source and audits the active tenant', async () => {
    const { tool, tx, audit } = fixture();
    expect(
      await runWithTenant(session.tenantId, () =>
        tool.execute({ tags: [' VIP ', 'vip'], citizenId: 'foreign', source: 'admin' }, session),
      ),
    ).toMatchObject({ success: true, assigned: ['vip'] });
    expect(tx.citizenTag.createMany).toHaveBeenCalledWith({
      data: [{ tenantId: session.tenantId, citizenId: session.citizenId, tagId: 'tag-1' }],
      skipDuplicates: true,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: session.tenantId,
        targetId: session.citizenId,
        metadata: { tags: ['vip'], source: 'ai' },
      }),
    );
  });

  it('cannot read or tag another tenant contact', async () => {
    const { tool, prisma, audit } = fixture();
    const foreignSession = { ...session, tenantId: 'foreign' };
    expect(
      await runWithTenant('foreign', () => tool.execute({ tags: ['vip'] }, foreignSession)),
    ).toMatchObject({ error: 'CITIZEN_NOT_FOUND' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('rejects empty tags without touching the database', async () => {
    const { tool, prisma } = fixture();
    expect(
      await runWithTenant(session.tenantId, () => tool.execute({ tags: [] }, session)),
    ).toMatchObject({ error: 'INVALID_INPUT' });
    expect(prisma.citizen.findUnique).not.toHaveBeenCalled();
  });
});
