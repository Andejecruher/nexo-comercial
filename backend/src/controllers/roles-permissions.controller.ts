import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { AuditService } from '../services/audit.service';
import {
  CreateRoleSchema,
  CreatePermissionSchema,
  PermissionIdParamSchema,
  PermissionQuerySchema,
  PermissionStatusSchema,
  ReplacePermissionsSchema,
  RoleIdParamSchema,
  RolePermissionParamSchema,
  RoleQuerySchema,
  RolesPermissionsService,
  UpdateRoleSchema,
  UpdatePermissionSchema,
  type RolePermissionContext,
} from '../services/roles-permissions.service';
import { AppError } from '../utils/app-error';

function handle(error: unknown, next: NextFunction): void {
  if (error instanceof ZodError) {
    next(AppError.badRequest(`Datos inválidos: ${error.issues[0]?.message ?? 'payload inválido'}`));
    return;
  }
  next(error);
}

export class RolesPermissionsController {
  constructor(
    private readonly service: RolesPermissionsService,
    private readonly audit: AuditService,
  ) {}

  private buildCtx(req: Request): RolePermissionContext {
    return {
      isPlatformAdmin: req.user?.isPlatformAdmin === true,
      currentTenantId: req.tenantId ?? null,
    };
  }

  listPermissions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ctx = this.buildCtx(req);
      res.json(await this.service.listPermissions(PermissionQuerySchema.parse(req.query), ctx));
    } catch (e) {
      handle(e, next);
    }
  };
  listAssignablePermissions = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const ctx = this.buildCtx(req);
      res.json({ permissions: await this.service.listAssignablePermissions(ctx) });
    } catch (e) {
      next(e);
    }
  };
  getPermission = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = PermissionIdParamSchema.parse(req.params);
      res.json({ permission: await this.service.getPermission(id) });
    } catch (e) {
      handle(e, next);
    }
  };
  createPermission = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = CreatePermissionSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const permission = await this.service.createPermission(data, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'permission.create',
        targetType: 'Permission',
        targetId: permission.id,
        metadata: data,
      });
      res.status(201).json({ permission });
    } catch (e) {
      handle(e, next);
    }
  };
  updatePermission = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = PermissionIdParamSchema.parse(req.params);
      const data = UpdatePermissionSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const before = await this.service.getPermission(id);
      const permission = await this.service.updatePermission(id, data, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'permission.update',
        targetType: 'Permission',
        targetId: id,
        metadata: { before, changes: data },
      });
      res.json({ permission });
    } catch (e) {
      handle(e, next);
    }
  };
  setPermissionStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = PermissionIdParamSchema.parse(req.params);
      const { isActive } = PermissionStatusSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const permission = await this.service.setPermissionStatus(id, isActive, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: isActive ? 'permission.activate' : 'permission.deactivate',
        targetType: 'Permission',
        targetId: id,
        metadata: { affectedRoles: permission.affectedRoles },
      });
      res.json({ permission });
    } catch (e) {
      handle(e, next);
    }
  };
  listPermissionRoles = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = PermissionIdParamSchema.parse(req.params);
      res.json({ roles: await this.service.listPermissionRoles(id) });
    } catch (e) {
      handle(e, next);
    }
  };
  listRoles = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ctx = this.buildCtx(req);
      const opts = RoleQuerySchema.parse(req.query);
      res.json({ roles: await this.service.listRoles(ctx, opts) });
    } catch (e) {
      handle(e, next);
    }
  };
  getRole = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = RoleIdParamSchema.parse(req.params);
      const ctx = this.buildCtx(req);
      res.json({ role: await this.service.getRole(id, ctx) });
    } catch (e) {
      handle(e, next);
    }
  };
  createRole = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = CreateRoleSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const role = await this.service.createRole(data, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.create',
        targetType: 'Role',
        targetId: role.id,
        metadata: data,
      });
      res.status(201).json({ role });
    } catch (e) {
      handle(e, next);
    }
  };
  updateRole = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = RoleIdParamSchema.parse(req.params);
      const data = UpdateRoleSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const role = await this.service.updateRole(id, data, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.update',
        targetType: 'Role',
        targetId: id,
        metadata: data,
      });
      res.json({ role });
    } catch (e) {
      handle(e, next);
    }
  };
  deleteRole = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id } = RoleIdParamSchema.parse(req.params);
      const ctx = this.buildCtx(req);
      await this.service.deleteRole(id, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.delete',
        targetType: 'Role',
        targetId: id,
      });
      res.status(204).send();
    } catch (e) {
      handle(e, next);
    }
  };
  replaceRolePermissions = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { id } = RoleIdParamSchema.parse(req.params);
      const { permissionIds } = ReplacePermissionsSchema.parse(req.body);
      const ctx = this.buildCtx(req);
      const role = await this.service.replacePermissions(id, permissionIds, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.permissions.replace',
        targetType: 'Role',
        targetId: id,
        metadata: { permissionIds },
      });
      res.json({ role });
    } catch (e) {
      handle(e, next);
    }
  };
  addRolePermission = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, permissionId } = RolePermissionParamSchema.parse(req.params);
      const ctx = this.buildCtx(req);
      const role = await this.service.addPermission(id, permissionId, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.permission.add',
        targetType: 'Role',
        targetId: id,
        metadata: { permissionId },
      });
      res.json({ role });
    } catch (e) {
      handle(e, next);
    }
  };
  removeRolePermission = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, permissionId } = RolePermissionParamSchema.parse(req.params);
      const ctx = this.buildCtx(req);
      const role = await this.service.removePermission(id, permissionId, ctx);
      await this.audit.logFromRequest(req, {
        actorId: req.user?.id,
        action: 'role.permission.remove',
        targetType: 'Role',
        targetId: id,
        metadata: { permissionId },
      });
      res.json({ role });
    } catch (e) {
      handle(e, next);
    }
  };
}
