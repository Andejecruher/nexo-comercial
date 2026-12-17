import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { InventoryService } from '../services/inventory/inventory.service';
import {
  BalanceListQuerySchema,
  CategoryListQuerySchema,
  CreateMovementSchema,
  CreateProductCategorySchema,
  CreateProductSchema,
  CreateProductVariantSchema,
  CreateWarehouseLocationSchema,
  CreateWarehouseSchema,
  IdParamSchema,
  MovementListQuerySchema,
  ProductListQuerySchema,
  ReverseMovementSchema,
  UpdateProductCategorySchema,
  UpdateProductSchema,
  UpdateProductVariantSchema,
  UpdateWarehouseLocationSchema,
  UpdateWarehouseSchema,
  WarehouseListQuerySchema,
} from '../services/inventory/inventory.contract';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError, ValidationError } from '../utils/app-error';
import { ok } from '../utils/api-response';

/**
 * Tenant inventory HTTP boundary (Phase 5).
 *
 * The tenant id always comes from the resolved TenantContext; it is never
 * read from the URL, query string or body (`tenantId` in a payload is
 * rejected by the strict schemas). Authorization chain per route:
 * JWT → TenantContext → capability `inventory` (incl. commercial gate) →
 * tenant permission → this controller.
 */
export class TenantInventoryController {
  constructor(private readonly prisma: PrismaService) {}

  private service(): InventoryService {
    return new InventoryService(this.prisma);
  }

  private context(req: Request): Extract<TenantContext, { kind: 'tenant' }> {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context;
  }

  private idempotencyKey(req: Request): string | undefined {
    const header = req.header('Idempotency-Key');
    return header && header.trim().length > 0 ? header.trim() : undefined;
  }

  // ── Dashboard & alerts ────────────────────────────────────────────────────

  dashboard = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const data = await this.service().dashboard(this.context(req).tenantId);
    res.json(ok(data));
  };

  // ── Categories ────────────────────────────────────────────────────────────

  listCategories = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const query = parse(CategoryListQuerySchema, req.query);
    const { items, meta } = await this.service().listCategories(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  createCategory = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const input = parse(CreateProductCategorySchema, req.body);
    const data = await this.service().createCategory(ctx.tenantId, ctx.userId, input);
    res.status(201).json(ok(data));
  };

  updateCategory = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(UpdateProductCategorySchema, req.body);
    const data = await this.service().updateCategory(ctx.tenantId, ctx.userId, id, input);
    res.json(ok(data));
  };

  // ── Products & variants ───────────────────────────────────────────────────

  listProducts = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const query = parse(ProductListQuerySchema, req.query);
    const { items, meta } = await this.service().listProducts(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  getProduct = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { id } = parse(IdParamSchema, req.params);
    const data = await this.service().getProduct(this.context(req).tenantId, id);
    res.json(ok(data));
  };

  createProduct = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const input = parse(CreateProductSchema, req.body);
    const data = await this.service().createProduct(ctx.tenantId, ctx.userId, input);
    res.status(201).json(ok(data));
  };

  updateProduct = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(UpdateProductSchema, req.body);
    const data = await this.service().updateProduct(ctx.tenantId, ctx.userId, id, input);
    res.json(ok(data));
  };

  addVariant = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(CreateProductVariantSchema, req.body);
    const data = await this.service().addVariant(ctx.tenantId, ctx.userId, id, input);
    res.status(201).json(ok(data));
  };

  updateVariant = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(UpdateProductVariantSchema, req.body);
    const data = await this.service().updateVariant(ctx.tenantId, ctx.userId, id, input);
    res.json(ok(data));
  };

  // ── Warehouses & locations ────────────────────────────────────────────────

  listWarehouses = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const query = parse(WarehouseListQuerySchema, req.query);
    const { items, meta } = await this.service().listWarehouses(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  createWarehouse = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const input = parse(CreateWarehouseSchema, req.body);
    const data = await this.service().createWarehouse(ctx.tenantId, ctx.userId, input);
    res.status(201).json(ok(data));
  };

  updateWarehouse = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(UpdateWarehouseSchema, req.body);
    const data = await this.service().updateWarehouse(ctx.tenantId, ctx.userId, id, input);
    res.json(ok(data));
  };

  listLocations = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { id } = parse(IdParamSchema, req.params);
    const data = await this.service().listLocations(this.context(req).tenantId, id);
    res.json(ok({ items: data }));
  };

  createLocation = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(CreateWarehouseLocationSchema, req.body);
    const data = await this.service().createLocation(ctx.tenantId, ctx.userId, id, input);
    res.status(201).json(ok(data));
  };

  updateLocation = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(UpdateWarehouseLocationSchema, req.body);
    const data = await this.service().updateLocation(ctx.tenantId, ctx.userId, id, input);
    res.json(ok(data));
  };

  // ── Balances ──────────────────────────────────────────────────────────────

  listBalances = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const query = parse(BalanceListQuerySchema, req.query);
    const { items, meta } = await this.service().listBalances(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  // ── Movements ─────────────────────────────────────────────────────────────

  listMovements = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const query = parse(MovementListQuerySchema, req.query);
    const { items, meta } = await this.service().listMovements(this.context(req).tenantId, query);
    res.json(ok({ items }, meta));
  };

  getMovement = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { id } = parse(IdParamSchema, req.params);
    const data = await this.service().getMovement(this.context(req).tenantId, id);
    res.json(ok(data));
  };

  createMovement = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const input = parse(CreateMovementSchema, req.body);
    const data = await this.service().registerMovement(ctx.tenantId, ctx.userId, input, this.idempotencyKey(req));
    res.status(201).json(ok(data));
  };

  createTypedMovement = (type: 'input' | 'output' | 'adjustment' | 'transfer') =>
    async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
      const ctx = this.context(req);
      const parsed = parse(CreateMovementSchema, req.body);
      if (parsed.type !== type) {
        throw new AppError(`This endpoint only accepts type "${type}".`, 400, 'INVENTORY_MOVEMENT_TYPE_MISMATCH');
      }
      const data = await this.service().registerMovement(ctx.tenantId, ctx.userId, parsed, this.idempotencyKey(req));
      res.status(201).json(ok(data));
    };

  reverseMovement = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ctx = this.context(req);
    const { id } = parse(IdParamSchema, req.params);
    const input = parse(ReverseMovementSchema, req.body ?? {});
    const data = await this.service().reverseMovement(ctx.tenantId, ctx.userId, id, input, this.idempotencyKey(req));
    res.status(201).json(ok(data));
  };
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Invalid request',
        error.issues.map((issue) => ({
          path: issue.path.join('.') || 'request',
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}
