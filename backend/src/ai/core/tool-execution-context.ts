import { requireTenantId, TenantSecurityError } from '../../database/tenant-context';

/** Identidad de sesión resuelta por el servidor; nunca forma parte del input del modelo. */
export interface ToolExecutionContext {
  tenantId: string;
  conversationId: string;
  citizenId?: string;
  phone: string;
  correlationId?: string;
  /** Tópico de IA resuelto por el orquestador; opcional y nunca aceptado del modelo. */
  topicId?: string;
  /** Solo un llamador interno autorizado puede establecer este perfil; el canal público usa customer. */
  commerceProfile?: 'customer' | 'admin';
  commerceActorId?: string;
}

export function requireToolExecutionContext(
  context: ToolExecutionContext | undefined,
): ToolExecutionContext {
  const tenantId = requireTenantId();
  if (!context || !context.conversationId?.trim() || !context.phone?.trim()) {
    throw new TenantSecurityError('Tool session context is required', 'TENANT_CONTEXT_MISSING');
  }
  if (context.tenantId !== tenantId) {
    throw new TenantSecurityError('Tool session tenant mismatch', 'TENANT_CONTEXT_CONFLICT');
  }
  return context;
}
