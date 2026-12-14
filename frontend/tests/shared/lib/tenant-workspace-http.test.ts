import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Workspace integration over real HTTP.
 *
 * A local HTTP server plays the backend. The real `apiClient` and the real
 * workspace/CRM clients are exercised (no fetch mock), so the test proves:
 * - the selected tenant governs every request header;
 * - switching tenant sends the new context and never the previous one;
 * - an aborted request rejects and cannot resolve later;
 * - the CRM client reads under the selected tenant.
 *
 * The generation guard that discards a late response after a switch is proven
 * separately in the store unit suite; this test covers transport behavior.
 */

interface RecordedRequest {
  method: string;
  url: string;
  tenant: string | undefined;
}

const requests: RecordedRequest[] = [];
let server: Server;
let baseUrl: string;
let slowTenantA = 0;

// Imported after NEXT_PUBLIC_API_URL is set (the client reads it at module load).
async function loadWorkspaceApi() {
  return import('@/lib/shared/tenant-workspace-api');
}
async function loadCrmApi() {
  return import('@/lib/shared/tenant-crm-api');
}
let workspaceApi: Awaited<ReturnType<typeof loadWorkspaceApi>>;
let crmApi: Awaited<ReturnType<typeof loadCrmApi>>;

function summary(tenantId: string) {
  return {
    id: tenantId,
    name: tenantId,
    slug: tenantId,
    status: 'active',
    membershipId: `membership-${tenantId}`,
    membershipStatus: 'active',
    roles: [],
    permissions: ['tenant.workspace.read', 'tenant.crm.read'],
    selectable: true,
    operationalModulesEnabled: false,
    capabilities: {
      crm: true,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      tickets: false,
      campaigns: false,
      templates: false,
      messagingRealtime: false,
      aiExecution: false,
    },
    branding: { primaryColor: '#111111', secondaryColor: '#222222' },
  };
}

function context(tenantId: string) {
  return {
    requestId: `req-${tenantId}`,
    actorType: 'user',
    userId: 'user-1',
    membershipId: `membership-${tenantId}`,
    membershipStatus: 'active',
    tenantId,
    tenantSlug: tenantId,
    roles: [],
    permissions: ['tenant.workspace.read', 'tenant.crm.read'],
    operationalModulesEnabled: false,
    capabilities: {
      crm: true,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      tickets: false,
      campaigns: false,
      templates: false,
      messagingRealtime: false,
      aiExecution: false,
    },
    branding: { primaryColor: '#111111', secondaryColor: '#222222' },
    kind: 'tenant',
    tenantStatus: 'active',
  };
}

function reply(res: ServerResponse, status: number, body: unknown, delayMs = 0): void {
  setTimeout(() => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }, delayMs);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const tenantHeader = req.headers['x-tenant-id'];
      const tenant = typeof tenantHeader === 'string' ? tenantHeader : undefined;
      const url = req.url ?? '';
      requests.push({ method: req.method ?? 'GET', url, tenant });
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {};

      if (url.startsWith('/api/v1/auth/tenants')) {
        reply(res, 200, { tenants: [summary('tenant-a'), summary('tenant-b')] });
        return;
      }
      if (url.startsWith('/api/v1/auth/tenant/select')) {
        const requested: unknown = body.tenantId;
        if (!tenant || requested !== tenant || tenant === 'tenant-c') {
          reply(res, 403, { message: 'Workspace access denied' });
          return;
        }
        reply(res, 200, context(tenant), tenant === 'tenant-a' ? slowTenantA : 0);
        return;
      }
      if (url.startsWith('/api/v1/auth/tenant/context')) {
        if (!tenant || tenant === 'tenant-c') {
          reply(res, 403, { message: 'Workspace access denied' });
          return;
        }
        reply(res, 200, context(tenant));
        return;
      }
      if (url.startsWith('/api/v1/tenant/crm/contacts')) {
        reply(res, 200, {
          citizens: [{ id: `contact-${tenant}`, phone: '+5215500000000' }],
          meta: { hasNextPage: false, count: 1 },
        });
        return;
      }
      reply(res, 404, { message: 'not found' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_API_URL = baseUrl;
  vi.resetModules();
  workspaceApi = await loadWorkspaceApi();
  crmApi = await loadCrmApi();
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

describe('tenant workspace over real HTTP', () => {
  it('lists authorized workspaces and selects each tenant with its own header', async () => {
    const tenants = await workspaceApi.listAuthorizedTenants();
    expect(tenants.map((item) => item.id)).toEqual(['tenant-a', 'tenant-b']);

    const a = await workspaceApi.selectTenantContext('tenant-a');
    expect(a.tenantId).toBe('tenant-a');
    const b = await workspaceApi.selectTenantContext('tenant-b');
    expect(b.tenantId).toBe('tenant-b');

    const selectHeaders = requests
      .filter((item) => item.url.startsWith('/api/v1/auth/tenant/select'))
      .map((item) => item.tenant);
    expect(selectHeaders).toEqual(['tenant-a', 'tenant-b']);
  });

  it('rejects a workspace the server does not authorize', async () => {
    await expect(workspaceApi.selectTenantContext('tenant-c')).rejects.toThrow(
      /Workspace access denied/,
    );
  });

  it('aborts an in-flight request and never resolves it later', async () => {
    slowTenantA = 250;
    const controller = new AbortController();
    const pending = workspaceApi.selectTenantContext('tenant-a', controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeTruthy();

    const b = await workspaceApi.selectTenantContext('tenant-b');
    expect(b.tenantId).toBe('tenant-b');
    slowTenantA = 0;
  });

  it('reads CRM contacts under the selected tenant only', async () => {
    const contacts = await crmApi.listCrmContacts('tenant-a');
    expect(contacts.citizens.map((item) => item.id)).toEqual(['contact-tenant-a']);
    const crmRequest = requests.find((item) => item.url.startsWith('/api/v1/tenant/crm/contacts'));
    expect(crmRequest?.tenant).toBe('tenant-a');
  });
});
