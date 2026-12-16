/**
 * Closed catalogue for Phase 2.8F.2 resource budgets.
 *
 * A unit or operation is never read from a model output, a request body or a
 * header. Call sites name one of these values, and the database validates the
 * same closed set. Adding a value requires a migration and a real consumer.
 */

export const RESOURCE_BUDGET_UNITS = [
  'input_tokens',
  'output_tokens',
  'requests',
  'quotation_requests',
  'document_pages',
] as const;

export type ResourceBudgetUnit = (typeof RESOURCE_BUDGET_UNITS)[number];

export const RESOURCE_BUDGET_OPERATIONS = [
  'ai.generate',
  'ai.tool',
  'quotation.request',
  'document.process',
  'document.ocr',
  'extraction.structured',
] as const;

export type ResourceBudgetOperation = (typeof RESOURCE_BUDGET_OPERATIONS)[number];

/**
 * Provider dimension when an operation has no external provider (local
 * document parsing, internal scheduling). It is a closed sentinel, never a
 * tenant-supplied name.
 */
export const INTERNAL_PROVIDER_ID = 'internal';

/** Mirrors the BIGINT safety bound enforced by the migration CHECKs (2^62). */
export const MAX_RESOURCE_BUDGET_QUANTITY = 4_611_686_018_427_387_904n;

export function isResourceBudgetUnit(value: unknown): value is ResourceBudgetUnit {
  return typeof value === 'string' && (RESOURCE_BUDGET_UNITS as readonly string[]).includes(value);
}

export function isResourceBudgetOperation(
  value: unknown,
): value is ResourceBudgetOperation {
  return (
    typeof value === 'string' &&
    (RESOURCE_BUDGET_OPERATIONS as readonly string[]).includes(value)
  );
}

/**
 * Quantities are integers. A fractional, negative, zero or oversized amount is
 * rejected before it reaches PostgreSQL; JavaScript `number` inputs are only
 * accepted when they are safe integers and are converted to BigInt.
 */
export function toBudgetQuantity(value: bigint | number): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError('budget quantity must be a safe integer');
    }
    value = BigInt(value);
  }
  if (value <= 0n) throw new TypeError('budget quantity must be positive');
  if (value > MAX_RESOURCE_BUDGET_QUANTITY) {
    throw new TypeError('budget quantity exceeds the supported precision');
  }
  return value;
}
