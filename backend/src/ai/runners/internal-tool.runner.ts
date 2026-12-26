import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
/**
 * InternalToolRunner — dispatcher de tools internas del AI.
 *
 * Delega en tools individuales registradas en el mapa `toolMap`.
 * Cada tool implementa el contrato: execute(input: unknown): Promise<unknown>.
 *
 * FSM V2 única versión activa:
 *  - assignDepartment → DEPARTMENT_ROUTING
 *  - escalateToHuman  → ESCALATED
 *
 * Para agregar una nueva tool:
 *  1. Crear el archivo en `ai/tools/`.
 *  2. Instanciarla e inyectarla en el constructor.
 *  3. Registrarla en `toolMap` con su `key`.
 */
import { DepartmentRepository } from '../../repositories';
import { DepartmentsService } from '../../services/departments.service';
import { CatalogRepository } from '../../repositories/catalog.repository';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { ConversationRepository } from '../../repositories/conversation.repository';
import { GeoRepository } from '../../repositories/geo.repository';
import { KnowledgeRepository } from '../../repositories/knowledge.repository';
import { LeadRepository } from '../../repositories/lead.repository';
import { MessageRepository } from '../../repositories/message.repository';
import { AuditService } from '../../services/audit.service';
import { OutboxProcessorService } from '../../services/events/outbox-processor.service';
import { PrismaService } from '../../services/prisma.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { AssignDepartmentV2Tool } from '../tools/assign-department-v2.tool';
import { CloseTicketTool } from '../tools/close-ticket.tool';
import { ConfirmContactRegistrationTool } from '../tools/confirm-contact-registration.tool';
import { CreateLeadTool } from '../tools/create-lead.tool';
import { UpsertContactProfileTool } from '../tools/upsert-contact-profile.tool';
import { EscalateToHumanTool } from '../tools/escalate-to-human.tool';
import { SearchCatalogTool } from '../tools/search-catalog.tool';
import { SearchKnowledgeBaseTool } from '../tools/search-knowledge-base.tool';
import { TagContactTool } from '../tools/tag-contact.tool';
import { ValidateNeighborhoodTool } from '../tools/validate-neighborhood.tool';
import { requireToolExecutionContext, ToolExecutionContext } from '../core/tool-execution-context';

interface InternalToolDeps {
  citizenRepo: CitizenRepository;
  conversationRepo: ConversationRepository;
  messageRepo: MessageRepository;
  outboxProcessor: OutboxProcessorService;
  prisma: PrismaService;
  auditService: AuditService;
  /** TicketService — opcional para compatibilidad con tests legacy sin tickets */
  ticketService?: TicketService;
  realtimeNotifier?: RealtimeNotifier;
}

interface InternalTool {
  execute(input: unknown, context: ToolExecutionContext): Promise<unknown>;
}

export class InternalToolRunner {
  private readonly toolMap: Map<string, InternalTool>;

  constructor(deps: InternalToolDeps) {
    const tagContactTool = new TagContactTool(deps.prisma, deps.auditService);
    const closeTicketTool = new CloseTicketTool(deps.ticketService);
    const departmentRepo = new DepartmentRepository(deps.prisma);
    const departmentsService = new DepartmentsService(departmentRepo);
    const departmentHoursSource = {
      findHoursBySlug: (slug: string) => departmentRepo.findHoursBySlug(slug),
      listActiveForResolution: () => departmentRepo.listActiveForResolution(),
      findTenantTimezone: () => departmentRepo.findTenantTimezone(),
      availability: (slug: string, at: string) => departmentsService.availability(slug, at),
    };
    const geoRepo = new GeoRepository(deps.prisma);
    const validateNeighborhoodTool = new ValidateNeighborhoodTool(geoRepo);
    const upsertContactProfileTool = new UpsertContactProfileTool(deps.citizenRepo, geoRepo);
    const confirmContactRegistrationTool = new ConfirmContactRegistrationTool(
      deps.citizenRepo,
      deps.ticketService,
    );

    const knowledgeRepo = new KnowledgeRepository(deps.prisma);
    const catalogRepo = new CatalogRepository(deps.prisma);
    const leadRepo = new LeadRepository(deps.prisma);
    const searchKnowledgeBaseTool = new SearchKnowledgeBaseTool(knowledgeRepo);
    const searchCatalogTool = new SearchCatalogTool(catalogRepo);
    const createLeadTool = new CreateLeadTool(leadRepo, catalogRepo, departmentRepo);

    const assignDepartmentV2Tool = new AssignDepartmentV2Tool(deps.ticketService, departmentHoursSource);

    const escalateToHumanTool = new EscalateToHumanTool(deps.prisma, deps.ticketService);

    const baseTools: [string, InternalTool][] = [
      [upsertContactProfileTool.key, upsertContactProfileTool],
      [validateNeighborhoodTool.key, validateNeighborhoodTool],
      [confirmContactRegistrationTool.key, confirmContactRegistrationTool],
      [tagContactTool.key, tagContactTool],
      [closeTicketTool.key, closeTicketTool],
      [searchKnowledgeBaseTool.key, searchKnowledgeBaseTool],
      [searchCatalogTool.key, searchCatalogTool],
      [createLeadTool.key, createLeadTool],
    ];

    const v2Tools: [string, InternalTool][] = [
      [assignDepartmentV2Tool.key, assignDepartmentV2Tool],
      [escalateToHumanTool.key, escalateToHumanTool],
    ];

    this.toolMap = new Map<string, InternalTool>([...baseTools, ...v2Tools]);
  }

  async execute(
    toolKey: string,
    input: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<Record<string, unknown>> {
    const session = requireToolExecutionContext(context);
    // Delegación a tools registradas
    const tool = this.toolMap.get(toolKey);
    if (tool) {
      // No merge con input: incluso claves de identidad inesperadas quedan fuera del contexto.
      const result = await tool.execute(input, session);
      return result as Record<string, unknown>;
    }

    throw new Error(`Unknown internal tool key: ${toolKey}`);
  }
}
