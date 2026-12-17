import {
  CreateMovementSchema,
  CreateProductSchema,
  DecimalQuantitySchema,
  SignedDecimalDeltaSchema,
} from '../../services/inventory/inventory.contract';
import { formatQuantity } from '../../services/inventory/inventory.service';
import { Prisma } from '@prisma/client';

describe('inventory contract & formatting (Phase 5)', () => {
  test('quantities are exact decimal strings, never floats', () => {
    expect(DecimalQuantitySchema.safeParse('12.500').success).toBe(true);
    expect(DecimalQuantitySchema.safeParse('0.001').success).toBe(true);
    expect(DecimalQuantitySchema.safeParse(12.5).success).toBe(false);
    expect(DecimalQuantitySchema.safeParse('0').success).toBe(false);
    expect(DecimalQuantitySchema.safeParse('1.2345').success).toBe(false);
    expect(DecimalQuantitySchema.safeParse('-1').success).toBe(false);
    expect(SignedDecimalDeltaSchema.safeParse('-2.250').success).toBe(true);
    expect(SignedDecimalDeltaSchema.safeParse('0.000').success).toBe(false);
  });

  test('formatQuantity trims to a plain exact string', () => {
    expect(formatQuantity(new Prisma.Decimal('10.000'))).toBe('10');
    expect(formatQuantity(new Prisma.Decimal('0.500'))).toBe('0.5');
    expect(formatQuantity(new Prisma.Decimal('-2.250'))).toBe('-2.25');
    expect(formatQuantity('7')).toBe('7');
  });

  test('strict schemas reject client-supplied tenantId and stock fields', () => {
    const product = CreateProductSchema.safeParse({
      name: 'X', currency: 'MXN', tenantId: 'x', stock: 5,
    });
    expect(product.success).toBe(false);

    const movement = CreateMovementSchema.safeParse({
      type: 'input',
      tenantId: 'x',
      items: [{ variantId: '00000000-0000-4000-8000-000000000000', quantity: '1', balance: '99' }],
    });
    expect(movement.success).toBe(false);
  });

  test('product defaults to physical and requires explicit currency', () => {
    const parsed = CreateProductSchema.parse({ name: 'Agua', currency: 'mxn', sku: 'A-1' });
    expect(parsed.kind).toBe('physical');
    expect(parsed.currency).toBe('MXN');
    expect(CreateProductSchema.safeParse({ name: 'Agua', sku: 'A-1' }).success).toBe(false);
  });

  test('movement requires at least one item and a known type', () => {
    expect(CreateMovementSchema.safeParse({ type: 'input', items: [] }).success).toBe(false);
    expect(
      CreateMovementSchema.safeParse({ type: 'delete', items: [{ variantId: '00000000-0000-4000-8000-000000000000' }] }).success,
    ).toBe(false);
  });
});
