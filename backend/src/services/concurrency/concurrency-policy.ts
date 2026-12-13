/**
 * Catálogo cerrado de recursos de concurrencia y parámetros técnicos de la Fase
 * 2.7D.
 *
 * Un recurso de concurrencia es un slot de ejecución simultánea, no un
 * presupuesto temporal: el token bucket limita la velocidad y este semáforo
 * limita cuántas operaciones están en vuelo a la vez. Nunca se sustituyen entre
 * sí.
 *
 * Las capacidades son límites técnicos internos, no límites contractuales del
 * proveedor ni cuotas comerciales por plan.
 */

export const CONCURRENCY_RESOURCE = {
  /** Protección del proceso/proveedor compartido. */
  global: 'global',
  /** Un tenant no puede ocupar todos los slots. */
  tenant: 'tenant',
  /** Una línea no supera sus operaciones simultáneas. */
  line: 'line',
  /** Reservado para operaciones con un límite propio demostrado. */
  operation: 'operation',
} as const;

export type ConcurrencyResourceType =
  (typeof CONCURRENCY_RESOURCE)[keyof typeof CONCURRENCY_RESOURCE];

export interface ConcurrencyPolicy {
  readonly globalCapacity: number;
  readonly tenantCapacity: number;
  readonly lineCapacity: number;
  readonly operationCapacity?: number;
  /** Duración de un lease de concurrencia. */
  readonly leaseSeconds: number;
}

export class ConcurrencyConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrencyConfigurationError';
  }
}

const MAX_CAPACITY = 10_000;
const MAX_LEASE_SECONDS = 3_600;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,199}$/;

export function validateConcurrencyPolicy(policy: ConcurrencyPolicy): string[] {
  const errors: string[] = [];
  const positiveInt = (value: number, max = MAX_CAPACITY): boolean =>
    Number.isInteger(value) && value > 0 && value <= max;

  if (!positiveInt(policy.globalCapacity)) {
    errors.push('globalCapacity must be a positive integer');
  }
  if (!positiveInt(policy.tenantCapacity)) {
    errors.push('tenantCapacity must be a positive integer');
  }
  if (!positiveInt(policy.lineCapacity)) {
    errors.push('lineCapacity must be a positive integer');
  }
  if (policy.operationCapacity !== undefined && !positiveInt(policy.operationCapacity)) {
    errors.push('operationCapacity must be a positive integer when defined');
  }
  if (!positiveInt(policy.leaseSeconds, MAX_LEASE_SECONDS)) {
    errors.push('leaseSeconds must be between 1 and 3600');
  }
  if (
    positiveInt(policy.tenantCapacity) &&
    positiveInt(policy.globalCapacity) &&
    policy.tenantCapacity > policy.globalCapacity
  ) {
    errors.push('tenantCapacity cannot exceed globalCapacity');
  }
  if (
    positiveInt(policy.lineCapacity) &&
    positiveInt(policy.globalCapacity) &&
    policy.lineCapacity > policy.globalCapacity
  ) {
    errors.push('lineCapacity cannot exceed globalCapacity');
  }
  return errors;
}

export function assertConcurrencyPolicy(policy: ConcurrencyPolicy): void {
  const errors = validateConcurrencyPolicy(policy);
  if (errors.length > 0) throw new ConcurrencyConfigurationError(errors.join('; '));
}

export function capacityForResource(
  policy: ConcurrencyPolicy,
  resourceType: ConcurrencyResourceType,
): number {
  switch (resourceType) {
    case CONCURRENCY_RESOURCE.global:
      return policy.globalCapacity;
    case CONCURRENCY_RESOURCE.tenant:
      return policy.tenantCapacity;
    case CONCURRENCY_RESOURCE.line:
      return policy.lineCapacity;
    case CONCURRENCY_RESOURCE.operation:
      if (!policy.operationCapacity) {
        throw new ConcurrencyConfigurationError(
          'operation resource requested without operationCapacity',
        );
      }
      return policy.operationCapacity;
  }
}

export function assertConcurrencyKey(
  resourceType: ConcurrencyResourceType,
  key: string,
): void {
  if (!KEY_PATTERN.test(key)) {
    throw new ConcurrencyConfigurationError(
      `invalid concurrency key for resource ${resourceType}`,
    );
  }
}

/**
 * Orden determinista de adquisición: tipo y clave. Dos adquisiciones que
 * comparten recursos los toman siempre en el mismo orden, lo que elimina el
 * ciclo de espera entre transacciones.
 */
export function orderConcurrencyResources(
  resources: Array<{ resourceType: ConcurrencyResourceType; resourceKey: string }>,
): Array<{ resourceType: ConcurrencyResourceType; resourceKey: string }> {
  return [...resources].sort((a, b) =>
    a.resourceType === b.resourceType
      ? a.resourceKey.localeCompare(b.resourceKey)
      : a.resourceType.localeCompare(b.resourceType),
  );
}

/**
 * Backoff acotado para un evento parked. Es exponencial sobre la cantidad de
 * parkings previos, con techo duro y jitter determinista inyectable en pruebas.
 * No consume el presupuesto de reintentos del proveedor.
 */
export function parkedBackoffSeconds(input: {
  parkCount: number;
  baseSeconds: number;
  maxSeconds: number;
  jitterRatio?: number;
  random?: () => number;
}): number {
  const base = Math.max(1, input.baseSeconds);
  const max = Math.max(base, input.maxSeconds);
  const exponent = Math.min(Math.max(0, input.parkCount), 10);
  const exponential = Math.min(max, base * 2 ** exponent);
  const jitterRatio = Math.min(Math.max(input.jitterRatio ?? 0.2, 0), 1);
  const random = input.random ?? Math.random;
  return Math.min(max, exponential + random() * exponential * jitterRatio);
}

/** Retry-after de un tenant al que se le negó capacidad de concurrencia. */
export function tenantCapacityRetryAfterSeconds(input: {
  tenantCapacity: number;
  pendingIntents: number;
  random?: () => number;
}): number {
  const pending = Math.max(0, input.pendingIntents);
  const pressure = input.tenantCapacity > 0 ? Math.ceil(pending / input.tenantCapacity) : 1;
  const base = Math.min(30, Math.max(1, pressure));
  const random = input.random ?? Math.random;
  return Math.max(1, Math.round(base + random()));
}
