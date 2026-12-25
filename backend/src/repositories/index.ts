/**
 * Canonical repository exports.
 */
export { AdminAiRepository } from './admin-ai.repository';
export { AnalyticsRepository } from './analytics.repository';
export { AuthorizationRepository } from './authorization.repository';
export { AttendanceRepository } from './attendance.repository';
export type { RegistrationRecord } from './attendance.repository';
export { AuditRepository } from './audit.repository';
export { CitizenRepository } from './citizen.repository';
export type {
  CitizenProfileRecord,
  CitizenRecord,
  CitizenTagWithTag,
  LastConversationRecord,
  ParticipationRecord,
} from './citizen.repository';
export { CatalogRepository } from './catalog.repository';
export type { CatalogSearchItem, CatalogSearchParams, CatalogSearchResult } from './catalog.repository';
export { ConversationRepository } from './conversation.repository';
export type { ConversationContext } from './conversation.repository';
export { DepartmentRepository } from './department.repository';
export type { DepartmentRecord, DepartmentTx } from './department.repository';
export { EventRepository } from './event.repository';
export type { EventRecord, PublicEventRow } from './event.repository';
export { KnowledgeRepository } from './knowledge.repository';
export type { KnowledgeCategory, KnowledgeSearchHit, KnowledgeSearchParams } from './knowledge.repository';
export { LeadRepository } from './lead.repository';
export type { LeadCreateInput, LeadIntentType, LeadRecord, LeadUpdateInput } from './lead.repository';
export { MessageRepository } from './message.repository';
export type { CreateMessageInput, MessageWithStatuses } from './message.repository';
export { NewsletterRepository } from './newsletter.repository';
export { OutboxMessageRepository } from './outbox-message.repository';
export { SystemRepository } from './system.repository';
export { TagRepository } from './tag.repository';
export type { TagRecord } from './tag.repository';
export { TaggingRepository } from './tagging.repository';
export { TicketRepository } from './ticket.repository';
export { TenantBrandingRepository } from './tenant-branding.repository';
export type { TenantBrandingRecord } from './tenant-branding.repository';
export { TenantRepository } from './tenant.repository';
export type { TenantTx, TenantWithBranding } from './tenant.repository';
export { UserNotificationPreferencesRepository } from './user-notification-preferences.repository';
export { UserRepository } from './user.repository';
export type {
  CreateUserWithRolesInput,
  UpdateUserFieldsInput,
  UserWithRoles,
} from './user.repository';
