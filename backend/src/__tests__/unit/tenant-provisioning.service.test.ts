import { isSystemContext } from '../../database/tenant-context';
import type {
  ProvisionTenantData,
  TenantRepository,
  TenantWithBranding,
} from '../../repositories/tenant.repository';
import type { UserRepository } from '../../repositories/user.repository';
import type { EmailService } from '../../services/email/email.service';
import type { TenantLogoService } from '../../services/tenants/tenant-logo.service';
import { TenantProvisioningService } from '../../services/tenants/tenant-provisioning.service';
import { comparePassword } from '../../utils/password.util';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';

function brandingRecord(overrides: Partial<TenantWithBranding['branding']> = {}) {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId: TENANT_ID,
    primaryColor: '#2563EB',
    secondaryColor: '#0F172A',
    logoStorageKey: null,
    onboardingCompletedAt: null,
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    ...overrides,
  };
}

function tenantRecord(overrides: Partial<TenantWithBranding> = {}): TenantWithBranding {
  return {
    id: TENANT_ID,
    name: 'Acme S.A.',
    slug: 'acme',
    contactEmail: 'owner@acme.test',
    contactPhone: null,
    timezone: 'America/Mexico_City',
    currency: 'MXN',
    ownerId: OWNER_ID,
    status: 'pending',
    createdAt: new Date('2026-12-08T10:00:00Z'),
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    branding: brandingRecord(),
    ...overrides,
  };
}

function build(options: { email?: EmailService | undefined } = {}) {
  const tenants = {
    transaction: jest.fn().mockResolvedValue(undefined),
    createProvisionedTenant: jest.fn(async (data: ProvisionTenantData) => ({
      tenant: tenantRecord({ id: data.id, slug: data.slug, name: data.name }),
      owner: { id: OWNER_ID, email: data.owner.email, fullName: data.owner.fullName },
      invitationId: 'invitation-1',
    })),
    findById: jest.fn(),
    findByOwnerId: jest.fn(),
    findActiveMembershipsForUser: jest.fn(),
  };
  const users = {
    findByEmail: jest.fn(),
    findLatestInvitation: jest.fn(),
    createInvitationForExistingUser: jest.fn(),
    updateInvitationDelivery: jest.fn(),
  };
  const logo = {
    uploadForNewTenant: jest.fn(),
    discard: jest.fn(),
    publicUrl: jest.fn(() => 'http://api/logo.webp'),
  };
  const service = new TenantProvisioningService(
    tenants as unknown as TenantRepository,
    users as unknown as UserRepository,
    logo as unknown as TenantLogoService,
    options.email,
  );
  return { service, tenants, users, logo };
}

const input = {
  name: 'Acme S.A.',
  slug: 'acme',
  contactEmail: 'Owner@Acme.test ',
  ownerFullName: '  Ana   Pérez  ',
  // CreateTenantSchema requires the owner password: registration activates
  // the account directly instead of sending a set-password invitation.
  password: 'Sup3r-Secret-Pass',
};

const emailService = () =>
  ({
    send: jest.fn(async () => ({ success: true, provider: 'fake', durationMs: 1 })),
  }) as unknown as EmailService;

describe('TenantProvisioningService.provision', () => {
  it('creates owner, tenant, branding and invitation atomically with a pending status', async () => {
    const { service, tenants, users } = build();
    users.findByEmail.mockResolvedValue(null);

    const result = await service.provision(input);

    expect(tenants.transaction).toHaveBeenCalledTimes(1);
    expect(tenants.createProvisionedTenant).toHaveBeenCalledTimes(1);
    const data = tenants.createProvisionedTenant.mock.calls[0][0];
    expect(data).toMatchObject({
      name: 'Acme S.A.',
      slug: 'acme',
      contactEmail: 'owner@acme.test',
      owner: { email: 'owner@acme.test', fullName: 'Ana Pérez' },
    });
    expect(data.owner.hashedPassword).not.toMatch(/password/i);
    expect(result.tenant.status).toBe('pending');
    expect(result.onboarding).toEqual({
      accountStatus: 'active',
      invitationStatus: 'sent',
      ownerEmail: 'owner@acme.test',
    });
  });

  it('stores only a hash of the owner-provided password', async () => {
    const { service, tenants, users } = build();
    users.findByEmail.mockResolvedValue(null);

    await service.provision(input);

    const hash = tenants.createProvisionedTenant.mock.calls[0][0].owner.hashedPassword;
    expect(hash).not.toBe(input.password);
    expect(await comparePassword(input.password, hash)).toBe(true);
  });

  it('rejects an email that already belongs to an account without creating anything', async () => {
    const { service, tenants, users } = build();
    users.findByEmail.mockResolvedValue({ id: 'existing' });

    await expect(service.provision(input)).rejects.toMatchObject({
      statusCode: 409,
      code: 'OWNER_EMAIL_IN_USE',
    });
    expect(tenants.createProvisionedTenant).not.toHaveBeenCalled();
    expect(tenants.transaction).not.toHaveBeenCalled();
  });

  it('rejects unknown fields (mass assignment) before touching storage', async () => {
    const { service, tenants, logo } = build();
    await expect(service.provision({ ...input, status: 'active' })).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(logo.uploadForNewTenant).not.toHaveBeenCalled();
    expect(tenants.createProvisionedTenant).not.toHaveBeenCalled();
  });

  it('requires the owner full name', async () => {
    const { service, tenants } = build();
    await expect(service.provision({ ...input, ownerFullName: '   ' })).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(tenants.createProvisionedTenant).not.toHaveBeenCalled();
  });

  it('stores the logo before the transaction and compensates it when the database fails', async () => {
    const { service, tenants, users, logo } = build();
    users.findByEmail.mockResolvedValue(null);
    logo.uploadForNewTenant.mockResolvedValue(`${TENANT_ID}/branding/a.webp`);
    tenants.createProvisionedTenant.mockRejectedValue(new Error('db down'));
    tenants.findById.mockResolvedValue(null);

    await expect(
      service.provision(input, {
        filename: 'logo.png',
        mimeType: 'image/png',
        buffer: Buffer.from('x'),
      }),
    ).rejects.toThrow('db down');

    expect(logo.uploadForNewTenant).toHaveBeenCalled();
    expect(logo.discard).toHaveBeenCalledWith(`${TENANT_ID}/branding/a.webp`);
  });

  it('activates the owner directly at registration without sending an invitation email', async () => {
    const email = emailService();
    const { service, users } = build({ email });
    users.findByEmail.mockResolvedValue(null);

    const result = await service.provision(input);

    // The owner chose a password, so there is no invitation to deliver.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(email.send).not.toHaveBeenCalled();
    expect(users.updateInvitationDelivery).not.toHaveBeenCalled();
    expect(result.onboarding.accountStatus).toBe('active');
  });

  it('keeps the records even when the email provider would fail (no email is sent)', async () => {
    const email = {
      send: jest.fn(async () => {
        throw new Error('EMAIL_TIMEOUT');
      }),
    } as unknown as EmailService;
    const { service, users } = build({ email });
    users.findByEmail.mockResolvedValue(null);

    const result = await service.provision(input);

    expect(result.tenant.id).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(result.onboarding.invitationStatus).toBe('sent');
    expect(users.updateInvitationDelivery).not.toHaveBeenCalled();
  });
});

