import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

export interface PostgresTestTenant {
  id: string;
  slug: string;
}

/**
 * Crea un tenant aislado para una suite de integración.
 *
 * `tenants` es una tabla global, así que se crea con el cliente crudo. Cada
 * suite debe usar su propio tenant y limpiarlo en `afterAll` (las tablas
 * operativas tienen FK ON DELETE CASCADE).
 */
export async function createPostgresTestTenant(
  prisma: PrismaClient,
  prefix: string,
): Promise<PostgresTestTenant> {
  const slug = `${prefix}-${randomUUID().slice(0, 8)}`.toLowerCase();
  return prisma.tenant.create({
    data: {
      name: `Test tenant ${slug}`,
      slug,
      contactEmail: `${slug}@example.test`,
      timezone: 'America/Mexico_City',
      currency: 'MXN',
      status: 'active',
    },
    select: { id: true, slug: true },
  });
}
