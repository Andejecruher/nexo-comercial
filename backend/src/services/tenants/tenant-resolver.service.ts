/**
 * Resolución de tenant para requests autenticados y webhooks (Paso 4).
 *
 * Orden de resolución para requests autenticados:
 * 1. Header `X-Tenant-Id` o claim `tenantId` del access token (si ambos vienen,
 *    deben coincidir). Se valida que el usuario tenga una membresía activa en
 *    `tenant_memberships` para ese tenant.
 * 2. Membresía activa única del usuario en `tenant_memberships`.
 * 3. Fallback transicional SOLO si `ALLOW_DEFAULT_TENANT_FALLBACK=true`:
 *    tenant activo con slug `DEFAULT_TENANT_SLUG` (default: `default`).
 *    Deshabilitado por defecto; pensado para desarrollo/transición mientras el
 *    frontend comienza a enviar `X-Tenant-Id`.
 *
 * Si nada resuelve, lanza `TENANT_REQUIRED` (fail-closed). Si el usuario tiene
 * varias membresías activas y no envía header/claim, lanza `TENANT_AMBIGUOUS`.
 *
 * Para webhooks entrantes (Meta no envía JWT ni X-Tenant-Id), el tenant se
 * resuelve desde `communication_lines` mediante
 * {@link resolveTenantByCommunicationLine}, ejecutando la búsqueda con
 * `runAsSystem` (único punto donde todavía no existe contexto de tenant).
 */
import type { ConversationChannel, PrismaClient } from '@prisma/client';
import { env } from '../../config/env.config';
import { runAsSystem } from '../../database/tenant-context';
import { TenantSecurityError } from '../../database/tenant-context';

/** Cliente mínimo requerido por el resolver (PrismaService o cliente extendido). */
export type TenantResolverClient = Pick<
  PrismaClient,
  'tenant' | 'tenantMembership' | 'communicationLine'
>;

export type TenantResolutionSource = 'header' | 'claim' | 'membership' | 'default-fallback';

export interface ResolvedTenant {
  tenantId: string;
  source: TenantResolutionSource;
}

export interface ResolveTenantInput {
  userId: string;
  headerTenantId?: string | null;
  claimTenantId?: string | null;
}

export interface TenantResolverOptions {
  allowDefaultTenantFallback?: boolean;
  defaultTenantSlug?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeTenantId(
  raw: string | null | undefined,
  source: 'header' | 'claim',
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!UUID_REGEX.test(trimmed)) {
    throw new TenantSecurityError(`Invalid tenantId supplied via ${source}`, 'TENANT_INVALID', 400);
  }
  return trimmed;
}

async function hasActiveMembership(
  client: TenantResolverClient,
  userId: string,
  tenantId: string,
): Promise<boolean> {
  const membership = await client.tenantMembership.findFirst({
    where: { tenantId, userId, status: 'active' },
    select: { id: true },
  });
  return membership !== null;
}

