import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWithTenant } from '../../database/tenant-context';
import { InternalToolRunner } from '../../ai/runners/internal-tool.runner';
import { ToolRunner } from '../../ai/runners/tool.runner';
import { CitizenRepository } from '../../repositories/citizen.repository';
import { DepartmentRepository } from '../../repositories/department.repository';
import { TaggingRepository } from '../../repositories/tagging.repository';
import { INTERNAL_TOOL_CATALOG } from '../../ai/registry/internal-tool.catalog';
import { ToolRegistry } from '../../ai/registry/tool.registry';

const scratch = mkdtempSync(join(tmpdir(), 'nexo-tool-session-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const session = {
  tenantId: 'tenant-a',
  conversationId: 'conv-a',
  citizenId: 'a',
  phone: '525512345678',
  correlationId: 'corr',
};
type Row = Record<string, unknown>;
type Query = { where?: Row; select?: Row };
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return (value as Row[]).every((filter) => matches(row, filter));
    if (key === 'OR') return (value as Row[]).some((filter) => matches(row, filter));
    if (key.includes('_') && typeof value === 'object') return matches(row, value as Row);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const filter = value as Row;
      if ('in' in filter) return (filter.in as unknown[]).includes(row[key]);
      if ('equals' in filter)
        return filter.mode === 'insensitive'
          ? String(row[key]).toLowerCase() === String(filter.equals).toLowerCase()
          : row[key] === filter.equals;
    }
    return row[key] === value;
  });
}
let fixtureSerial = 0;
function fixture() {
  const state: Record<string, Row[]> = {
    citizen: [
      {
        id: 'a',
        tenantId: 'tenant-a',
        phone: session.phone,
        name: 'Alice',
        email: 'alice@example.com',
        interests: ['old'],
        consentGiven: true,
        colonia: 'Old',
        codigoPostal: '11111',
        asentamientoId: 'old',
      },
      {
        id: 'b',
        tenantId: 'tenant-b',
        phone: session.phone,
        name: 'Bob',
        interests: [],
        consentGiven: false,
      },
    ],
    tag: [],
    citizenTag: [],
    department: [
      {
        id: 'dept-a',
        tenantId: 'tenant-a',
        slug: 'sales',
        name: 'Sales',
        isActive: true,
        serviceSchedule: null,
      },
      { id: 'dept-b', tenantId: 'tenant-b', slug: 'private', name: 'Private', isActive: true },
    ],
    conversation: [
      { id: 'conv-a', tenantId: 'tenant-a', botEnabled: true, attendanceMode: 'bot' },
      { id: 'conv-b', tenantId: 'tenant-b', botEnabled: true, attendanceMode: 'bot' },
    ],
    conversationMeta: [
      { conversationId: 'conv-a', tenantId: 'tenant-a', flowState: 'BOT_FLOW' },
      { conversationId: 'conv-b', tenantId: 'tenant-b', flowState: 'BOT_FLOW' },
    ],
  };
  const file = join(scratch, `state-${fixtureSerial++}.json`);
  const save = () => writeFileSync(file, JSON.stringify(state));
  save();
  const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex');
  const db: Record<string, unknown> = {};
  for (const table of Object.keys(state)) {
    const pick = (row: Row | undefined, select?: Row) =>
      !row
        ? null
        : select
          ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))
          : { ...row };
    const find = ({ where = {}, select }: Query = {}) =>
      pick(
        state[table].find((row) => matches(row, where)),
        select,
      );
    db[table] = {
      findUnique: jest.fn(async (query: Query) => find(query)),
      findFirst: jest.fn(async (query: Query) => find(query)),
      findUniqueOrThrow: jest.fn(async (query: Query) => {
        const row = find(query);
        if (!row) throw new Error('Record not found');
        return row;
      }),
      findMany: jest.fn(async ({ where = {}, select }: Query = {}) =>
        state[table].filter((row) => matches(row, where)).map((row) => pick(row, select)),
      ),
      update: jest.fn(async ({ where = {}, data, select }: Query & { data: Row }) => {
        const row = state[table].find((record) => matches(record, where));
        if (!row) throw new Error('Record not found');
        Object.assign(row, data);
        save();
        return pick(row, select);
      }),
      create: jest.fn(async ({ data, select }: { data: Row; select?: Row }) => {
        const row = { id: `${table}-${state[table].length}`, ...data };
        state[table].push(row);
        save();
        return pick(row, select);
      }),
      upsert: jest.fn(
        async ({ where = {}, create, update, select }: Query & { create: Row; update: Row }) => {
          let row = state[table].find((record) => matches(record, where));
          if (row) Object.assign(row, update);
          else {
            row = { id: `${table}-${state[table].length}`, ...create };
            state[table].push(row);
          }
          save();
          return pick(row, select);
        },
      ),
      createMany: jest.fn(async ({ data }: { data: Row[] }) => {
        state[table].push(...data);
        save();
        return { count: data.length };
      }),
    };
  }
  db.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
  const audit = { log: jest.fn(async () => undefined) };
  const ticket = {
    closeActiveTicketByRef: jest.fn(async (reference: Row) => ({
      ticketId: 'ticket-a',
      ...reference,
      folio: 'F-1',
      closedAt: new Date('2026-01-01'),
    })),
    getActiveTicketByConversation: jest.fn(async () => ({ id: 'ticket-a' })),
    closeTicket: jest.fn(async () => undefined),
    assignTicket: jest.fn(async () => undefined),
    updateStatus: jest.fn(async () => undefined),
  };
  const citizens = new CitizenRepository(db as never);
  const runner = new InternalToolRunner({
    citizenRepo: citizens,
    prisma: db,
    auditService: audit,
    ticketService: ticket,
  } as never);
  return { state, db, audit, ticket, runner, citizens, digest };
}
const inTenant = <T>(fn: () => T) => runWithTenant('tenant-a', fn);

