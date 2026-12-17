import { describe, expect, it } from 'vitest';
import { formatMinorUnits, whatsappHref } from '@/lib/shared/public-catalog-api';

describe('public catalog formatting', () => {
  it('formats exact minor units without floating point', () => {
    expect(formatMinorUnits('129900', 'MXN')).toBe('MXN 1299.00');
    expect(formatMinorUnits('5', 'MXN')).toBe('MXN 0.05');
    expect(formatMinorUnits('0', 'USD')).toBe('USD 0.00');
    expect(formatMinorUnits('100000000', 'MXN')).toBe('MXN 1000000.00');
  });

  it('builds an encoded wa.me link and strips formatting from the phone', () => {
    const href = whatsappHref('+52 155 0000 0001', 'Hola, me interesa "Agua mineral" & más');
    expect(href.startsWith('https://wa.me/5215500000001?text=')).toBe(true);
    const message = decodeURIComponent(href.split('text=')[1]);
    expect(message).toBe('Hola, me interesa "Agua mineral" & más');
    expect(href).not.toContain('"');
  });
});
