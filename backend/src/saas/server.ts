import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { createSaasApp } from './app';
import { parseWhatsappCredentialKey } from './whatsapp-credentials';
import { createReceiveOnlyWhatsAppProfile } from './whatsapp-events/receive-only';

const postgresUrl = z
  .url()
  .refine((value) => ['postgres:', 'postgresql:'].includes(new URL(value).protocol));
const settings = z.object({
  SAAS_RUNTIME_DATABASE_URL: postgresUrl,
  SAAS_PLATFORM_DATABASE_URL: postgresUrl.optional(),
  SAAS_RECEIVE_DATABASE_URL: z.string().optional(),
  SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED: z.enum(['true', 'false']).default('false'),
  SAAS_JWT_SECRET: z.string().min(32),
  SAAS_WHATSAPP_CREDENTIALS_KEY: z.string().optional(),
  SAAS_WEB_ORIGIN: z.url(),
  SAAS_PORT: z.coerce.number().int().min(1).max(65535).default(8001),
  SAAS_HOST: z.string().default('127.0.0.1'),
  SAAS_LOCAL_INSECURE_COOKIES: z.enum(['true', 'false']).default('false'),
  NODE_ENV: z.string().optional(),
});

async function start() {
  const env = settings.parse(process.env);
  const whatsappCredentialKey = parseWhatsappCredentialKey(env.SAAS_WHATSAPP_CREDENTIALS_KEY);
  const web = new URL(env.SAAS_WEB_ORIGIN);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(web.hostname);
  const insecure = env.SAAS_LOCAL_INSECURE_COOKIES === 'true';
  if (
    web.origin !== env.SAAS_WEB_ORIGIN ||
    (web.protocol !== 'https:' && !local) ||
    (insecure && (!local || env.NODE_ENV === 'production'))
  ) {
    throw new Error('Invalid SaaS origin or insecure cookie configuration');
  }
  const prisma = new PrismaClient({ datasources: { db: { url: env.SAAS_RUNTIME_DATABASE_URL } } });
  let platform: PrismaClient | undefined;
  let worker: PrismaClient | undefined;
  try {
    const [runtime] = await prisma.$queryRaw<{ safe: boolean }[]>`
      SELECT to_regclass('saas.tenants') IS NOT NULL
        AND current_user = 'nexo_runtime'
        AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
        AND NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER')
        AND NOT pg_has_role(current_user, 'nexo_platform', 'MEMBER')
        AND NOT pg_has_role(current_user, 'nexo_worker', 'MEMBER')
        AND NOT has_schema_privilege(current_user,'saas','CREATE')
        AND NOT has_table_privilege(current_user,'saas.users','SELECT') AS safe
      FROM pg_roles WHERE rolname = current_user
    `;
    if (!runtime?.safe) throw new Error('SaaS runtime database identity rejected');
    if (env.SAAS_PLATFORM_DATABASE_URL) {
      const a = new URL(env.SAAS_RUNTIME_DATABASE_URL);
      const b = new URL(env.SAAS_PLATFORM_DATABASE_URL);
      if (a.host !== b.host || a.pathname !== b.pathname)
        throw new Error('Platform database does not match runtime database');
      platform = new PrismaClient({ datasources: { db: { url: env.SAAS_PLATFORM_DATABASE_URL } } });
      const [admin] = await platform.$queryRaw<{ safe: boolean }[]>`
        SELECT current_user = 'nexo_platform' AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)
          AND NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER')
          AND NOT has_table_privilege(current_user,'saas.users','SELECT') AS safe
        FROM pg_roles WHERE rolname = current_user
      `;
      if (!admin?.safe) throw new Error('SaaS platform database identity rejected');
    }

    let receiveOnly: Awaited<ReturnType<typeof createReceiveOnlyWhatsAppProfile>> | undefined;
    if (env.SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED === 'true') {
      if (!env.SAAS_RECEIVE_DATABASE_URL || !whatsappCredentialKey) {
        throw new Error('Receive-only WhatsApp requires an isolated receive database and credential settings');
      }
      const runtimeUrl = new URL(env.SAAS_RUNTIME_DATABASE_URL);
      const receiveUrl = new URL(postgresUrl.parse(env.SAAS_RECEIVE_DATABASE_URL));
      if (runtimeUrl.host !== receiveUrl.host || runtimeUrl.pathname !== receiveUrl.pathname) {
        throw new Error('Receive-only database does not match runtime database');
      }
      worker = new PrismaClient({ datasources: { db: { url: receiveUrl.toString() } } });
      receiveOnly = await createReceiveOnlyWhatsAppProfile({
        runtime: prisma,
        worker,
        platform,
        credentialKey: whatsappCredentialKey,
        webOrigin: web.origin,
        jwtSecret: env.SAAS_JWT_SECRET,
        secureCookies: !insecure,
      });
    }
    const app = receiveOnly?.app ?? createSaasApp({
      prisma,
      platform,
      webOrigin: web.origin,
      jwtSecret: env.SAAS_JWT_SECRET,
      secureCookies: !insecure,
      whatsappCredentialKey,
    });
    const server = receiveOnly?.server ?? app.listen(env.SAAS_PORT, env.SAAS_HOST);
    if (receiveOnly) server.listen(env.SAAS_PORT, env.SAAS_HOST);
    const stopWorkers = receiveOnly?.startWorkers(() => {
      console.error('SaaS receive-only batch worker failed');
    });
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      void Promise.resolve(stopWorkers?.())
        .finally(() => {
          void receiveOnly?.io.close();
          server.close(() => {
            void Promise.all([prisma.$disconnect(), platform?.$disconnect(), worker?.$disconnect()]).catch(() => {
              process.exitCode = 1;
            });
          });
        })
        .catch(() => {
          process.exitCode = 1;
        });
    };
    server.on('error', () => {
      console.error('SaaS HTTP listener failed');
      process.exitCode = 1;
      shutdown();
    });
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  } catch (error) {
    await Promise.allSettled([prisma.$disconnect(), platform?.$disconnect(), worker?.$disconnect()]);
    throw error;
  }
}

void start().catch(() => {
  console.error('SaaS startup rejected; check isolated database roles and SaaS settings');
  process.exitCode = 1;
});
