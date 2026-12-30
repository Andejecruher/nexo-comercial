import {
  createToolContactSchema,
  listToolOrdersSchema,
  orderDetailSchema,
  productDetailSchema,
  searchContactsSchema,
  searchProductsSchema,
} from '../../services/commerce/commerce.schemas';

describe('commerce AI input contracts', () => {
  it('defaults to small pages and rejects tenant/profile injection', () => {
    expect(searchProductsSchema.parse({})).toEqual({
      limit: 10,
      offset: 0,
      in_stock_only: false,
    });
    for (const schema of [searchProductsSchema, searchContactsSchema, listToolOrdersSchema]) {
      expect(schema.safeParse({ tenant_id: 'forged' }).success).toBe(false);
      expect(schema.safeParse({ profile: 'admin' }).success).toBe(false);
      expect(schema.safeParse({ limit: 26 }).success).toBe(false);
      expect(schema.safeParse({ limit: 1.5 }).success).toBe(false);
      expect(schema.safeParse({ offset: -1 }).success).toBe(false);
    }
    expect(searchContactsSchema.safeParse({ limit: 21 }).success).toBe(false);
  });

  it('requires a product key and a valid order id', () => {
    expect(productDetailSchema.safeParse({}).success).toBe(false);
    expect(productDetailSchema.parse({ sku: 'ROYAL' })).toEqual({ sku: 'ROYAL' });
    expect(orderDetailSchema.safeParse({ order_id: 'invalid' }).success).toBe(false);
  });

  it('accepts flexible contact attributes but not an editable tenant', () => {
    expect(
      createToolContactSchema.parse({
        name: 'María',
        custom_fields: { tipo_piel: 'mixta' },
      }).custom_fields,
    ).toEqual({ tipo_piel: 'mixta' });
    expect(createToolContactSchema.safeParse({ name: '' }).success).toBe(false);
    expect(createToolContactSchema.safeParse({ name: 'María', tenantId: 'x' }).success).toBe(false);
  });
});
