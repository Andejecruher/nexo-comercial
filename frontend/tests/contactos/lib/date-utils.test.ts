import { describe, expect, it } from 'vitest';
import { formatRelativeTime } from '@/lib/shared/date-utils';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('formatRelativeTime', () => {
  it('devuelve — para valores ausentes o inválidos', () => {
    expect(formatRelativeTime(null, NOW)).toBe('—');
    expect(formatRelativeTime(undefined, NOW)).toBe('—');
    expect(formatRelativeTime('no-es-fecha', NOW)).toBe('—');
  });

  it('devuelve "ahora" para diferencias menores a 45s', () => {
    expect(formatRelativeTime(new Date(NOW - 10 * 1000).toISOString(), NOW)).toBe('ahora');
  });

  it('formatea minutos, horas, días y meses', () => {
    expect(formatRelativeTime(new Date(NOW - 5 * MIN).toISOString(), NOW)).toBe('hace 5 min');
    expect(formatRelativeTime(new Date(NOW - 3 * HOUR).toISOString(), NOW)).toBe('hace 3 h');
    expect(formatRelativeTime(new Date(NOW - 3 * DAY).toISOString(), NOW)).toBe('hace 3 d');
    expect(formatRelativeTime(new Date(NOW - 45 * DAY).toISOString(), NOW)).toBe('hace 1 mes');
  });
});
