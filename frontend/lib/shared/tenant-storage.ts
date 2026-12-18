/**
 * Active tenant persistence and tenant-related browser events.
 *
 * The stored record keeps the tenant together with the user it belongs to, so
 * two accounts sharing a browser never inherit each other's workspace.
 */

export const ACTIVE_TENANT_STORAGE_KEY = 'vc_active_tenant';
export const TENANT_ERROR_EVENT = 'vc:tenant-error';

export interface ActiveTenantRecord {
  userId: string;
  tenantId: string;
}

export interface TenantErrorDetail {
  code: string;
  message: string;
  status: number;
}

function storage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.localStorage;
}

/** Reads the persisted workspace, tolerating corrupted or legacy values. */
export function readActiveTenant(): ActiveTenantRecord | undefined {
  const raw = storage()?.getItem(ACTIVE_TENANT_STORAGE_KEY);
  if (!raw) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (typeof value !== 'object' || value === null) return undefined;
  if (!('userId' in value) || !('tenantId' in value)) return undefined;

  const { userId, tenantId } = value;
  if (typeof userId !== 'string' || typeof tenantId !== 'string') return undefined;

  return { userId, tenantId };
}

/** Active tenant for this user, or undefined when nothing valid is stored. */
export function resolveActiveTenantId(userId: string | undefined): string | undefined {
  if (!userId) return undefined;
  const record = readActiveTenant();
  return record?.userId === userId ? record.tenantId : undefined;
}

export function setActiveTenantId(userId: string, tenantId: string): void {
  const record: ActiveTenantRecord = { userId, tenantId };
  storage()?.setItem(ACTIVE_TENANT_STORAGE_KEY, JSON.stringify(record));
}

export function clearActiveTenant(): void {
  storage()?.removeItem(ACTIVE_TENANT_STORAGE_KEY);
}

/** Notifies the API client's tenant failures to whichever provider is mounted. */
export function dispatchTenantError(detail: TenantErrorDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<TenantErrorDetail>(TENANT_ERROR_EVENT, { detail }));
}
