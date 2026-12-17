import { describe, expect, it } from 'vitest';
import { unwrapEnvelope } from '@/lib/shared/api-envelope';

describe('unwrapEnvelope', () => {
  it('devuelve el payload de un sobre estándar de éxito', () => {
    expect(unwrapEnvelope({ success: true, data: { items: [1, 2] } })).toEqual({ items: [1, 2] });
  });

  it('fusiona la metadata de paginación en payloads de objeto', () => {
    expect(
      unwrapEnvelope({
        success: true,
        data: { items: ['a'] },
        meta: { count: 1, hasNextPage: false },
      }),
    ).toEqual({ items: ['a'], meta: { count: 1, hasNextPage: false } });
  });

  it('deja intactas las respuestas sin sobre', () => {
    expect(unwrapEnvelope({ plans: [] })).toEqual({ plans: [] });
    expect(unwrapEnvelope([1, 2, 3])).toEqual([1, 2, 3]);
    expect(unwrapEnvelope(null)).toBeNull();
  });
});
