import { hashJson } from './quotation.canonical';

/**
 * Phase 2.8E.5 - synthetic reference quotation schema.
 *
 * This is a TEST reference schema, not the real multicotizador contract. It
 * follows the versioned-schema pattern of structured extraction: id, version
 * and digest are pinned when a case is admitted and every readiness decision
 * revalidates them.
 */

export const QUOTATION_TYPE_VEHICLE = 'vehicle';
export const QUOTATION_SCHEMA_ID = 'vehicle-quotation';
export const QUOTATION_SCHEMA_VERSION = 1;

export const QUOTATION_ADAPTER_ID = 'fake-multiquoter';
export const QUOTATION_ADAPTER_VERSION = 'fake-1';

export const QUOTATION_LIMITS = {
  maxActiveCasesPerTenant: 500,
  maxDocumentsPerCase: 10,
  maxFieldsPerCase: 64,
  maxInputSnapshotBytes: 32 * 1024,
  maxAdapterOutputBytes: 32 * 1024,
  requestDeadlineSeconds: 300,
  requestLeaseSeconds: 120,
  requestMaxAttempts: 3,
  tenantConcurrency: 2,
} as const;

export type QuotationFieldType = 'string' | 'integer' | 'money' | 'boolean' | 'enum';

export interface QuotationFieldDefinition {
  name: string;
  type: QuotationFieldType;
  /** Required by the reference schema. Absence is never coerced to false. */
  required: boolean;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
  pattern?: string;
  /** Whether this value is personal data in the reference flow. */
  personalData?: boolean;
}

/**
 * Vehicle quotation reference fields. `invoiceValue`, `privateUse`,
 * `adaptations`, `specialEquipment` and `armored` are optional at schema level
 * on purpose: commercial rules decide when they become mandatory. A missing
 * boolean is never read as `false`.
 */
export const VEHICLE_QUOTATION_FIELDS: readonly QuotationFieldDefinition[] = Object.freeze([
  { name: 'make', type: 'string', required: true },
  { name: 'model', type: 'string', required: true },
  { name: 'version', type: 'string', required: false },
  { name: 'year', type: 'integer', required: true, min: 1980, max: 2100 },
  { name: 'invoiceValue', type: 'money', required: false, min: 0, max: 1_000_000_000 },
  { name: 'postalCode', type: 'string', required: true, pattern: '^[0-9]{5}$' },
  { name: 'state', type: 'string', required: true },
  { name: 'municipality', type: 'string', required: true },
  {
    name: 'personType',
    type: 'enum',
    required: true,
    enumValues: ['individual', 'company'],
  },
  { name: 'driverName', type: 'string', required: true, personalData: true },
  { name: 'driverLicense', type: 'string', required: true, personalData: true },
  { name: 'privateUse', type: 'boolean', required: false },
  { name: 'adaptations', type: 'boolean', required: false },
  { name: 'specialEquipment', type: 'boolean', required: false },
  { name: 'armored', type: 'boolean', required: false },
]);

export const VEHICLE_QUOTATION_SCHEMA = Object.freeze({
  schemaId: QUOTATION_SCHEMA_ID,
  version: QUOTATION_SCHEMA_VERSION,
  quotationType: QUOTATION_TYPE_VEHICLE,
  fields: VEHICLE_QUOTATION_FIELDS,
});

export const QUOTATION_SCHEMA_DIGEST = hashJson(VEHICLE_QUOTATION_SCHEMA);

export function findQuotationField(name: string): QuotationFieldDefinition | undefined {
  return VEHICLE_QUOTATION_FIELDS.find((field) => field.name === name);
}

// ── Case state machine ──────────────────────────────────────────────────────

export const QUOTATION_CASE_STATUSES = [
  'draft',
  'collecting_information',
  'review_required',
  'ready_for_quotation',
  'quoting',
  'quoted',
  'completed',
  'cancelled',
  'blocked',
] as const;

export type QuotationCaseStatus = (typeof QUOTATION_CASE_STATUSES)[number];

/** Closed transition table. The database trigger enforces the same edges. */
export const QUOTATION_CASE_TRANSITIONS: Readonly<
  Record<QuotationCaseStatus, readonly QuotationCaseStatus[]>
> = Object.freeze({
  draft: ['collecting_information', 'review_required', 'blocked', 'cancelled'],
  collecting_information: ['review_required', 'ready_for_quotation', 'blocked', 'cancelled'],
  review_required: ['collecting_information', 'ready_for_quotation', 'blocked', 'cancelled'],
  ready_for_quotation: ['quoting', 'review_required', 'collecting_information', 'blocked', 'cancelled'],
  quoting: ['quoted', 'review_required', 'blocked', 'cancelled'],
  quoted: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  blocked: ['collecting_information', 'review_required', 'cancelled'],
});

export const QUOTATION_TERMINAL_STATUSES: readonly QuotationCaseStatus[] = Object.freeze([
  'completed',
  'cancelled',
]);

export function canTransition(
  from: QuotationCaseStatus,
  to: QuotationCaseStatus,
): boolean {
  return QUOTATION_CASE_TRANSITIONS[from].includes(to);
}

export function isTerminalStatus(status: QuotationCaseStatus): boolean {
  return QUOTATION_TERMINAL_STATUSES.includes(status);
}

// ── Request status ─────────────────────────────────────────────────────────

export const QUOTATION_REQUEST_TERMINAL_STATUSES = [
  'quoted',
  'rejected',
  'uncertain',
  'failed',
  'timed_out',
  'cancelled',
] as const;

export type QuotationRequestStatus =
  | 'pending'
  | 'running'
  | (typeof QUOTATION_REQUEST_TERMINAL_STATUSES)[number];

export function isRequestTerminal(status: string): boolean {
  return (QUOTATION_REQUEST_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/**
 * Synthetic commercial rule catalogue. Versioned and explicit: it has no
 * hardcoded current year and receives an evaluation date from the caller.
 */
export const QUOTATION_RULESET_ID = 'vehicle-quotation-rules';
export const QUOTATION_RULESET_VERSION = 2;
export const QUOTATION_RULESET = Object.freeze({
  /** Invoice value becomes mandatory at or above this vehicle age. */
  invoiceValueRequiredAgeYears: 10,
  /** Invoice value is always mandatory for these declared configurations. */
  invoiceValueRequiredWhen: ['armored', 'specialEquipment', 'adaptations'] as const,
  postalCodePattern: '^[0-9]{5}$',
  /**
   * A value the customer must confirm before a quote is requested. Extraction
   * can supply it, but never confirms it.
   */
  customerConfirmationFields: ['invoiceValue'] as const,
});
