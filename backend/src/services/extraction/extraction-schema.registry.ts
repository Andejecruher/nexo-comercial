/**
 * Synthetic reference catalog and schema registry for Phase 2.8E.4.
 *
 * The vehicle quotation schema is a TEST REFERENCE, not the definitive
 * multicotizador contract. Categories and catalogs are initial synthetic
 * values; final commercial fields require product approval and real
 * requirements. No external quotation service is called.
 */

import {
  canonicalJson,
  pinExtractionSchema,
  sha256Hex,
  validateExtractionSchema,
  type ExtractionCatalog,
  type ExtractionCatalogEntry,
  type ExtractionSchemaDefinition,
  type PinnedExtractionSchema,
} from './extraction-schema.contract';

function catalog(
  id: string,
  version: number,
  entries: readonly ExtractionCatalogEntry[],
): ExtractionCatalog {
  return Object.freeze({
    id,
    version,
    entries: Object.freeze([...entries]),
    digest: sha256Hex(canonicalJson({ id, version, entries })),
  });
}

const simple = (values: readonly string[]): ExtractionCatalogEntry[] =>
  values.map((value) => ({ value }));

export const EXTRACTION_CATALOGS: ReadonlyMap<string, ExtractionCatalog> = new Map(
  [
    catalog('vehicle_brands', 1, simple(['Honda', 'Toyota', 'Nissan', 'Volkswagen'])),
    catalog('vehicle_states', 1, simple(['CDMX', 'Jalisco', 'Nuevo Leon'])),
    catalog('vehicle_municipalities', 1, [
      { value: 'Benito Juarez', parent: 'CDMX' },
      { value: 'Coyoacan', parent: 'CDMX' },
      { value: 'Guadalajara', parent: 'Jalisco' },
      { value: 'Zapopan', parent: 'Jalisco' },
      { value: 'Monterrey', parent: 'Nuevo Leon' },
      { value: 'San Pedro Garza Garcia', parent: 'Nuevo Leon' },
    ]),
    catalog('person_types', 1, simple(['fisica', 'moral'])),
    catalog('vehicle_use', 1, simple(['particular', 'comercial'])),
    catalog('document_classifications', 1, [
      'unknown',
      'vehicle_insurance_policy',
      'vehicle_invoice',
      'payment_receipt',
      'identification_document',
      'circulation_document',
    ].map((value) => ({ value }))),
  ].map((entry) => [entry.id, entry] as const),
);

/**
 * Initial document classification catalog. It is synthetic/reference only and
 * never grants authorization: a class is a label, not a permission.
 */
export const DOCUMENT_CLASSIFICATION_CATALOG_ID = 'document_classifications';

export const UNKNOWN_DOCUMENT_CLASSIFICATION = 'unknown';

function catalogRefs(ids: readonly string[]): ExtractionSchemaDefinition['catalogs'] {
  return ids.map((id) => {
    const entry = EXTRACTION_CATALOGS.get(id);
    if (!entry) throw new Error(`Unknown extraction catalog: ${id}`);
    return { id: entry.id, version: entry.version, digest: entry.digest };
  });
}

function defineSchema(
  definition: Omit<ExtractionSchemaDefinition, 'digest' | 'catalogs'> & {
    catalogIds: readonly string[];
  },
): ExtractionSchemaDefinition {
  const { catalogIds, ...rest } = definition;
  return validateExtractionSchema(
    { ...rest, catalogs: catalogRefs(catalogIds) },
    EXTRACTION_CATALOGS,
  );
}

const vehicleQuotationV1 = defineSchema({
  schemaId: 'vehicle-quotation',
  version: 1,
  documentType: 'vehicle_quotation',
  status: 'published',
  catalogIds: [
    'vehicle_brands',
    'vehicle_states',
    'vehicle_municipalities',
    'person_types',
    'vehicle_use',
  ],
  fields: [
    { name: 'brand', type: 'string', required: true, maxLength: 64, catalog: 'vehicle_brands', evidenceRequired: true },
    { name: 'model', type: 'string', required: true, maxLength: 64, evidenceRequired: true },
    { name: 'year', type: 'integer', required: true, minimum: 1990, maximum: 2100, evidenceRequired: true },
    { name: 'version', type: 'string', required: false, maxLength: 64 },
    { name: 'invoiceValue', type: 'money', required: false, minimum: 0, maximum: 10_000_000_000, requiresCustomerConfirmation: true },
    { name: 'postalCode', type: 'string', required: false, maxLength: 5, format: 'postal_code_mx' },
    { name: 'state', type: 'string', required: false, maxLength: 64, catalog: 'vehicle_states' },
    { name: 'municipality', type: 'string', required: false, maxLength: 64, catalog: 'vehicle_municipalities' },
    { name: 'personType', type: 'string', required: false, maxLength: 16, catalog: 'person_types' },
    { name: 'dateOfBirth', type: 'date', required: false, sensitive: true, requiresCustomerConfirmation: true },
    { name: 'particularUse', type: 'boolean', required: false, requiresCustomerConfirmation: true },
    { name: 'adaptations', type: 'string', required: false, maxLength: 200, requiresCustomerConfirmation: true },
    { name: 'specialEquipment', type: 'string', required: false, maxLength: 200 },
    { name: 'armored', type: 'boolean', required: false, requiresCustomerConfirmation: true },
  ],
  required: ['brand', 'model', 'year'],
  dependentRules: [
    {
      id: 'municipality_requires_state',
      kind: 'requires',
      field: 'municipality',
      otherField: 'state',
      message: 'municipality_requires_state',
    },
    {
      id: 'municipality_belongs_to_state',
      kind: 'catalog_membership',
      field: 'municipality',
      otherField: 'state',
      catalog: 'vehicle_municipalities',
      message: 'municipality_belongs_to_state',
    },
    {
      id: 'birth_date_required_for_person',
      kind: 'requires_when',
      field: 'dateOfBirth',
      otherField: 'personType',
      equals: 'fisica',
      message: 'birth_date_required_for_person',
    },
  ],
});

