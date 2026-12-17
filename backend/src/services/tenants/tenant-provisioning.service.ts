import { randomBytes, randomUUID } from 'crypto';
import { env } from '../../config/env.config';
import type {
  ProvisionedTenant,
  ProvisionTenantData,
  TenantRepository,
  TenantTx,
} from '../../repositories/tenant.repository';
import type { UserRepository } from '../../repositories/user.repository';
import { AppError } from '../../utils/app-error';
import { hashPassword } from '../../utils/password.util';
import { mapPrismaError } from '../../utils/prisma-errors';
import { formatExpiration } from '../email/format';
import type { EmailService } from '../email/email.service';
import {
  buildActivationUrl,
  generateInvitationToken,
  hashInvitationToken,
} from '../invitations/invitation-token';
import {
  CreateTenantSchema,
  ResendOwnerInvitationSchema,
  type OwnerTenantContextDto,
  type TenantInvitationDeliveryStatus,
  type TenantLogoUpload,
  type TenantOnboardingSummary,
} from './tenant.contract';
import type { TenantLogoService } from './tenant-logo.service';
import type { TenantWithBranding } from '../../repositories/tenant.repository';

/** The email already belongs to an account: never link or take it over. */
function ownerEmailInUse(): AppError {
  return new AppError(
    'Si este correo ya tiene una cuenta, iniciá sesión o recuperá tu contraseña.',
    409,
    'OWNER_EMAIL_IN_USE',
  );
}

function slugTaken(): AppError {
  return new AppError('El identificador ya está en uso.', 409, 'TENANT_SLUG_TAKEN');
}

function isUniqueViolation(error: unknown, field: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as { code?: unknown; meta?: { target?: unknown } };
  if (code !== 'P2002') return false;
  const target = meta?.target;
  if (Array.isArray(target)) {
    return target.some((value) => typeof value === 'string' && value.includes(field));
  }
  return typeof target === 'string' && target.includes(field);
}

export interface ProvisionContext {
  actorId?: string;
  afterCreate?: (tx: TenantTx, result: ProvisionedTenant) => Promise<void>;
}

export interface ProvisionedTenantResult {
  tenant: TenantWithBranding;
  onboarding: TenantOnboardingSummary;
}

/**
 * Single use case for creating a tenant together with its Owner account.
 *
 * Responsibilities:
 * - validates and normalizes the public/admin input;
 * - rejects emails that already belong to an account (no takeover, no linking);
 * - stores the logo outside the database transaction and compensates on failure;
 * - creates user + tenant + branding atomically in PostgreSQL;
 * - sends activation invitation with link; owner sets definitive password after activation.
 */
export class TenantProvisioningService {
  constructor(
    private readonly tenants: TenantRepository,
    private readonly users: UserRepository,
    private readonly logo: Pick<
      TenantLogoService,
      'uploadForNewTenant' | 'discard' | 'publicUrl'
    >,
    private readonly email?: EmailService,
  ) {}

  async provision(
    input: unknown,
    logoFile?: TenantLogoUpload,
    context: ProvisionContext = {},
  ): Promise<ProvisionedTenantResult> {
    const data = CreateTenantSchema.parse(input);

    // Existing account: controlled response, nothing is created or modified.
    if (await this.users.findByEmail(data.contactEmail)) throw ownerEmailInUse();

    const tenantId = randomUUID();

    let logoStorageKey: string | undefined;
    if (logoFile !== undefined) {
      logoStorageKey = await this.logo.uploadForNewTenant(tenantId, logoFile);
    }

    // Server-generated temporary password. It is hashed, never stored in plain
    // text, never returned and becomes unusable once activation sets a new one.
    const temporaryPassword = randomBytes(24).toString('base64url');
    const hashedTemporaryPassword = await hashPassword(temporaryPassword);

    const provisionData: ProvisionTenantData = {
      id: tenantId,
      name: data.name,
      slug: data.slug,
      contactEmail: data.contactEmail,
      ...(data.contactPhone !== undefined ? { contactPhone: data.contactPhone } : {}),
      timezone: data.timezone,
      currency: data.currency,
      owner: {
        email: data.contactEmail,
        fullName: data.ownerFullName,
        hashedPassword: hashedTemporaryPassword,
        isActive: false,
      },
      branding: {
        primaryColor: data.primaryColor,
        secondaryColor: data.secondaryColor,
        ...(logoStorageKey !== undefined ? { logoStorageKey } : {}),
      },
    };

    const rawToken = generateInvitationToken();
    const expiresAt = new Date(Date.now() + env.INVITATION_EXPIRATION_MINUTES * 60_000);
    const invitationData = { tokenHash: hashInvitationToken(rawToken), expiresAt };
    let invitationId: string | undefined;
    let created: ProvisionedTenant;
    try {
      const afterCreate = context.afterCreate;
      if (afterCreate) {
        created = await this.tenants.createProvisionedTenant(provisionData, async (tx, result) => {
          await afterCreate(tx, result);
          const invitation = await this.users.createInvitationForExistingUser({
            userId: result.owner.id,
            ...invitationData,
          }, tx);
          invitationId = invitation.id;
        });
      } else {
        created = await this.tenants.createProvisionedTenant(provisionData);
      }
    } catch (error) {
      await this.compensateLogo(tenantId, logoStorageKey);
      if (isUniqueViolation(error, 'email')) throw ownerEmailInUse();
      if (isUniqueViolation(error, 'slug')) throw slugTaken();
      throw mapPrismaError(error);
    }

    invitationId ??= (await this.users.createInvitationForExistingUser({
      userId: created.owner.id,
      ...invitationData,
    })).id;

    const invitationStatus = await this.deliver({
      invitationId,
      tenantName: created.tenant.name,
      recipientName: created.owner.fullName ?? 'propietario',
      email: created.owner.email,
      rawToken,
      expiresAt,
      isResend: false,
    });

    return {
      tenant: created.tenant,
      onboarding: {
        accountStatus: 'pending_activation',
        invitationStatus,
        ownerEmail: created.owner.email,
      },
    };
  }