describe('Session isolation and rejected-operation state preservation', () => {
  test('S1 missing session, empty phone and conflicting tenant reject before effects', async () => {
    const f = fixture();
    const hash = f.digest();
    for (const context of [
      undefined,
      { ...session, phone: '' },
      { ...session, tenantId: 'tenant-b' },
    ]) {
      await expect(
        inTenant(() => f.runner.execute('upsertContactProfile', { name: 'Mallory' }, context)),
      ).rejects.toMatchObject({
        code:
          context?.tenantId === 'tenant-b' ? 'TENANT_CONTEXT_CONFLICT' : 'TENANT_CONTEXT_MISSING',
        message:
          context?.tenantId === 'tenant-b'
            ? 'Tool session tenant mismatch'
            : 'Tool session context is required',
      });
      expect(f.digest()).toBe(hash);
    }
  });
  test('S1/S3 spoofed identities cannot redirect profile update', async () => {
    const f = fixture();
    const foreign = JSON.stringify(f.state.citizen[1]);
    const result = await inTenant(() =>
      f.runner.execute(
        'upsertContactProfile',
        {
          name: 'Alicia',
          phone: '123',
          citizenId: 'b',
          conversationId: 'conv-b',
          tenantId: 'tenant-b',
        },
        session,
      ),
    );
    expect(result).toMatchObject({
      updated: true,
      created: false,
      citizen: { id: 'a', name: 'Alicia', phone: session.phone },
    });
    expect(JSON.stringify(f.state.citizen[1])).toBe(foreign);
  });
  test('S3/S5 foreign contacts cannot update, confirm or tag; stored bytes stay identical', async () => {
    const f = fixture();
    const hash = f.digest();
    const foreign = { ...session, citizenId: 'b' };
    for (const [key, input, error] of [
      ['upsertContactProfile', { name: 'Changed' }, 'CONTACT_NOT_FOUND'],
      ['confirmContactRegistration', {}, 'CONTACT_NOT_FOUND'],
      ['tagContact', { tags: ['vip'] }, 'CITIZEN_NOT_FOUND'],
    ] as const) {
      expect(await inTenant(() => f.runner.execute(key, input, foreign))).toMatchObject({ error });
      expect(f.digest()).toBe(hash);
    }
    expect(f.audit.log).not.toHaveBeenCalled();
  });
  test('S3 partial false/empty fields preserve unspecified address fields', async () => {
    const f = fixture();
    await inTenant(() =>
      f.runner.execute('upsertContactProfile', { consentGiven: false, interests: [] }, session),
    );
    expect(f.state.citizen[0]).toMatchObject({
      name: 'Alice',
      email: 'alice@example.com',
      colonia: 'Old',
      codigoPostal: '11111',
      asentamientoId: 'old',
      consentGiven: false,
      interests: [],
    });
  });
  test.each([
    {},
    { name: '' },
    { email: 'broken' },
    { codigoPostal: '1234' },
    { interests: Array(11).fill('x') },
    { consentGiven: 'yes' },
  ])('S3 malformed/empty profile %j has no effects', async (input) => {
    const f = fixture();
    const hash = f.digest();
    expect(
      await inTenant(() => f.runner.execute('upsertContactProfile', input, session)),
    ).toMatchObject({ error: 'INVALID_INPUT' });
    expect(f.digest()).toBe(hash);
  });
  test('S3 postal-only update preserves unsent snapshots', async () => {
    const f = fixture();
    await inTenant(() =>
      f.runner.execute('upsertContactProfile', { codigoPostal: '33333' }, session),
    );
    expect(f.state.citizen[0]).toMatchObject({
      codigoPostal: '33333',
      colonia: 'Old',
      asentamientoId: null,
      name: 'Alice',
    });
  });
  test('S3 same-phone contact in a new tenant is separate', async () => {
    const f = fixture();
    const third = { ...session, tenantId: 'tenant-c', citizenId: undefined };
    const result = await runWithTenant('tenant-c', () =>
      f.runner.execute('upsertContactProfile', { name: 'Carla' }, third),
    );
    expect(result).toMatchObject({
      created: true,
      citizen: { tenantId: 'tenant-c', phone: session.phone, name: 'Carla' },
    });
    expect(f.state.citizen).toHaveLength(3);
    expect(f.state.citizen[0].name).toBe('Alice');
    expect(f.state.citizen[1].name).toBe('Bob');
  });
  test('S3 unique constraint race recovers same-tenant phone', async () => {
    const findUnique = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'raced',
      tenantId: 'tenant-a',
      phone: session.phone,
    });
    const create = jest.fn().mockRejectedValue({ code: 'P2002' });
    const repository = new CitizenRepository({ citizen: { findUnique, create } } as never);
    expect(await inTenant(() => repository.findOrCreate(session.phone))).toMatchObject({
      id: 'raced',
      tenantId: 'tenant-a',
    });
    expect(findUnique).toHaveBeenLastCalledWith({
      where: { tenantId_phone: { tenantId: 'tenant-a', phone: session.phone } },
    });
  });
  test('S5 normalization, duplicate tags, audit tenant and server-owned source', async () => {
    const f = fixture();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'tagContact',
          {
            tags: [' VIP ', 'vip'],
            source: 'admin',
            citizenId: 'b',
          },
          session,
        ),
      ),
    ).toEqual({ success: true, assigned: ['vip'], skipped: [] });
    expect(f.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-a',
        targetId: 'a',
        metadata: { tags: ['vip'], source: 'ai' },
      }),
    );
    expect(
      await inTenant(() => f.runner.execute('tagContact', { tags: ['vip'] }, session)),
    ).toEqual({ success: true, assigned: [], skipped: ['vip'] });
    for (const tags of [[], [''], ['  ']]) {
      const hash = f.digest();
      expect(await inTenant(() => f.runner.execute('tagContact', { tags }, session))).toMatchObject(
        { error: 'INVALID_INPUT' },
      );
      expect(f.digest()).toBe(hash);
    }
    expect(f.state.citizenTag).toEqual([{ tenantId: 'tenant-a', citizenId: 'a', tagId: 'tag-0' }]);
  });
  test('S3 confirmation uses session contact and ticket references', async () => {
    const f = fixture();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'confirmContactRegistration',
          {
            citizenId: 'b',
            conversationId: 'conv-b',
          },
          session,
        ),
      ),
    ).toMatchObject({ confirmed: true, citizen: { id: 'a', leadStatus: 'converted' } });
    expect(f.ticket.getActiveTicketByConversation).toHaveBeenCalledWith('conv-a');
    expect(f.state.citizen[1].leadStatus).toBeUndefined();
  });
  test('S4 closure ignores forged references and rejects invalid reason', async () => {
    const f = fixture();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'closeTicket',
          {
            ticketId: 'foreign',
            conversationId: 'conv-b',
            reason: 'resolved',
            summary: 'Done',
          },
          session,
        ),
      ),
    ).toEqual({
      ticketId: 'ticket-a',
      conversationId: 'conv-a',
      folio: 'F-1',
      closedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(f.ticket.closeActiveTicketByRef).toHaveBeenCalledWith(
      { conversationId: 'conv-a' },
      { reason: 'resolved', summary: 'Done' },
    );
    const hash = f.digest();
    expect(
      await inTenant(() => f.runner.execute('closeTicket', { reason: 'invalid' }, session)),
    ).toMatchObject({ error: 'INVALID_INPUT' });
    expect(f.digest()).toBe(hash);
    expect(f.ticket.closeActiveTicketByRef).toHaveBeenCalledTimes(1);
  });
  test('S4 assignment uses server conversation and denies foreign department slug', async () => {
    const f = fixture();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'assignDepartment',
          {
            conversationId: 'conv-b',
            departmentSlug: 'sales',
          },
          session,
        ),
      ),
    ).toMatchObject({
      assigned: true,
      conversationId: 'conv-a',
      departmentSlug: 'sales',
      aiActive: false,
    });
    expect(f.ticket.getActiveTicketByConversation).toHaveBeenCalledWith('conv-a');
    const hash = f.digest();
    expect(
      await inTenant(() =>
        f.runner.execute('assignDepartment', { departmentSlug: 'private' }, session),
      ),
    ).toMatchObject({
      assigned: false,
      reason: 'UNKNOWN_DEPARTMENT',
      availableDepartments: [{ slug: 'sales', name: 'Sales' }],
    });
    expect(f.digest()).toBe(hash);
    expect(f.ticket.assignTicket).toHaveBeenCalledTimes(1);
  });
  test('S4 escalation disables only the session conversation', async () => {
    const f = fixture();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'escalateToHuman',
          {
            conversationId: 'conv-b',
            reason: 'Human please',
          },
          session,
        ),
      ),
    ).toMatchObject({ escalated: true, conversationId: 'conv-a', aiActive: false });
    expect(f.state.conversation[0]).toMatchObject({ botEnabled: false, attendanceMode: 'human' });
    expect(f.state.conversation[1]).toMatchObject({ botEnabled: true, attendanceMode: 'bot' });
    const hash = f.digest();
    expect(
      await inTenant(() =>
        f.runner.execute(
          'escalateToHuman',
          {},
          {
            ...session,
            conversationId: 'conv-b',
          },
        ),
      ),
    ).toMatchObject({ error: 'NOT_FOUND', message: 'ConversationMeta not found: conv-b' });
    expect(f.digest()).toBe(hash);
  });
  test('S6 unextended repositories deny foreign reads, writes and tagging without context', async () => {
    const f = fixture();
    const hash = f.digest();
    expect(await inTenant(() => f.citizens.findById('b'))).toBeNull();
    await expect(
      inTenant(() => f.citizens.updateCitizen('b', { name: 'Changed' })),
    ).rejects.toThrow('Record not found');
    expect(f.digest()).toBe(hash);
    await expect(
      inTenant(() =>
        new TaggingRepository(f.db as never).assignTagsToCitizen({
          citizenId: 'b',
          normalizedTagNames: ['vip'],
        }),
      ),
    ).rejects.toThrow('Record not found');
    expect(f.digest()).toBe(hash);
    const departments = new DepartmentRepository(f.db as never);
    expect(await inTenant(() => departments.findById('dept-b'))).toBeNull();
    for (const invoke of [
      () => f.citizens.findById('a'),
      () => f.citizens.updateLeadStatus('a', 'converted'),
      () => departments.listActive(10),
      () => departments.findByIds([]),
    ])
      await expect(
        Promise.resolve().then(async () => {
          await invoke();
        }),
      ).rejects.toMatchObject({
        code: 'TENANT_CONTEXT_MISSING',
        message: 'A tenant context is required for this operation',
      });
    expect(f.digest()).toBe(hash);
  });
  test('S1 standard and reserved runner paths forward the full server context', async () => {
    const internal = { execute: jest.fn(async () => ({ ok: true })) };
    const logger = {
      startToolCall: jest.fn(async () => 'call'),
      completeToolCall: jest.fn(async () => undefined),
      failToolCall: jest.fn(async () => undefined),
    };
    const prisma = { aiToolCall: { findFirst: jest.fn(async () => null) } };
    const runner = new ToolRunner(
      internal as never,
      {} as never,
      logger as never,
      undefined,
      prisma as never,
    );
    for (const [name, effectClass] of [
      ['validateNeighborhood', 'verified_read'],
      ['upsertContactProfile', 'non_idempotent_write'],
    ] as const) {
      const tool = {
        id: name,
        name,
        internalKey: name,
        kind: 'internal',
        timeoutMs: 1000,
        allowlistDomains: [],
        description: '',
        effectClass,
      };
      await inTenant(() =>
        runner.execute(
          'run',
          { id: 'c', name, input: { phone: 'spoof' } },
          [tool] as never,
          session,
        ),
      );
      expect(internal.execute).toHaveBeenLastCalledWith(name, { phone: 'spoof' }, session);
    }
    expect(prisma.aiToolCall.findFirst).toHaveBeenCalledTimes(1);
  });
  test('S1-S5 catalog exposes only safe schemas and refuses unregistered keys', async () => {
    const keys = {
      upsertContactProfile: [
        'name',
        'lastName',
        'neighborhood',
        'codigoPostal',
        'email',
        'interests',
        'consentGiven',
      ],
      confirmContactRegistration: [],
      tagContact: ['tags'],
      assignDepartment: ['departmentSlug'],
      escalateToHuman: ['reason'],
      closeTicket: ['reason', 'summary'],
      createLead: ['intentType', 'summary', 'items', 'estimatedBudget', 'preferredContactTime'],
      searchCatalog: ['query', 'category', 'maxPrice', 'onlyInStock', 'limit'],
      searchKnowledgeBase: ['query', 'category', 'limit'],
      validateNeighborhood: ['query', 'codigoPostal'],
      search_products: ['q', 'in_stock_only', 'limit', 'offset'],
      get_product_detail: ['product_id', 'sku'],
      search_contacts: ['q', 'phone', 'email', 'limit', 'offset'],
      create_contact: ['name', 'phone', 'email', 'custom_fields'],
      list_orders: ['contact_id', 'status', 'limit', 'offset'],
      get_order_detail: ['order_id'],
      cancel_order: ['order_id'],
      get_board_schema: ['boardId'],
      list_board_items: [
        'boardId',
        'q',
        'filters',
        'expand_relations',
        'sort',
        'viewId',
        'recordIds',
        'pageSize',
        'page',
        'limit',
        'offset',
      ],
      create_board_item: ['boardId', 'title', 'values', 'position', 'upsertEnumOptions'],
      update_board_item: [
        'boardId',
        'itemId',
        'title',
        'values',
        'position',
        'upsertEnumOptions',
        'expectedRevision',
      ],
      delete_board_item: ['boardId', 'itemId'],
      create_order: ['contactId', 'items', 'notes'],
      adjust_stock: ['productId', 'delta', 'reason', 'notes'],
    };
    expect(Object.keys(INTERNAL_TOOL_CATALOG).sort()).toEqual(Object.keys(keys).sort());
    for (const [key, fields] of Object.entries(keys)) {
      const schema = INTERNAL_TOOL_CATALOG[key as keyof typeof INTERNAL_TOOL_CATALOG]
        .inputSchema as { properties: Row };
      expect(Object.keys(schema.properties).sort()).toEqual(fields.sort());
    }
    const f = fixture();
    await expect(inTenant(() => f.runner.execute('unregisteredTool', {}, session))).rejects.toThrow(
      'Unknown internal tool key: unregisteredTool',
    );
  });
  test('S1 registry never exposes stale model-owned identity schemas', async () => {
    const registry = new ToolRegistry({
      aiTopicTool: {
        findMany: async () => [
          {
            tool: {
              id: 'old',
              name: 'closeTicket',
              internalKey: 'closeTicket',
              kind: 'internal',
              tenantId: null,
              type: 'internal',
              config: {
                inputSchema: { type: 'object', properties: { conversationId: { type: 'string' } } },
              },
              timeoutMs: 1000,
              allowlistDomains: [],
            },
          },
        ],
      },
    } as never);
    const [tool] = await inTenant(() => registry.getToolsForTopic('topic'));
    expect(tool.name).toBe('closeTicket');
    expect(Object.keys((tool.inputSchema as { properties: Row }).properties).sort()).toEqual([
      'reason',
      'summary',
    ]);
  });
});
