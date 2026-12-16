import type { TenantOperation } from '../../ai/adapters/tenant-domain.adapter';

/**
 * Phase 2.8D.3D - one permission table for every consumer of a tenant domain
 * operation: AI tool calls, workflow `domain_tool` steps and any future
 * surface. Recognizing an operation never grants it.
 */
export const TENANT_OPERATION_PERMISSIONS: Readonly<
  Record<TenantOperation, readonly string[]>
> = {
  createCitizen: ['tenant.crm.write'],
  updateCitizenProfile: ['tenant.crm.write'],
  confirmCitizenRegistration: ['tenant.crm.write'],
  tagCitizen: ['tenant.crm.write'],
  validateNeighborhood: ['tenant.crm.read'],
  closeTicket: ['tenant.tickets.manage'],
  closeConversation: ['tenant.tickets.manage', 'tenant.conversations.manage'],
  assignDepartment: ['tenant.tickets.manage', 'tenant.conversations.manage'],
  escalateToHuman: ['tenant.tickets.manage', 'tenant.conversations.manage'],
  readQuotationCase: ['tenant.messaging.read'],
  updateQuotationCaseField: ['tenant.ai.execution'],
  requestSimulatedQuotation: ['tenant.ai.execution'],
};