describe('TenantProvisioningService membership discovery', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists the user active tenants in system context with their branding', async () => {
    const { service, tenants } = build();
    tenants.findActiveMembershipsForUser.mockImplementation(async () => {
      expect(isSystemContext()).toBe(true);
      return [
        {
          tenant: tenantRecord({
            branding: brandingRecord({
              logoStorageKey: `${TENANT_ID}/branding/asset.webp`,
            }),
          }),
          isOwner: true,
          role: { name: 'Super Admin' },
        },
      ];
    });

    const result = await service.listUserTenants(OWNER_ID);

    expect(tenants.findActiveMembershipsForUser).toHaveBeenCalledWith(OWNER_ID);
    expect(result).toEqual([
      {
        tenant: { id: TENANT_ID, name: 'Acme S.A.', slug: 'acme', status: 'pending' },
        branding: {
          primaryColor: '#2563EB',
          secondaryColor: '#0F172A',
          logoUrl: 'http://api/logo.webp',
        },
        isOwner: true,
        role: 'Super Admin',
      },
    ]);
  });
});

describe('TenantProvisioningService ownership', () => {
  it('resolves the tenant from the authenticated user, never from a client id', async () => {
    const { service, tenants } = build();
    tenants.findByOwnerId.mockResolvedValue({
      ...tenantRecord(),
      owner: { id: OWNER_ID, email: 'owner@acme.test', fullName: 'Ana', isActive: true },
    });

    const context = await service.getOwnerContext(OWNER_ID, TENANT_ID);

    expect(tenants.findByOwnerId).toHaveBeenCalledWith(OWNER_ID, TENANT_ID);
    expect(context?.tenant.id).toBe(TENANT_ID);
    expect(context?.accountStatus).toBe('active');
  });

  it('returns null when the user owns no tenant', async () => {
    const { service, tenants } = build();
    tenants.findByOwnerId.mockResolvedValue(null);
    await expect(service.getOwnerContext(OWNER_ID, TENANT_ID)).resolves.toBeNull();
  });

  it('does not reveal whether an email is registered when resending', async () => {
    const { service, users } = build();
    users.findByEmail.mockResolvedValue(null);
    await expect(
      service.resendOwnerInvitation({ email: 'nobody@acme.test' }),
    ).resolves.toBeUndefined();
    expect(users.createInvitationForExistingUser).not.toHaveBeenCalled();
  });

  it('revokes the previous invitation through the repository on resend', async () => {
    const email = emailService();
    const { service, users, tenants } = build({ email });
    users.findByEmail.mockResolvedValue({
      id: OWNER_ID,
      email: 'owner@acme.test',
      fullName: 'Ana',
      isActive: false,
    });
    tenants.findByOwnerId.mockResolvedValue({
      ...tenantRecord(),
      owner: { id: OWNER_ID, email: 'owner@acme.test', fullName: 'Ana', isActive: false },
    });
    users.findLatestInvitation.mockResolvedValue({
      createdAt: new Date(Date.now() - 10 * 60_000),
    });
    users.createInvitationForExistingUser.mockResolvedValue({ id: 'invitation-2' });

    await service.resendOwnerInvitation({ email: 'owner@acme.test' });

    expect(users.createInvitationForExistingUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER_ID }),
    );
    expect(users.updateInvitationDelivery).toHaveBeenCalledWith(
      'invitation-2',
      expect.objectContaining({ success: true }),
    );
  });
});
