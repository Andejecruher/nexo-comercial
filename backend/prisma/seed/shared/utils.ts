import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { tenantIsolationExtension } from '../../../src/database/prisma-tenant.extension';

export const toNameLower = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 12);
}

/** Cliente de seed con la misma extensión de aislamiento que usa la API. */
export function createSeedPrismaClient() {
  return new PrismaClient().$extends(tenantIsolationExtension);
}

export type SeedPrisma = ReturnType<typeof createSeedPrismaClient>;

/**
 * Slug del tenant de pruebas. Configurable con `SEED_TENANT_SLUG`.
 * No es el tenant de producción: el seed solo corre en entornos no productivos.
 */
export function seedTenantSlug(): string {
  const slug = process.env.SEED_TENANT_SLUG?.trim();
  return slug !== undefined && slug.length > 0 ? slug : 'demo';
}
