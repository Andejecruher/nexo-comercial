/**
 * Catálogo cerrado de políticas y dimensiones del limitador distribuido
 * (Fase 2.7C).
 *
 * Un consumidor nunca elige una política privilegiada ni inventa dimensiones:
 * el catálogo define, por política, qué dimensiones son obligatorias y cuáles
 * opcionales. Las claves de cada dimensión las deriva el call site a partir de
 * recursos persistidos (tenant, línea) o de un hash irreversible del destino,
 * nunca de un identificador arbitrario del request.
 */

export const RATE_LIMIT_POLICY = {
  /** Envío outbound (mensajería individual y campañas) sobre una línea. */
  outboundMessage: 'outbound_message',
} as const;

export type RateLimitPolicyId = (typeof RATE_LIMIT_POLICY)[keyof typeof RATE_LIMIT_POLICY];

export const RATE_LIMIT_DIMENSION = {
  provider: 'provider',
  tenant: 'tenant',
  line: 'line',
  destination: 'destination',
} as const;

export type RateLimitDimension =
  (typeof RATE_LIMIT_DIMENSION)[keyof typeof RATE_LIMIT_DIMENSION];

/** Escala interna: 1 token = 1000 mili-tokens. */
export const TOKEN_SCALE = 1000;

export interface TokenBucketLimit {
  readonly capacityTokens: number;
  readonly refillPerSecond: number;
}

export interface TokenBucketPolicy extends TokenBucketLimit {
  readonly id: RateLimitPolicyId;
  /** Costo de cada adquisición, en tokens. */
  readonly costPerAcquisition: number;
  readonly requiredDimensions: readonly RateLimitDimension[];
  readonly optionalDimensions: readonly RateLimitDimension[];
  /**
   * Límite propio de una dimensión cuando el recurso compartido tiene una
   * capacidad distinta a la de la política (p. ej. cuota de tenant distinta de
   * la cuota de línea). Una dimensión sin entrada usa la de la política.
   */
  readonly dimensionLimits?: Partial<Record<RateLimitDimension, TokenBucketLimit>>;
}

export function limitForDimension(
  policy: TokenBucketPolicy,
  dimension: RateLimitDimension,
): TokenBucketLimit {
  return policy.dimensionLimits?.[dimension] ?? policy;
}

export class RateLimitConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitConfigurationError';
  }
}

/**
 * Valida una política completa. Devuelve los errores encontrados en lugar de
 * lanzar para que la configuración pueda reportarlos todos juntos al arranque.
 */
export function validateTokenBucketPolicy(policy: TokenBucketPolicy): string[] {
  const errors: string[] = [];
  const finitePositive = (value: number): boolean => Number.isFinite(value) && value > 0;

  if (!policy.id) errors.push('policy id is required');
  if (!finitePositive(policy.capacityTokens)) {
    errors.push(`${policy.id}: capacityTokens must be a positive finite number`);
  }
  if (!finitePositive(policy.refillPerSecond)) {
    errors.push(`${policy.id}: refillPerSecond must be a positive finite number`);
  }
  if (!finitePositive(policy.costPerAcquisition)) {
    errors.push(`${policy.id}: costPerAcquisition must be a positive finite number`);
  }
  if (
    finitePositive(policy.capacityTokens) &&
    finitePositive(policy.costPerAcquisition) &&
    policy.costPerAcquisition > policy.capacityTokens
  ) {
    errors.push(`${policy.id}: costPerAcquisition cannot exceed capacityTokens`);
  }
  const all = [...policy.requiredDimensions, ...policy.optionalDimensions];
  if (new Set(all).size !== all.length) {
    errors.push(`${policy.id}: a dimension cannot be both required and optional`);
  }
  if (policy.requiredDimensions.length === 0) {
    errors.push(`${policy.id}: at least one required dimension is needed`);
  }
  for (const dimension of all) {
    if (!Object.values(RATE_LIMIT_DIMENSION).includes(dimension)) {
      errors.push(`${policy.id}: unknown dimension ${String(dimension)}`);
    }
    const limit = policy.dimensionLimits?.[dimension];
    if (limit) {
      if (!finitePositive(limit.capacityTokens)) {
        errors.push(`${policy.id}/${dimension}: capacityTokens must be positive`);
      }
      if (!finitePositive(limit.refillPerSecond)) {
        errors.push(`${policy.id}/${dimension}: refillPerSecond must be positive`);
      }
      if (
        finitePositive(limit.capacityTokens) &&
        finitePositive(policy.costPerAcquisition) &&
        policy.costPerAcquisition > limit.capacityTokens
      ) {
        errors.push(`${policy.id}/${dimension}: cost cannot exceed dimension capacity`);
      }
    }
  }
  for (const dimension of Object.keys(policy.dimensionLimits ?? {})) {
    if (!all.includes(dimension as RateLimitDimension)) {
      errors.push(`${policy.id}: dimension limit for unused dimension ${dimension}`);
    }
  }
  // Los enteros en mili-tokens deben ser exactos: rechazamos valores que
  // excedan la precisión representable o desborden un int de PostgreSQL.
  for (const [name, value] of [
    ['capacityTokens', policy.capacityTokens],
    ['refillPerSecond', policy.refillPerSecond],
    ['costPerAcquisition', policy.costPerAcquisition],
  ] as const) {
    const milli = Math.round(value * TOKEN_SCALE);
    if (!Number.isSafeInteger(milli) || milli > 2_000_000_000) {
      errors.push(`${policy.id}: ${name} overflows milli-token representation`);
    }
  }
  return errors;
}

/** Convierte tokens (posiblemente fraccionarios) a mili-tokens enteros. */
export function toMilliTokens(tokens: number): number {
  return Math.round(tokens * TOKEN_SCALE);
}

/**
 * Segundos hasta que un bucket con `deficitMilli` de déficit vuelva a admitir
 * una adquisición. Nunca negativo; mínimo 1 segundo cuando hay déficit.
 */
export function retryAfterSeconds(deficitMilli: number, refillMilliPerSecond: number): number {
  if (deficitMilli <= 0) return 0;
  if (!Number.isFinite(refillMilliPerSecond) || refillMilliPerSecond <= 0) {
    throw new RateLimitConfigurationError('refill rate must be positive to compute retry-after');
  }
  return Math.max(1, Math.ceil(deficitMilli / refillMilliPerSecond));
}

/**
 * Tokens disponibles en un instante dado, con las mismas reglas que la
 * sentencia SQL: recarga no negativa, acotada a la capacidad, aritmética
 * entera en mili-tokens.
 */
export function availableMilliTokens(input: {
  storedMilli: number;
  updatedAtMs: number;
  nowMs: number;
  capacityMilli: number;
  refillMilliPerSecond: number;
}): number {
  const elapsedMs = Math.max(0, input.nowMs - input.updatedAtMs);
  const refill = Math.floor((elapsedMs * input.refillMilliPerSecond) / 1000);
  return Math.min(input.capacityMilli, Math.max(0, input.storedMilli) + Math.max(0, refill));
}