const vehicleQuotationV2 = defineSchema({
  schemaId: 'vehicle-quotation',
  version: 2,
  documentType: 'vehicle_quotation',
  status: 'published',
  catalogIds: [
    'vehicle_brands',
    'vehicle_states',
    'vehicle_municipalities',
    'person_types',
    'vehicle_use',
  ],
  fields: [
    { name: 'brand', type: 'string', required: true, maxLength: 64, catalog: 'vehicle_brands', evidenceRequired: true },
    { name: 'model', type: 'string', required: true, maxLength: 64, evidenceRequired: true },
    { name: 'year', type: 'integer', required: true, minimum: 1980, maximum: 2100, evidenceRequired: true },
    { name: 'version', type: 'string', required: false, maxLength: 64 },
    { name: 'vin', type: 'string', required: false, maxLength: 17, format: 'vin', evidenceRequired: true },
    { name: 'invoiceValue', type: 'money', required: false, minimum: 0, maximum: 10_000_000_000, requiresCustomerConfirmation: true },
    { name: 'postalCode', type: 'string', required: false, maxLength: 5, format: 'postal_code_mx' },
    { name: 'state', type: 'string', required: false, maxLength: 64, catalog: 'vehicle_states' },
    { name: 'municipality', type: 'string', required: false, maxLength: 64, catalog: 'vehicle_municipalities' },
    { name: 'personType', type: 'string', required: false, maxLength: 16, catalog: 'person_types' },
    { name: 'dateOfBirth', type: 'date', required: false, sensitive: true, requiresCustomerConfirmation: true },
    { name: 'customerEmail', type: 'string', required: false, maxLength: 254, format: 'email', sensitive: true },
    { name: 'particularUse', type: 'boolean', required: false, requiresCustomerConfirmation: true },
    { name: 'adaptations', type: 'string', required: false, maxLength: 200, requiresCustomerConfirmation: true },
    { name: 'specialEquipment', type: 'string', required: false, maxLength: 200 },
    { name: 'armored', type: 'boolean', required: false, requiresCustomerConfirmation: true },
  ],
  required: ['brand', 'model', 'year'],
  dependentRules: [
    {
      id: 'municipality_requires_state',
      kind: 'requires',
      field: 'municipality',
      otherField: 'state',
      message: 'municipality_requires_state',
    },
    {
      id: 'municipality_belongs_to_state',
      kind: 'catalog_membership',
      field: 'municipality',
      otherField: 'state',
      catalog: 'vehicle_municipalities',
      message: 'municipality_belongs_to_state',
    },
    {
      id: 'birth_date_required_for_person',
      kind: 'requires_when',
      field: 'dateOfBirth',
      otherField: 'personType',
      equals: 'fisica',
      message: 'birth_date_required_for_person',
    },
  ],
});

/** Published schemas. Versions are immutable once registered. */
export class ExtractionSchemaRegistry {
  private readonly schemas: ReadonlyMap<string, ExtractionSchemaDefinition>;

  constructor(schemas: readonly ExtractionSchemaDefinition[]) {
    const map = new Map<string, ExtractionSchemaDefinition>();
    for (const schema of schemas) {
      const key = `${schema.schemaId}@${schema.version}`;
      if (map.has(key)) throw new Error(`Duplicated extraction schema ${key}`);
      map.set(key, Object.freeze(schema));
    }
    this.schemas = map;
  }

  get(schemaId: string, version: number): ExtractionSchemaDefinition | null {
    return this.schemas.get(`${schemaId}@${version}`) ?? null;
  }

  /** Published schema only; draft/retired can never be requested. */
  getPublished(schemaId: string, version: number): ExtractionSchemaDefinition | null {
    const schema = this.get(schemaId, version);
    return schema?.status === 'published' ? schema : null;
  }

  latestPublished(schemaId: string): ExtractionSchemaDefinition | null {
    const versions = [...this.schemas.values()]
      .filter((schema) => schema.schemaId === schemaId && schema.status === 'published')
      .sort((left, right) => right.version - left.version);
    return versions[0] ?? null;
  }

  listPublished(): ExtractionSchemaDefinition[] {
    return [...this.schemas.values()]
      .filter((schema) => schema.status === 'published')
      .sort((left, right) =>
        left.schemaId === right.schemaId
          ? left.version - right.version
          : left.schemaId.localeCompare(right.schemaId),
      );
  }

  pin(schemaId: string, version: number): PinnedExtractionSchema | null {
    const schema = this.getPublished(schemaId, version);
    return schema ? pinExtractionSchema(schema) : null;
  }
}

export const DEFAULT_EXTRACTION_SCHEMA_REGISTRY = new ExtractionSchemaRegistry([
  vehicleQuotationV1,
  vehicleQuotationV2,
]);

export const VEHICLE_QUOTATION_V1 = vehicleQuotationV1;
export const VEHICLE_QUOTATION_V2 = vehicleQuotationV2;
