/** Persist object names, never bucket URIs or temporary access URLs. */

export const TENANT_STORAGE_SECTIONS = ['conversations', 'campanas', 'exports', 'branding'] as const;
export type TenantStorageSection = (typeof TENANT_STORAGE_SECTIONS)[number];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertObjectPath(path: string): string {
  if (
    !path ||
    Buffer.byteLength(path, 'utf8') > 1024 ||
    /[\\?#:]/.test(path) ||
    Array.from(path).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('GCS_OBJECT_NAME_INVALID');
  return path;
}

export function assertTenantId(tenantId: string): string {
  if (!UUID_PATTERN.test(tenantId)) throw new Error('TENANT_ID_INVALID');
  return tenantId;
}

/** Strips a leading `gs://<bucket>/` URI prefix, returning the bare object name. */
export function stripBucketUri(path: string): string {
  if (!path.startsWith('gs://')) return path;
  const rest = path.slice('gs://'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) throw new Error('TENANT_STORAGE_KEY_REJECTED');
  return rest.slice(slash + 1);
}

function assertSegment(segment: string): string {
  if (!segment || segment.includes('/')) throw new Error('TENANT_STORAGE_KEY_REJECTED');
  try {
    return assertObjectPath(segment);
  } catch {
    throw new Error('TENANT_STORAGE_KEY_REJECTED');
  }
}

/**
 * Builds `<tenantId>/<section>/<segments...>`. The tenant id is mandatory and
 * must be a UUID; every segment is validated (no traversal, no empty parts).
 */
export function buildTenantObjectPath(
  tenantId: string,
  section: TenantStorageSection,
  ...segments: string[]
): string {
  assertTenantId(tenantId);
  if (!(TENANT_STORAGE_SECTIONS as readonly string[]).includes(section) || segments.length === 0)
    throw new Error('TENANT_STORAGE_KEY_REJECTED');
  return assertObjectPath([tenantId, section, ...segments.map(assertSegment)].join('/'));
}

export function tenantIdOfKey(path: string): string | null {
  let name: string;
  try {
    name = stripBucketUri(path);
  } catch {
    return null;
  }
  const first = name.split('/')[0] ?? '';
  return UUID_PATTERN.test(first) ? first : null;
}

export function isTenantPrefixedKey(path: string): boolean {
  return tenantIdOfKey(path) !== null;
}

/**
 * Validates that `path` belongs to `expectedTenantId` (and optionally to a
 * storage section) and returns the bare object name without any `gs://` prefix.
 * Comparison is case-insensitive on the tenant segment only via UUID equality
 * after lower-casing both sides.
 */
export function assertTenantObjectPath(
  expectedTenantId: string,
  path: string,
  section?: TenantStorageSection,
): string {
  assertTenantId(expectedTenantId);
  let name: string;
  try {
    name = assertObjectPath(stripBucketUri(path));
  } catch {
    throw new Error('TENANT_STORAGE_KEY_REJECTED');
  }
  const parts = name.split('/');
  const [tenantId, keySection] = parts;
  if (
    !tenantId ||
    tenantId.toLowerCase() !== expectedTenantId.toLowerCase() ||
    parts.length < 3 ||
    (section !== undefined && keySection !== section)
  )
    throw new Error('TENANT_STORAGE_KEY_REJECTED');
  return name;
}

export function publicObjectUrl(bucket: string, objectPath: string): string {
  const encodedPath = assertObjectPath(objectPath)
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `https://storage.googleapis.com/${bucket}/${encodedPath}`;
}

export function isGcsMediaKey(key: string): boolean {
  let name: string;
  try {
    name = stripBucketUri(key);
  } catch {
    return false;
  }
  return /^[^/]+\/conversations\/[^/]+\/[^/]+\/[^/]+$/.test(name);
}
