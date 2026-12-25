import { getCurrentTenantId } from '../../database/tenant-context';
import { AppError } from '../../utils/app-error';
import type { AIToolDefinition } from '../core/types';

export function assertToolOwnership(tool: AIToolDefinition): void {
  const tenantId = getCurrentTenantId();
  const visible =
    tool.kind === 'internal'
      ? tool.tenantId == null
      : tenantId !== undefined && tool.tenantId === tenantId;
  if (!visible) {
    throw new AppError(
      'AI tool is not available for the active tenant',
      403,
      'TENANT_ACCESS_DENIED',
    );
  }
}