async function resolveInner(
  client: TenantResolverClient,
  input: ResolveTenantInput,
  options: TenantResolverOptions,
): Promise<ResolvedTenant> {
  if (input.userId.trim().length === 0) {
    throw new TenantSecurityError(
      'Authenticated userId is required to resolve tenant',
      'TENANT_CONTEXT_MISSING',
      401,
    );
  }

  const headerTenantId = normalizeTenantId(input.headerTenantId, 'header');
  const claimTenantId = normalizeTenantId(input.claimTenantId, 'claim');

  if (headerTenantId !== null && claimTenantId !== null && headerTenantId !== claimTenantId) {
    throw new TenantSecurityError(
      'Header X-Tenant-Id conflicts with the tenant claim of the access token',
      'TENANT_CONTEXT_CONFLICT',
      403,
    );
  }

  const candidate = headerTenantId ?? claimTenantId;
  if (candidate !== null) {
    if (!(await hasActiveMembership(client, input.userId, candidate))) {
      throw new TenantSecurityError(
        'User does not have an active membership in the requested tenant',
        'TENANT_ACCESS_DENIED',
        403,
      );
    }
    const tenant =
      typeof client.tenant?.findUnique === 'function'
        ? await client.tenant.findUnique({
            where: { id: candidate },
            select: { status: true },
          })
        : null;
    if (tenant?.status === 'suspended') {
      throw new TenantSecurityError(
        'Tenant is suspended',
        'TENANT_ACCESS_DENIED',
        403,
      );
    }
    return {
      tenantId: candidate,
      source: headerTenantId !== null ? 'header' : 'claim',
    };
  }

  const memberships = await client.tenantMembership.findMany({
    where: { userId: input.userId, status: 'active' },
    select: { tenantId: true },
    orderBy: { createdAt: 'asc' },
    take: 2,
  });
  if (memberships.length > 1) {
    throw new TenantSecurityError(
      'User has multiple active tenant memberships; send X-Tenant-Id to select one',
      'TENANT_AMBIGUOUS',
      400,
    );
  }
  if (memberships.length === 1) {
    const tenant =
      typeof client.tenant?.findUnique === 'function'
        ? await client.tenant.findUnique({
            where: { id: memberships[0]!.tenantId },
            select: { status: true },
          })
        : null;
    if (tenant?.status === 'suspended') {
      throw new TenantSecurityError('Tenant is suspended', 'TENANT_ACCESS_DENIED', 403);
    }
    return { tenantId: memberships[0]!.tenantId, source: 'membership' };
  }

  const allowFallback = options.allowDefaultTenantFallback ?? env.ALLOW_DEFAULT_TENANT_FALLBACK;
  if (!allowFallback) {
    throw new TenantSecurityError(
      'Unable to resolve tenant for authenticated user',
      'TENANT_REQUIRED',
      403,
    );
  }

  const defaultSlug = options.defaultTenantSlug ?? env.DEFAULT_TENANT_SLUG;
  const fallbackTenant = await client.tenant.findUnique({
    where: { slug: defaultSlug },
    select: { id: true, status: true },
  });
  if (fallbackTenant === null || fallbackTenant.status !== 'active') {
    throw new TenantSecurityError(
      `Default fallback tenant "${defaultSlug}" is not available or not active`,
      'TENANT_REQUIRED',
      403,
    );
  }

  return { tenantId: fallbackTenant.id, source: 'default-fallback' };
}

/**
 * Resuelve el tenant de una request autenticada.
 * Ejecuta las lecturas de membresía/tenant dentro de `runAsSystem` porque
 * `TenantMembership` está aislado por tenant y todavía no hay contexto activo.
 */
export async function resolveTenantForRequest(
  client: TenantResolverClient,
  input: ResolveTenantInput,
  options: TenantResolverOptions = {},
): Promise<ResolvedTenant> {
  return runAsSystem(
    () => resolveInner(client, input, options),
    'tenant-resolution:authenticated-request',
  );
}

/**
 * Resuelve el tenant dueño de una línea de comunicación (webhook Meta) usando
 * el índice único global `(channel, external_identifier)`.
 *
 * Debe llamarse ANTES de `runWithTenant`: internamente usa `runAsSystem` para
 * poder consultar `communication_lines` sin contexto. Devuelve `null` si la
 * línea no existe.
 */
export async function resolveTenantByCommunicationLine(
  client: Pick<TenantResolverClient, 'communicationLine'>,
  channel: ConversationChannel,
  externalIdentifier: string,
): Promise<string | null> {
  const normalizedIdentifier = externalIdentifier.trim();
  if (normalizedIdentifier.length === 0) return null;

  const line = await runAsSystem(
    () =>
      client.communicationLine.findUnique({
        where: {
          channel_externalIdentifier: {
            channel,
            externalIdentifier: normalizedIdentifier,
          },
        },
        select: { tenantId: true },
      }),
    'tenant-resolution:communication-line',
  );
  return line?.tenantId ?? null;
}
