import {
  CreateCatalogItemSchema,
  PriceMinorSchema,
  PublicSlugSchema,
  SetCatalogItemVariantsSchema,
  UpdateCatalogImageSchema,
  UpdateCatalogItemSchema,
  UpdateCatalogSettingsSchema,
  slugifyCatalogText,
} from '../../services/catalog/catalog.contract';
import { assertCatalogImageKey, catalogImageKey } from '../../services/catalog/catalog-image.storage';

describe('commercial catalog contract (Phase 6)', () => {
  test('prices are exact minor-unit strings, never floats or negatives', () => {
    expect(PriceMinorSchema.parse('129900')).toBe(129900n);
    expect(PriceMinorSchema.parse('0')).toBe(0n);
    expect(PriceMinorSchema.safeParse('12.5').success).toBe(false);
    expect(PriceMinorSchema.safeParse('-1').success).toBe(false);
    expect(PriceMinorSchema.safeParse(1299).success).toBe(false);
    expect(PriceMinorSchema.safeParse('1e3').success).toBe(false);
  });

  test('public slug is normalized lowercase and bounded', () => {
    expect(PublicSlugSchema.safeParse('mi-empresa').success).toBe(true);
    expect(PublicSlugSchema.safeParse('Mi Empresa').success).toBe(false);
    expect(PublicSlugSchema.safeParse('../etc').success).toBe(false);
    expect(PublicSlugSchema.safeParse('a').success).toBe(false);
    expect(slugifyCatalogText('Agua  Mineral 600ml')).toBe('agua-mineral-600ml');
    expect(slugifyCatalogText('Añejo — Edición')).toBe('anejo-edicion');
  });

  test('strict schemas reject client-owned tenant, stock and status fields', () => {
    expect(
      CreateCatalogItemSchema.safeParse({
        productId: '00000000-0000-4000-8000-000000000000',
        title: 'X',
        tenantId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(false);
    expect(
      CreateCatalogItemSchema.safeParse({
        productId: '00000000-0000-4000-8000-000000000000',
        title: 'X',
        stock: 5,
      }).success,
    ).toBe(false);
    expect(
      UpdateCatalogItemSchema.safeParse({ status: 'published' }).success,
    ).toBe(false);
    expect(
      UpdateCatalogImageSchema.safeParse({ storageKey: 'tenants/x' }).success,
    ).toBe(false);
    expect(
      UpdateCatalogSettingsSchema.safeParse({ publicSlug: 'ok-slug', showPrices: true }).success,
    ).toBe(true);
    expect(UpdateCatalogSettingsSchema.safeParse({}).success).toBe(false);
  });

  test('variant selection requires at least one entry and uuid ids', () => {
    expect(SetCatalogItemVariantsSchema.safeParse({ variants: [] }).success).toBe(false);
    expect(
      SetCatalogItemVariantsSchema.safeParse({
        variants: [{ variantId: '00000000-0000-4000-8000-000000000000', priceMinor: '100' }],
      }).success,
    ).toBe(true);
    expect(
      SetCatalogItemVariantsSchema.safeParse({ variants: [{ variantId: 'x' }] }).success,
    ).toBe(false);
  });

  test('image storage keys are server-shaped and reject traversal', () => {
    const tenant = '11111111-1111-4111-8111-111111111111';
    const item = '22222222-2222-4222-8222-222222222222';
    const asset = '33333333-3333-4333-8333-333333333333';
    const key = catalogImageKey(tenant, item, asset);
    expect(assertCatalogImageKey(key)).toBe(key);
    expect(() => assertCatalogImageKey('tenants/../secret.webp')).toThrow(
      'CATALOG_IMAGE_KEY_INVALID',
    );
    expect(() => assertCatalogImageKey(`tenants/${tenant}/catalog/${item}/evil.svg`)).toThrow(
      'CATALOG_IMAGE_KEY_INVALID',
    );
  });
});
