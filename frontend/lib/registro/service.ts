import { schema, slugSchema, type TenantService } from './model';
const reserved = new Set(['admin', 'nexo', 'nexo-comercial', 'registro', 'demo']);
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 230));
export const mockTenantService: TenantService = {
  demo: true,
  async checkSlug(slug) {
    await pause();
    return slugSchema.safeParse(slug).success && !reserved.has(slug);
  },
  async register(input) {
    await pause();
    const v = schema.parse(input);
    if (reserved.has(v.slug)) throw new Error('El identificador está reservado.');
    return {
      id: crypto.randomUUID(),
      name: v.name,
      slug: v.slug,
      status: 'pending',
      branding: { primaryColor: v.primaryColor, secondaryColor: v.secondaryColor },
      createdAt: new Date().toISOString(),
    };
  },
};
export const tenantService: TenantService = mockTenantService;