  /** Latest tenant owned by the authenticated user, for the welcome screen. */
  async getOwnerContext(userId: string): Promise<OwnerTenantContextDto | null> {
    const tenant = await this.tenants.findByOwnerId(userId);
    if (tenant === null || tenant.owner === null || tenant.branding === null) return null;
    if (!(await this.tenants.hasActiveMembership(tenant.id, userId))) return null;

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        createdAt: tenant.createdAt,
      },
      branding: {
        primaryColor: tenant.branding.primaryColor,
        secondaryColor: tenant.branding.secondaryColor,
        ...(tenant.branding.logoStorageKey !== null
          ? { logoUrl: this.logo.publicUrl(tenant.branding.logoStorageKey) }
          : {}),
      },
      owner: {
        fullName: tenant.owner.fullName ?? '',
        email: tenant.owner.email,
      },
      accountStatus: tenant.owner.isActive ? 'active' : 'pending_activation',
    };
  }

  /**
   * Reissues a pending owner invitation. Always resolves: the public endpoint
   * returns the same generic response whether or not the email is eligible, so
   * it cannot be used to enumerate accounts. Existing invitations are revoked
   * atomically by `createInvitationForExistingUser`.
   */
  async resendOwnerInvitation(input: unknown): Promise<void> {
    const data = ResendOwnerInvitationSchema.parse(input);
    const user = await this.users.findByEmail(data.email);
    if (user === null || user.isActive) return;

    const tenant = await this.tenants.findByOwnerId(user.id);
    if (tenant === null) return;

    const latest = await this.users.findLatestInvitation(user.id);
    if (latest?.createdAt) {
      const ageSeconds = Math.floor((Date.now() - latest.createdAt.getTime()) / 1000);
      if (ageSeconds < env.INVITATION_RESEND_COOLDOWN_SECONDS) return;
    }

    const rawToken = generateInvitationToken();
    const expiresAt = new Date(Date.now() + env.INVITATION_EXPIRATION_MINUTES * 60_000);
    const invitation = await this.users.createInvitationForExistingUser({
      userId: user.id,
      tokenHash: hashInvitationToken(rawToken),
      expiresAt,
    });

    await this.deliver({
      invitationId: invitation.id,
      tenantName: tenant.name,
      recipientName: user.fullName ?? 'propietario',
      email: user.email,
      rawToken,
      expiresAt,
      isResend: true,
    });
  }


  private async deliver(input: {
    invitationId: string;
    tenantName: string;
    recipientName: string;
    email: string;
    rawToken: string;
    expiresAt: Date;
    isResend: boolean;
  }): Promise<TenantInvitationDeliveryStatus> {
    if (!this.email) return 'pending';

    const expiration = formatExpiration(input.expiresAt);
    let success = false;
    let provider: 'mailtrap' | 'fake' = env.MAIL_PROVIDER;
    let messageId: string | undefined;
    let errorCode: string | undefined;

    try {
      const delivery = await this.email.send({
        to: { email: input.email, name: input.recipientName },
        template: 'tenant-owner-invitation',
        props: {
          recipientName: input.recipientName,
          tenantName: input.tenantName,
          platformName: env.MAIL_PLATFORM_NAME,
          activationUrl: buildActivationUrl(env.FRONTEND_URL, input.rawToken),
          ...expiration,
          supportEmail: env.MAIL_SUPPORT_EMAIL,
          isResend: input.isResend,
        },
        category: input.isResend ? 'tenant-owner-invitation-resend' : 'tenant-owner-invitation',
      });
      success = delivery.success;
      provider = delivery.provider;
      messageId = delivery.messageId;
      errorCode = delivery.errorCode;
    } catch {
      // Rendering/provider crashes are delivery failures, never record loss.
      errorCode = 'EMAIL_TEMPLATE_ERROR';
    }

    await this.users.updateInvitationDelivery(input.invitationId, {
      success,
      provider,
      ...(messageId !== undefined ? { messageId } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
    });

    return success ? 'sent' : 'failed';
  }

  /**
   * PostgreSQL and object storage share no distributed transaction. When the
   * database fails, remove the orphan logo unless the row actually references
   * it (lost acknowledgement case).
   */
  private async compensateLogo(tenantId: string, logoStorageKey?: string): Promise<void> {
    if (logoStorageKey === undefined) return;
    try {
      const existing = await this.tenants.findById(tenantId);
      if (existing?.branding?.logoStorageKey !== logoStorageKey) {
        await this.logo.discard(logoStorageKey);
      }
    } catch {
      console.warn('[TenantLogo] Creation outcome unknown; retaining object for reconciliation', {
        id: tenantId,
        logoStorageKey,
      });
    }
  }
}
