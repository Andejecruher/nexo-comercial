import type { NextFunction, Request, Response } from 'express';
import { ZodError, z } from 'zod';
import type { AuditService } from '../services/audit.service';
import {
  CitizenBulkTagSchema,
  CitizenIdParamSchema,
  CitizenListFiltersSchema,
  CreateCitizenSchema,
  UpdateCitizenSchema,
  type CitizensService,
} from '../services/citizens.service';
import type { TicketService } from '../services/tickets/ticket.service';
import type { Ticket } from '../services/tickets/ticket.types';
import { AppError } from '../utils/app-error';

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toCitizenTicketDto(ticket: Ticket) {
  return {
    id: ticket.id,
    folio: ticket.folio,
    conversationId: ticket.conversationId,
    status: ticket.status,
    title: ticket.title ?? null,
    departmentSlug: ticket.departmentSlug ?? null,
    createdAt: toIso(ticket.createdAt),
    updatedAt: toIso(ticket.updatedAt),
  };
}

export class CitizensController {
  constructor(
    private readonly citizensService: CitizensService,
    private readonly audit: AuditService,
    private readonly ticketService: TicketService,
  ) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if ('neighborhoodId' in req.query) {
        throw AppError.badRequest('Usa asentamientoId o codigoPostal para filtrar por ubicación');
      }
      const filters = CitizenListFiltersSchema.parse(req.query);
      const result = await this.citizensService.list({
        cursor: req.pagination.cursor,
        limit: req.pagination.limit,
        filters,
      });

      res.json({ citizens: result.items, meta: result.meta });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = CreateCitizenSchema.parse(req.body);
      const citizen = await this.citizensService.create(data);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.create',
        targetType: 'Citizen',
        targetId: citizen.id,
        metadata: { phone: citizen.phone, name: citizen.name },
      });

      res.status(201).json({ citizen });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = CitizenIdParamSchema.parse(req.params);
      const citizen = await this.citizensService.getById(id);
      res.json({ citizen });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = CitizenIdParamSchema.parse(req.params);
      const data = UpdateCitizenSchema.parse(req.body);
      const citizen = await this.citizensService.update(id, data);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.update',
        targetType: 'Citizen',
        targetId: id,
        metadata: data,
      });

      res.json({ citizen });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  remove = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = CitizenIdParamSchema.parse(req.params);
      const citizen = await this.citizensService.deleteCitizen(id);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.delete',
        targetType: 'Citizen',
        targetId: id,
        metadata: { phone: citizen.phone },
      });

      res.json({ message: 'Ciudadano eliminado correctamente', citizen });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  assignTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, tagId } = z
        .object({ id: z.string().uuid(), tagId: z.string().uuid() })
        .parse(req.params);
      const created = await this.citizensService.assignTag(id, tagId, req.user?.id);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.tag.assign',
        targetType: 'Citizen',
        targetId: id,
        metadata: { tagId },
      });

      res.status(201).json({ assigned: created });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  removeTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, tagId } = z
        .object({ id: z.string().uuid(), tagId: z.string().uuid() })
        .parse(req.params);
      const removed = await this.citizensService.removeTag(id, tagId);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.tag.remove',
        targetType: 'Citizen',
        targetId: id,
        metadata: { tagId },
      });

      res.json({ removed });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  bulkTagAssignment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const payload = CitizenBulkTagSchema.parse(req.body);
      const result = await this.citizensService.bulkTagAssignmentPartial(payload, req.user?.id);

      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'citizen.tag.assign',
        targetType: 'Citizen',
        targetId: undefined,
        metadata: {
          operation: payload.operation,
          citizens: payload.citizenIds.length,
          tags: payload.tagIds.length,
          updated: result.updated,
          skipped: result.skipped,
        },
      });

      res.json(result);
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  profile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = CitizenIdParamSchema.parse(req.params);
      const profile = await this.citizensService.getProfile(id);
      res.json(profile);
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };

  recentTickets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = CitizenIdParamSchema.parse(req.params);
      await this.citizensService.getById(id);
      const tickets = await this.ticketService.listRecentByCitizen(id, 5);
      res.json({ tickets: tickets.map(toCitizenTicketDto) });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({ error: 'Datos inválidos', details: err.issues });
        return;
      }
      next(err);
    }
  };
}
