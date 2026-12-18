/**
 * Wrapper de PrismaClient con la misma datasource URL que Cloud SQL / local.
 * Se conecta al iniciar la app y desconecta al recibir señal de cierre.
 * Aplica la extensión de aislamiento multi-tenant a todas las operaciones.
 */
import { PrismaClient } from '@prisma/client';
import { prismaClientOptions } from '../database/prisma-client-options';
import { tenantIsolationExtension } from '../database/prisma-tenant.extension';
import { createStructuredLogger } from '../utils/structured-logger';

const log = createStructuredLogger('PrismaService');

export class PrismaService extends PrismaClient {
  constructor() {
    super(prismaClientOptions());
    const extended = this.$extends(tenantIsolationExtension);
    return Object.assign(extended, {
      connect: async (): Promise<void> => {
        await extended.$connect();
        log('info', 'prisma.connected');
      },
      disconnect: async (): Promise<void> => {
        await extended.$disconnect();
        log('debug', 'prisma.disconnected');
      },
    }) as PrismaService;
  }

  /** Conecta al motor de base de datos. Llamar al iniciar la app. */
  async connect(): Promise<void> {
    await this.$connect();
    log('info', 'prisma.connected');
  }

  /** Desconecta limpiamente. Llamar en process signal handlers. */
  async disconnect(): Promise<void> {
    await this.$disconnect();
    log('debug', 'prisma.disconnected');
  }
}
