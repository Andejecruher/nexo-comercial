import { receiptSchema, schema, slugSchema, type TenantService } from './model';
import { httpTenantService } from './http';

const reserved = new Set(['admin', 'nexo', 'nexo-comercial', 'registro', 'demo']);
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 230));

/**
 * Demo-only service. Enabled explicitly with
 * `NEXT_PUBLIC_TENANT_REGISTRATION_DEMO=true`; the real flow never falls back
 * to it silently.
 */
export const demoTenantService: TenantService = {
  demo: true,
  async checkSlug(slug) {
    await pause();
    return slugSchema.safeParse(slug).success && !reserved.has(slug);
  },
  async register(input) {
    await pause();
    const values = schema.parse(input);
    if (reserved.has(values.slug)) throw new Error('El identificador está reservado.');
    return receiptSchema.parse({
      id: crypto.randomUUID(),
      name: values.name,
      slug: values.slug,
      status: 'pending',
      branding: {
        primaryColor: values.primaryColor,
        secondaryColor: values.secondaryColor,
      },
      onboarding: {
        accountStatus: 'pending_activation',
        invitationStatus: 'pending',
        ownerEmail: values.contactEmail,
      },
      createdAt: new Date().toISOString(),
    });
  },
  async resendInvitation() {
    await pause();
  },
};

export const tenantService: TenantService =
  process.env.NEXT_PUBLIC_TENANT_REGISTRATION_DEMO === 'true'
    ? demoTenantService
    : httpTenantService;
