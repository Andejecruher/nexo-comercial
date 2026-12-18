/**
 * Instancia singleton del cliente Prisma para toda la aplicación.
 *
 * Cloud Run + Cloud SQL: ver `resolveDatasourceUrl`. El runtime (API/worker)
 * usa PrismaService con las mismas opciones; este singleton es para imports
 * directos y hot-reload en desarrollo.
 */
import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.config';
import { prismaClientOptions } from './prisma-client-options';
import { tenantIsolationExtension } from './prisma-tenant.extension';

export function createExtendedPrismaClient() {
  return new PrismaClient(prismaClientOptions()).$extends(tenantIsolationExtension);
}

export type ExtendedPrismaClient = ReturnType<typeof createExtendedPrismaClient>;

const globalForPrisma = globalThis as typeof globalThis & {
  prisma: ExtendedPrismaClient | undefined;
};

export const prismaClient: ExtendedPrismaClient =
  globalForPrisma.prisma ?? createExtendedPrismaClient();

if (env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prismaClient;
}
