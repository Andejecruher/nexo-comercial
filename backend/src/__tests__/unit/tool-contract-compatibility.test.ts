import { ToolRegistry } from '../../ai/registry/tool.registry';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { CitizensService } from '../../services/citizens.service';
import { DepartmentRepository } from '../../repositories/department.repository';
import { runWithTenant } from '../../database/tenant-context';

const contact = {
  id: 'contact',
  tenantId: 'tenant-a',
  phone: '525512345678',
  name: 'Alice',
  lastName: 'Smith',
  email: 'alice@example.com',
  sourceChannel: 'whatsapp',
  leadStatus: 'new',
  consentGiven: false,
  consentAt: null,
  crmStage: 'lead',
  assignedUserId: null,
  notes: null,
  lastInteractionAt: null,
  asentamientoId: null,
  codigoPostal: null,
  estado: null,
  municipio: null,
  colonia: null,
  interests: [],
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};
function selected(select: Record<string, unknown>) {
  return Object.fromEntries(
    Object.keys(select).map((key) => [key, contact[key as keyof typeof contact]]),
  );
}
const expected = {
  id: 'contact',
  phone: contact.phone,
  name: 'Alice',
  lastName: 'Smith',
  email: contact.email,
  sourceChannel: 'whatsapp',
  leadStatus: 'new',
  consentGiven: false,
  interests: [],
  crmStage: 'lead',
  createdAt: contact.createdAt.toISOString(),
  updatedAt: contact.updatedAt.toISOString(),
};
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

test('S6 shared contact HTTP response retains baseline field shape', async () => {
  const prisma = {
    citizen: {
      findUnique: jest.fn(async ({ select }: { select: Record<string, unknown> }) =>
        selected(select),
      ),
      findMany: jest.fn(async ({ select }: { select: Record<string, unknown> }) => [
        selected(select),
      ]),
    },
    citizenTag: { findMany: jest.fn(async () => []) },
  };
  const service = new CitizensService(new CitizenRepository(prisma as never));
  await runWithTenant('tenant-a', async () => {
    expect(json(await service.getById('contact'))).toEqual(expected);
    expect(json(await service.list({ cursor: undefined, limit: 20, filters: {} }))).toEqual({
      items: [{ ...expected, tags: [] }],
      meta: { hasNextPage: false, count: 1 },
    });
  });
});

test('S6 existing department return selection is unchanged', async () => {
  const raw = {
    id: 'department',
    slug: 'sales',
    name: 'Sales',
    description: null,
    serviceHours: null,
    serviceSchedule: null,
    isActive: true,
    keywords: [],
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    schedules: [],
    scheduleExceptions: [],
  };
  const prisma = {
    department: {
      findUnique: jest.fn(async ({ select }: { select: Record<string, unknown> }) =>
        Object.fromEntries(Object.keys(select).map((key) => [key, raw[key as keyof typeof raw]])),
      ),
    },
  };
  expect(
    await runWithTenant('tenant-a', () =>
      new DepartmentRepository(prisma as never).findById('department'),
    ),
  ).toEqual(raw);
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tool',
    name: 'providerName',
    description: 'Trusted description',
    kind: 'external',
    tenantId: 'tenant-1',
    type: 'external',
    config: {
      url: 'https://example.invalid/tool',
      method: 'PATCH',
      headers: { 'X-Example': 'test' },
      inputSchema: { type: 'object', properties: { reference: { type: 'string' } } },
      effectClass: 'idempotent_write',
    },
    timeoutMs: 4321,
    allowlistDomains: ['example.invalid'],
    outputSchema: { type: 'object' },
    ...overrides,
  };
}

test('S1 external registry contracts remain untouched', async () => {
  const registry = new ToolRegistry({
    aiTopicTool: { findMany: async () => [{ tool: row() }] },
  } as never);
  expect(await runWithTenant('tenant-1', () => registry.getToolsForTopic('topic'))).toEqual([
    {
      id: 'tool',
      name: 'providerName',
      description: 'Trusted description',
      kind: 'external',
      tenantId: 'tenant-1',
      internalKey: undefined,
      externalUrl: 'https://example.invalid/tool',
      externalMethod: 'PATCH',
      externalHeaders: { 'X-Example': 'test' },
      externalAuthEnvKey: undefined,
      timeoutMs: 4321,
      allowlistDomains: ['example.invalid'],
      inputSchema: { type: 'object', properties: { reference: { type: 'string' } } },
      outputSchema: { type: 'object' },
      effectClass: 'idempotent_write',
    },
  ]);
});

test('S1 unchanged internal tool retains its trusted persisted public name', async () => {
  const registry = new ToolRegistry({
    aiTopicTool: {
      findMany: async () => [
        {
          tool: row({
            name: 'lookupPostalArea',
            kind: 'internal',
            tenantId: null,
            type: 'internal',
            internalKey: 'validateNeighborhood',
            config: {},
            inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
          }),
        },
      ],
    },
  } as never);
  const [tool] = await runWithTenant('tenant-1', () => registry.getToolsForTopic('topic'));
  expect(tool.name).toBe('lookupPostalArea');
  expect(tool.internalKey).toBe('validateNeighborhood');
});
