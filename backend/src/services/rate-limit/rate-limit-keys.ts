import { createHash } from 'node:crypto';

/**
 * Clave de dimensión `destination` para presupuestos de envío.
 *
 * El teléfono normalizado se transforma en un hash irreversible: el bucket no
 * almacena el número completo ni permite reconstruirlo. La misma función debe
 * usarse en todos los call sites para que mensajería y campañas compartan el
 * bucket del mismo destino.
 */
export function destinationBucketKey(normalizedPhone: string): string {
  return createHash('sha256').update(normalizedPhone).digest('hex');
}
