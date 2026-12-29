import { randomUUID } from 'crypto';
import { applyDefaultCommercialAiTemplate } from '../../ai/templates/default-commercial-ai.template';
// TENANT_DEFAULT_ROLES definido localmente abajo (evita importar desde prisma/seed en src)
import { ensureGlobalInternalTools } from '../../ai/templates/global-internal-tools';
import { env } from '../../config/env.config';
import {
  COMMERCE_PERMISSION_CATALOG,
  isDefaultCommerceRole,
} from '../../config/commerce-permissions';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import type {
  ProvisionedTenant,
  ProvisionTenantData,
  TenantRepository,
} from '../../repositories/tenant.repository';
import type { UserRepository } from '../../repositories/user.repository';
import { AppError } from '../../utils/app-error';
import { hashPassword } from '../../utils/password.util';
import { mapPrismaError } from '../../utils/prisma-errors';
import type { AuthorizationService } from '../authorization.service';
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
  TENANT_DEFAULT_PRIMARY_COLOR,
  TENANT_DEFAULT_SECONDARY_COLOR,
  type OwnerTenantContextDto,
  type TenantInvitationStatus,
  type TenantLogoUpload,
  type TenantOnboardingSummary,
  type UserTenantMembershipDto,
} from './tenant.contract';
import { toUserTenantMembershipDto } from './tenant.mapper';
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

const TENANT_DEFAULT_ROLES: Array<{
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
}> = [
  {
    name: 'TENANT_ADMIN',
    slug: 'tenant-admin',
    description: 'Administrador del tenant.',
    isSystem: true,
  },
  { name: 'COORDINADOR', slug: 'coordinador', description: 'Coordina operadores.', isSystem: true },
  { name: 'CAPTURISTA', slug: 'capturista', description: 'Captura eventos.', isSystem: true },
  {
    name: 'OPERADOR_CHAT',
    slug: 'operador-chat',
    description: 'Atiende conversaciones.',
    isSystem: true,
  },
  { name: 'LIDER', slug: 'lider', description: 'Consulta.', isSystem: true },
];

const commercePermissionSlugs = new Set(COMMERCE_PERMISSION_CATALOG.map(({ slug }) => slug));

export interface ProvisionContext {
  actorId?: string;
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
 * - activates the owner account with the password provided at registration.
 */
export class TenantProvisioningService {
  constructor(
    private readonly tenants: TenantRepository,
    private readonly users: UserRepository,
    private readonly logo: Pick<TenantLogoService, 'uploadForNewTenant' | 'discard' | 'publicUrl'>,
    private readonly email?: EmailService,
    private readonly authorization?: Pick<AuthorizationService, 'getUserPermissionSlugs'>,
  ) {}

  async provision(
    input: unknown,
    logoFile?: TenantLogoUpload,
    _context: ProvisionContext = {},
  ): Promise<ProvisionedTenantResult> {
    const data = CreateTenantSchema.parse(input);

    // Existing account: controlled response, nothing is created or modified.
    if (await this.users.findByEmail(data.contactEmail)) throw ownerEmailInUse();

    const tenantId = randomUUID();
    const hashedPassword = await hashPassword(data.password);

    let logoStorageKey: string | undefined;
    if (logoFile !== undefined) {
      logoStorageKey = await this.logo.uploadForNewTenant(tenantId, logoFile);
    }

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
        hashedPassword,
      },
      branding: {
        primaryColor: data.primaryColor,
        secondaryColor: data.secondaryColor,
        ...(logoStorageKey !== undefined ? { logoStorageKey } : {}),
      },
    };

    let created: ProvisionedTenant;
    try {
      await runAsSystem(
        () =>
          this.tenants.transaction(
            async (tx) => {
              await ensureGlobalInternalTools(tx);
              await tx.permission.createMany({
                data: COMMERCE_PERMISSION_CATALOG.map((permission) => ({
                  ...permission,
                  isSystem: true,
                })),
                skipDuplicates: true,
              });
            },
            { isolationLevel: 'ReadCommitted' },
          ),
        'tenant-provisioning:global-catalogs',
      );

      // Todavía no existe contexto de tenant: el tenant se está creando junto
      // con su branding y membresía inicial. Es una tarea de plataforma.
      created = await runAsSystem(
        () =>
          this.tenants.createProvisionedTenant(provisionData, (tx, tenant) =>
            runWithTenant(tenant.id, async () => {
              await applyDefaultCommercialAiTemplate(tx, tenant.id, {
                businessName: tenant.name,
                timezone: tenant.timezone,
                includeDemoContent: false,
              });

              // Crear roles base del tenant
              const createdRoles: Array<{ slug: string; id: string }> = [];
              for (const def of TENANT_DEFAULT_ROLES) {
                const role = await tx.role.create({
                  data: {
                    name: def.name,
                    slug: def.slug,
                    description: def.description,
                    tenantId: tenant.id,
                    isSystem: def.isSystem ?? true,
                  },
                  select: { id: true, slug: true },
                });
                createdRoles.push({ slug: role.slug, id: role.id });
              }

              const roleBySlug = new Map(createdRoles.map((r) => [r.slug, r.id]));
              const tenantPermissions = await tx.permission.findMany({
                where: { scope: { in: ['TENANT', 'BOTH'] }, isActive: true },
                select: { id: true, slug: true, module: true },
              });
              const whatsappModules = [
                'indicadores_atencion',
                'conversaciones',
                'tickets',
                'contactos',
                'campanas_whatsapp',
                'mensajes_masivos',
                'plantillas',
              ];
              const whatsapp = tenantPermissions
                .filter((p) => whatsappModules.includes(p.module))
                .map((p) => p.slug);
              const eventosView = tenantPermissions
                .filter((p) => p.module === 'eventos' && p.slug.endsWith('.view'))
                .map((p) => p.slug);
              const coordinadorConfig = tenantPermissions
                .filter((p) => ['departamentos', 'etiquetas', 'analytics'].includes(p.module))
                .map((p) => p.slug);

              const matrix: Record<string, string[]> = {
                coordinador: [...whatsapp, ...eventosView, ...coordinadorConfig],
                capturista: tenantPermissions
                  .filter((p) => p.module === 'eventos')
                  .map((p) => p.slug),
                'operador-chat': [...whatsapp],
                lider: [...eventosView],
              };

              for (const { slug, id: roleId } of createdRoles) {
                const defaults = matrix[slug] ?? [];
                const rows = tenantPermissions
                  .filter(
                    (permission) =>
                      slug === 'tenant-admin' ||
                      defaults.includes(permission.slug) ||
                      (isDefaultCommerceRole(slug) && commercePermissionSlugs.has(permission.slug)),
                  )
                  .map(({ id: permissionId }) => ({ roleId, permissionId }));
                if (rows.length > 0) {
                  await tx.rolePermission.createMany({ data: rows, skipDuplicates: true });
                }
              }

              const adminRoleId = roleBySlug.get('tenant-admin');
              if (adminRoleId && tenant.ownerId) {
                await tx.userRole.create({
                  data: { tenantId: tenant.id, userId: tenant.ownerId, roleId: adminRoleId },
                });
                await tx.tenantMembership.update({
                  where: { tenantId_userId: { tenantId: tenant.id, userId: tenant.ownerId } },
                  data: { roleId: adminRoleId },
                });
              }
            }),
          ),
        'tenant-provisioning:create-tenant',
      );
    } catch (error) {
      await this.compensateLogo(tenantId, logoStorageKey);
      if (isUniqueViolation(error, 'email')) throw ownerEmailInUse();
      if (isUniqueViolation(error, 'slug')) throw slugTaken();
      throw mapPrismaError(error);
    }

    return {
      tenant: created.tenant,
      onboarding: {
        accountStatus: 'active',
        invitationStatus: 'sent',
        ownerEmail: created.owner.email,
      },
    };
  }

  /** The selected tenant owned by the authenticated user, for the welcome screen. */
  async getOwnerContext(userId: string, tenantId: string): Promise<OwnerTenantContextDto | null> {
    const tenant = await this.tenants.findByOwnerId(userId, tenantId);
    if (tenant === null || tenant.owner === null) return null;

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        status: tenant.status,
        createdAt: tenant.createdAt,
      },
      branding: {
        primaryColor: tenant.branding?.primaryColor ?? TENANT_DEFAULT_PRIMARY_COLOR,
        secondaryColor: tenant.branding?.secondaryColor ?? TENANT_DEFAULT_SECONDARY_COLOR,
        onboardingCompletedAt: tenant.branding?.onboardingCompletedAt ?? null,
        ...(tenant.branding?.logoStorageKey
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
   * Active tenants of the authenticated user, for the workspace selector.
   *
   * Runs in system context on purpose: `TenantMembership`/`TenantBranding` are
   * tenant-scoped, and this is the call the client makes *before* choosing a
   * tenant. It only ever reads memberships of `userId`.
   */
  async listUserTenants(userId: string): Promise<UserTenantMembershipDto[]> {
    const memberships = await runAsSystem(
      () => this.tenants.findActiveMembershipsForUser(userId),
      'tenant-context:list-user-memberships',
    );

    const authorization = this.authorization;
    if (!authorization) {
      return memberships.map((membership) => toUserTenantMembershipDto(membership, this.logo));
    }

    return Promise.all(
      memberships.map(async (membership) => ({
        ...toUserTenantMembershipDto(membership, this.logo),
        permissions: await runWithTenant(membership.tenantId, () =>
          authorization.getUserPermissionSlugs(userId, membership.tenantId),
        ),
      })),
    );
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

    // La invitación (UserInvitation) está aislada por tenant: a partir de aquí
    // todo corre con el tenant dueño de la cuenta.
    await runWithTenant(tenant.id, async () => {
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
  }): Promise<TenantInvitationStatus> {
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
