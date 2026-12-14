const uuid = { type: 'string', format: 'uuid' };
const dateTime = { type: 'string', format: 'date-time' };
const color = { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' };
const status = { type: 'string', enum: ['pending', 'active', 'inactive', 'suspended'] };
const slug = { type: 'string', minLength: 1, maxLength: 100, example: 'acme' };
const logo = { type: 'string', format: 'binary', description: 'PNG, JPEG or WebP; at most 2 MiB' };
const colors = { primaryColor: color, secondaryColor: color };
const commercial = {
  name: { type: 'string', maxLength: 150 },
  contactEmail: { type: 'string', format: 'email', maxLength: 254 },
  contactPhone: {
    type: 'string',
    maxLength: 30,
    description: 'Send an empty string on PATCH to clear it',
  },
  timezone: { type: 'string', example: 'America/Mexico_City' },
  currency: { type: 'string', example: 'MXN' },
};
const create = {
  ...commercial,
  slug,
  /** Owner display name; `contactEmail` is the Owner's email. */
  ownerFullName: { type: 'string', minLength: 1, maxLength: 255 },
  timezone: { ...commercial.timezone, default: 'America/Mexico_City' },
  currency: { ...commercial.currency, default: 'MXN' },
  primaryColor: { ...color, default: '#2563EB' },
  secondaryColor: { ...color, default: '#0F172A' },
};
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: Record<string, unknown>, required?: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required ? { required } : {}),
});
const core = { id: uuid, name: commercial.name, slug, createdAt: dateTime };
const brandProperties = { ...colors, logoUrl: { type: 'string', format: 'uri' } };
const requiredTenant = ['id', 'name', 'slug', 'status', 'branding', 'createdAt'];
const creationRequired = ['name', 'slug', 'contactEmail', 'ownerFullName'];
const invitationStatus = {
  type: 'string',
  enum: ['sent', 'pending', 'failed', 'not_required'],
};
const onboarding = object(
  {
    accountStatus: { type: 'string', enum: ['pending_activation', 'active'] },
    invitationStatus,
    ownerEmail: { type: 'string', format: 'email' },
  },
  ['accountStatus', 'invitationStatus', 'ownerEmail'],
);
const tenantContextProperties = {
  requestId: uuid,
  actorType: { type: 'string', enum: ['user'] },
  userId: uuid,
  membershipId: uuid,
  membershipStatus: { type: 'string', enum: ['active'] },
  tenantId: uuid,
  tenantSlug: slug,
  roles: { type: 'array', items: ref('TenantRoleContext') },
  permissions: { type: 'array', items: { type: 'string' } },
  operationalModulesEnabled: { type: 'boolean', enum: [false] },
  capabilities: ref('TenantCapabilities'),
  branding: ref('TenantWorkspaceBranding'),
};
const tenantContextRequired = [
  'requestId',
  'actorType',
  'userId',
  'membershipId',
  'membershipStatus',
  'tenantId',
  'tenantSlug',
  'roles',
  'permissions',
  'operationalModulesEnabled',
  'capabilities',
  'branding',
];

export const tenantSchemas = {
  TenantCapabilities: object(
    {
      crm: { type: 'boolean' },
      tickets: { type: 'boolean' },
      campaigns: { type: 'boolean' },
      templates: { type: 'boolean' },
      messagingRead: { type: 'boolean' },
      messagingInbound: { type: 'boolean' },
      messagingOutbound: { type: 'boolean' },
      messagingMedia: { type: 'boolean' },
      messagingRealtime: { type: 'boolean' },
    },
    [
      'crm',
      'tickets',
      'campaigns',
      'templates',
      'messagingRead',
      'messagingInbound',
      'messagingOutbound',
      'messagingMedia',
      'messagingRealtime',
    ],
  ),
  TenantCapabilityRow: object(
    {
      capability: {
        type: 'string',
        enum: [
          'crm',
          'tickets',
          'campaigns',
          'templates',
          'messaging_read',
          'messaging_inbound',
          'messaging_outbound',
          'messaging_media',
          'messaging_realtime',
        ],
      },
      enabled: { type: 'boolean' },
      globallyAvailable: { type: 'boolean' },
      effectivelyEnabled: { type: 'boolean' },
      enabledAt: { ...dateTime, nullable: true },
      enabledBy: { ...uuid, nullable: true },
      reason: { type: 'string', nullable: true, maxLength: 500 },
    },
    ['capability', 'enabled', 'globallyAvailable', 'effectivelyEnabled'],
  ),
  TenantCapabilityChange: object(
    {
      tenantId: uuid,
      capability: { type: 'string' },
      enabled: { type: 'boolean' },
      previousEnabled: { type: 'boolean' },
      changed: { type: 'boolean' },
    },
    ['tenantId', 'capability', 'enabled', 'previousEnabled', 'changed'],
  ),
  TenantReceipt: object(
    {
      ...core,
      status: { type: 'string', enum: ['pending'] },
      branding: object(brandProperties, ['primaryColor', 'secondaryColor']),
      onboarding: ref('TenantOnboarding'),
    },
    [...requiredTenant, 'onboarding'],
  ),
  TenantOnboarding: onboarding,
  OwnerTenant: object(
    {
      tenant: object({ ...core, status }, ['id', 'name', 'slug', 'status', 'createdAt']),
      branding: object(brandProperties, ['primaryColor', 'secondaryColor']),
      owner: object(
        {
          fullName: { type: 'string' },
          email: { type: 'string', format: 'email' },
        },
        ['fullName', 'email'],
      ),
      accountStatus: { type: 'string', enum: ['pending_activation', 'active'] },
    },
    ['tenant', 'branding', 'owner', 'accountStatus'],
  ),
  TenantRoleContext: object(
    {
      id: uuid,
      name: { type: 'string' },
      slug: { type: 'string' },
    },
    ['id', 'name', 'slug'],
  ),
  TenantWorkspaceBranding: object(brandProperties, ['primaryColor', 'secondaryColor']),
  TenantWorkspaceSummary: object(
    {
      id: uuid,
      name: commercial.name,
      slug,
      status,
      membershipId: uuid,
      membershipStatus: {
        type: 'string',
        enum: ['pending', 'active', 'inactive', 'suspended'],
      },
      roles: { type: 'array', items: ref('TenantRoleContext') },
      permissions: { type: 'array', items: { type: 'string' } },
      selectable: { type: 'boolean' },
      operationalModulesEnabled: { type: 'boolean', enum: [false] },
      capabilities: ref('TenantCapabilities'),
      branding: ref('TenantWorkspaceBranding'),
    },
    [
      'id',
      'name',
      'slug',
      'status',
      'membershipId',
      'membershipStatus',
      'roles',
      'permissions',
      'selectable',
      'operationalModulesEnabled',
      'capabilities',
      'branding',
    ],
  ),
  TenantWorkspaceList: object(
    { tenants: { type: 'array', items: ref('TenantWorkspaceSummary') } },
    ['tenants'],
  ),
  TenantOnboardingContext: object(
    {
      ...tenantContextProperties,
      kind: { type: 'string', enum: ['onboarding'] },
      tenantStatus: { type: 'string', enum: ['pending'] },
    },
    [...tenantContextRequired, 'kind', 'tenantStatus'],
  ),
  ActiveTenantContext: object(
    {
      ...tenantContextProperties,
      kind: { type: 'string', enum: ['tenant'] },
      tenantStatus: { type: 'string', enum: ['active'] },
    },
    [...tenantContextRequired, 'kind', 'tenantStatus'],
  ),
  TenantContext: {
    oneOf: [ref('TenantOnboardingContext'), ref('ActiveTenantContext')],
    discriminator: { propertyName: 'kind' },
  },
  Tenant: object(
    {
      ...commercial,
      ...core,
      status,
      ownerId: uuid,
      updatedAt: dateTime,
      branding: ref('TenantBranding'),
    },
    [...requiredTenant, 'contactEmail', 'timezone', 'currency', 'updatedAt'],
  ),
  TenantBranding: object({ ...brandProperties, updatedAt: dateTime }, [
    'primaryColor',
    'secondaryColor',
    'updatedAt',
  ]),
  TenantPage: object(
    {
      tenants: { type: 'array', items: ref('Tenant') },
      meta: object(
        {
          count: { type: 'integer', minimum: 0 },
          hasNextPage: { type: 'boolean' },
          nextCursor: uuid,
        },
        ['count', 'hasNextPage'],
      ),
    },
    ['tenants', 'meta'],
  ),
  TenantOutboundSendResult: object(
    {
      messageId: uuid,
      outboxEventId: uuid,
      isReplay: { type: 'boolean' },
    },
    ['messageId', 'outboxEventId', 'isReplay'],
  ),
  TenantBulkJobAccepted: object(
    {
      job_id: uuid,
      total: { type: 'integer', minimum: 1 },
    },
    ['job_id', 'total'],
  ),
  TenantBulkJob: object(
    {
      id: uuid,
      actorId: uuid,
      tenantId: { ...uuid, nullable: true },
      membershipId: { ...uuid, nullable: true },
      requestKey: uuid,
      payloadHash: { type: 'string' },
      createdAt: dateTime,
      counts: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
      total: { type: 'integer', minimum: 0 },
    },
    ['id', 'actorId', 'tenantId', 'requestKey', 'createdAt', 'counts', 'total'],
  ),
  TenantBulkJobPage: object(
    {
      items: { type: 'array', items: ref('TenantBulkJob') },
      nextCursor: { ...uuid, nullable: true },
    },
    ['items', 'nextCursor'],
  ),
  TenantBulkItem: object(
    {
      id: uuid,
      jobId: uuid,
      conversationId: uuid,
      status: {
        type: 'string',
        enum: ['pending', 'running', 'succeeded', 'failed', 'uncertain', 'blocked', 'deferred'],
      },
      error: { type: 'string', nullable: true },
      attempts: { type: 'integer', minimum: 0 },
      result: { type: 'object', nullable: true },
      claimedAt: { ...dateTime, nullable: true },
      finishedAt: { ...dateTime, nullable: true },
    },
    ['id', 'jobId', 'conversationId', 'status', 'attempts'],
  ),
  TenantBulkItemPage: object(
    {
      items: { type: 'array', items: ref('TenantBulkItem') },
      nextCursor: { ...uuid, nullable: true },
    },
    ['items', 'nextCursor'],
  ),
  TenantTicket: object(
    {
      id: uuid,
      folio: { type: 'string' },
      conversationId: uuid,
      citizenId: uuid,
      citizenName: { type: 'string', nullable: true },
      citizenPhone: { type: 'string', nullable: true },
      channel: { type: 'string', nullable: true },
      flowState: { type: 'string', nullable: true },
      conversationStatus: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] },
      priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
      source: { type: 'string', enum: ['WHATSAPP', 'WEB', 'OTHER'] },
      departmentSlug: { type: 'string', nullable: true },
      assignedUserId: { ...uuid, nullable: true },
      assigneeEligibility: {
        type: 'object',
        nullable: true,
        description:
          'Derived on read from the current membership/user state. Never stored, and never an authorization: a suspended assignee remains visible for traceability but is ineligible.',
        properties: {
          eligible: { type: 'boolean' },
          reason: {
            type: 'string',
            nullable: true,
            enum: ['NOT_A_MEMBER', 'USER_INACTIVE', 'MEMBERSHIP_INACTIVE'],
          },
        },
        required: ['eligible'],
      },
      title: { type: 'string', nullable: true },
      description: { type: 'string', nullable: true },
      closeReason: { type: 'string', nullable: true },
      closeSummary: { type: 'string', nullable: true },
      closedAt: { ...dateTime, nullable: true },
      createdAt: dateTime,
      updatedAt: dateTime,
    },
    ['id', 'folio', 'conversationId', 'citizenId', 'status', 'priority', 'source', 'createdAt', 'updatedAt'],
  ),
  TenantTicketPage: object(
    {
      data: { type: 'array', items: ref('TenantTicket') },
      pagination: object(
        {
          totalItems: { type: 'integer', minimum: 0 },
          totalPages: { type: 'integer', minimum: 1 },
          currentPage: { type: 'integer', minimum: 1 },
          itemsPerPage: { type: 'integer', minimum: 1 },
          hasNextPage: { type: 'boolean' },
          hasPrevPage: { type: 'boolean' },
        },
        ['totalItems', 'totalPages', 'currentPage', 'itemsPerPage', 'hasNextPage', 'hasPrevPage'],
      ),
    },
    ['data', 'pagination'],
  ),
  AiExecutionAdmission: object(
    {
      executionId: uuid,
      status: { type: 'string', enum: ['pending', 'running', 'completed', 'failed', 'skipped'] },
      correlationId: { type: 'string', nullable: true },
      replay: { type: 'boolean' },
      statusUrl: { type: 'string' },
    },
    ['executionId', 'status', 'correlationId', 'replay', 'statusUrl'],
  ),
  AiExecutionStatus: object(
    {
      executionId: uuid,
      status: { type: 'string', enum: ['pending', 'running', 'completed', 'failed', 'skipped'] },
      stopReason: { type: 'string', nullable: true },
      createdAt: dateTime,
      finishedAt: { ...dateTime, nullable: true },
      correlationId: { type: 'string', nullable: true },
      sourceMessageId: uuid,
      statusUrl: { type: 'string' },
    },
    [
      'executionId',
      'status',
      'stopReason',
      'createdAt',
      'finishedAt',
      'correlationId',
      'sourceMessageId',
      'statusUrl',
    ],
  ),
  AiExecutionResult: object(
    {
      executionId: uuid,
      status: { type: 'string', enum: ['pending', 'running', 'completed', 'failed', 'skipped'] },
      stopReason: { type: 'string', nullable: true },
      finishedAt: { ...dateTime, nullable: true },
      summary: { type: 'string', nullable: true, maxLength: 500 },
      truncated: { type: 'boolean' },
    },
    ['executionId', 'status', 'stopReason', 'finishedAt', 'summary', 'truncated'],
  ),
  AiExecutionCancellation: object(
    {
      executionId: uuid,
      status: { type: 'string', enum: ['pending', 'running', 'completed', 'failed', 'skipped'] },
      stopReason: { type: 'string', nullable: true },
      accepted: { type: 'boolean' },
    },
    ['executionId', 'status', 'stopReason', 'accepted'],
  ),
  WorkflowDefinition: object(
    {
      id: uuid,
      name: { type: 'string', maxLength: 150 },
      slug: { type: 'string', maxLength: 100 },
      description: { type: 'string', nullable: true },
      status: { type: 'string', enum: ['active', 'inactive'] },
      publishedVersionId: { ...uuid, nullable: true },
      createdAt: dateTime,
      updatedAt: dateTime,
    },
    ['id', 'name', 'slug', 'description', 'status', 'publishedVersionId', 'createdAt', 'updatedAt'],
  ),
  WorkflowVersion: object(
    {
      id: uuid,
      definitionId: uuid,
      version: { type: 'integer', minimum: 1 },
      status: { type: 'string', enum: ['draft', 'published'] },
      graph: { type: 'object', description: 'Closed declarative DAG. Never executed by configuration.' },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      references: { type: 'object' },
      digest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      publishedAt: { ...dateTime, nullable: true },
      createdAt: dateTime,
    },
    [
      'id',
      'definitionId',
      'version',
      'status',
      'graph',
      'inputSchema',
      'outputSchema',
      'references',
      'digest',
      'publishedAt',
      'createdAt',
    ],
  ),
  WorkflowExecution: object(
    {
      id: uuid,
      definitionId: uuid,
      workflowVersionId: uuid,
      versionDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      principalKind: { type: 'string', enum: ['human_initiated'] },
      triggerIdentity: { type: 'string' },
      correlationId: uuid,
      status: {
        type: 'string',
        enum: ['pending', 'running', 'succeeded', 'failed', 'cancelled', 'revoked', 'blocked'],
      },
      stopReason: { type: 'string', nullable: true },
      deadlineAt: { ...dateTime, nullable: true },
      startedAt: { ...dateTime, nullable: true },
      finishedAt: { ...dateTime, nullable: true },
      createdAt: dateTime,
    },
    [
      'id',
      'definitionId',
      'workflowVersionId',
      'versionDigest',
      'principalKind',
      'triggerIdentity',
      'correlationId',
      'status',
      'stopReason',
      'deadlineAt',
      'startedAt',
      'finishedAt',
      'createdAt',
    ],
  ),
  WorkflowExecutionStep: object(
    {
      stepId: { type: 'string' },
      type: {
        type: 'string',
        enum: [
          'validate_input',
          'transform_data',
          'condition',
          'ai_execution',
          'domain_tool',
          'wait_for_event',
          'finish',
        ],
      },
      status: {
        type: 'string',
        enum: ['pending', 'ready', 'running', 'waiting', 'succeeded', 'skipped', 'failed', 'uncertain', 'blocked', 'cancelled'],
      },
      attemptCount: { type: 'integer', minimum: 0 },
      failureCount: { type: 'integer', minimum: 0 },
      maxAttempts: { type: 'integer', minimum: 1 },
      blockReason: { type: 'string', nullable: true },
      decision: {
        type: 'object',
        nullable: true,
        description: 'Persisted condition decision: branch, selected step id and result.',
      },
      outputHash: { type: 'string', nullable: true },
      startedAt: { ...dateTime, nullable: true },
      finishedAt: { ...dateTime, nullable: true },
    },
    ['stepId', 'type', 'status', 'attemptCount', 'failureCount', 'maxAttempts', 'outputHash'],
  ),
  WorkflowExecutionResult: object(
    {
      executionId: uuid,
      status: { type: 'string' },
      result: { type: 'object', nullable: true },
      resultHash: { type: 'string', nullable: true },
      finishedAt: { ...dateTime, nullable: true },
    },
    ['executionId', 'status', 'result', 'resultHash', 'finishedAt'],
  ),
  WorkflowWait: object(
    {
      id: uuid,
      stepId: { type: 'string' },
      status: { type: 'string', enum: ['waiting', 'consumed', 'expired', 'cancelled', 'revoked'] },
      eventType: { type: 'string' },
      expiresAt: dateTime,
      consumedAt: { ...dateTime, nullable: true },
      createdAt: dateTime,
    },
    ['id', 'stepId', 'status', 'eventType', 'expiresAt', 'consumedAt', 'createdAt'],
  ),
};

const json = (schema: object) => ({ 'application/json': { schema } });
const multipart = (schema: object) => ({ 'multipart/form-data': { schema } });
const jsonResponse = (description: string, schema: object) => ({
  description,
  content: json(schema),
});
const error = (description: string) => ({
  description,
  content: json({
    type: 'object',
    required: ['error'],
    properties: {
      success: { type: 'boolean', enum: [false] },
      code: { type: 'string' },
      error: { type: 'string' },
      issues: {
        type: 'array',
        items: object({ path: { type: 'string' }, message: { type: 'string' } }),
      },
    },
  }),
});
const badRequest = error('Invalid fields, file or multipart body');
const failed = error('Internal error');
const uploads = {
  413: error('File or body too large'),
  415: error('Unsupported file format or request encoding'),
};
const conflict = error(
  'Slug already in use (TENANT_SLUG_TAKEN) or email already belongs to an account (OWNER_EMAIL_IN_USE)',
);
const adminErrors = {
  400: badRequest,
  401: error('Authentication required'),
  403: error('SUPER_ADMIN required'),
  500: failed,
};
const resourceErrors = { ...adminErrors, 404: error('Tenant not found') };
const publicErrors = {
  400: badRequest,
  429: error('Rate limit reached'),
  500: failed,
  503: error('Public registration disabled'),
};
const publicOperation = { tags: ['Tenants'], security: [] };
const admin = { tags: ['Tenants'], security: [{ bearerAuth: [] }] };
const id = [{ name: 'id', in: 'path', required: true, schema: uuid }];
const tenantHeader = [
  { name: 'X-Tenant-ID', in: 'header', required: true, schema: uuid },
];
const body = (content: object) => ({ required: true, content });
const tenant = jsonResponse('Tenant', ref('Tenant'));
const branding = jsonResponse('Tenant branding', ref('TenantBranding'));

export const tenantPaths = {
  '/api/v1/public/tenant-logos/tenants/{id}/branding/{asset}.webp': {
    get: {
      ...publicOperation,
      summary: 'Read a currently referenced logo (local storage only)',
      parameters: [...id, { name: 'asset', in: 'path', required: true, schema: uuid }],
      responses: {
        200: {
          description: 'WebP logo',
          content: { 'image/webp': { schema: { type: 'string', format: 'binary' } } },
        },
        404: error('Logo not found'),
        500: failed,
      },
    },
  },
  '/api/v1/public/tenants/check-slug': {
    get: {
      ...publicOperation,
      summary: 'Check slug availability',
      description: 'Informational check only; reserved slugs are unavailable.',
      parameters: [
        { name: 'slug', in: 'query', required: true, schema: { ...slug, maxLength: 200 } },
      ],
      responses: {
        200: jsonResponse(
          'Availability',
          object({ slug, available: { type: 'boolean' } }, ['slug', 'available']),
        ),
        ...publicErrors,
      },
    },
  },
  '/api/v1/public/tenants': {
    post: {
      ...publicOperation,
      summary: 'Register a tenant and provision its Owner account',
      description:
        'Creates a pending tenant, branding and an inactive Owner account. No password is accepted; an activation invitation is created and its delivery is reported as sent, pending or failed. The Owner sets the definitive password through the single-use activation link. This does not enable operational modules. The response never includes secrets, tokens, temporary passwords or session data.',
      requestBody: body(multipart(object({ ...create, logo }, creationRequired))),
      responses: {
        201: jsonResponse('Public registration receipt', ref('TenantReceipt')),
        ...publicErrors,
        ...uploads,
        409: conflict,
      },
    },
  },
  '/api/v1/public/tenants/resend-invitation': {
    post: {
      ...publicOperation,
      summary: 'Request a new Owner activation email',
      description:
        'Always returns the same generic response. Eligible inactive legacy Owners receive a fresh single-use invitation; previous invitations are revoked. Rate limited per connection peer.',
      requestBody: body(
        json(object({ email: { type: 'string', format: 'email', maxLength: 254 } }, ['email'])),
      ),
      responses: {
        202: jsonResponse(
          'Generic acknowledgement',
          object({ message: { type: 'string' } }, ['message']),
        ),
        ...publicErrors,
      },
    },
  },
  '/api/v1/owner/tenant': {
    get: {
      tags: ['Tenants'],
      security: [{ bearerAuth: [] }],
      summary: "Read the authenticated Owner's own tenant and branding",
      description:
        'The tenant is resolved from the session user and an active membership in PostgreSQL. No tenant id is accepted, so a client cannot read another tenant. Owners have no platform roles.',
      responses: {
        200: jsonResponse('Owner tenant context', ref('OwnerTenant')),
        401: error('Authentication required'),
        403: error('The session user does not own a tenant'),
        500: failed,
      },
    },
  },
  '/api/v1/auth/tenants': {
    get: {
      tags: ['Authentication'],
      security: [{ bearerAuth: [] }],
      summary: 'List workspaces associated with the authenticated identity',
      description:
        'Returns only this identity’s memberships and safe branding metadata. Suspended or pending memberships are shown as status but cannot select a workspace. No operational module is enabled by this response.',
      responses: {
        200: jsonResponse('Authorized workspace memberships', ref('TenantWorkspaceList')),
        401: error('Authentication required or user inactive'),
        500: failed,
      },
    },
  },
  '/api/v1/auth/tenant/select': {
    post: {
      tags: ['Authentication'],
      security: [{ bearerAuth: [] }],
      summary: 'Request a tenant context for an authorized membership',
      description:
        'tenantId is only a context request. The server re-reads the active user, membership, tenant status and tenant-scoped permissions on every selection. The result is not persisted in the JWT and does not enable legacy operational modules.',
      requestBody: body(json(object({ tenantId: uuid }, ['tenantId']))),
      responses: {
        200: jsonResponse('Onboarding or disabled operational context', ref('TenantContext')),
        400: badRequest,
        401: error('Authentication required or user inactive'),
        403: error('Workspace access denied'),
      },
    },
  },
  '/api/v1/auth/tenant/context': {
    get: {
      tags: ['Authentication'],
      security: [{ bearerAuth: [] }],
      summary: 'Resolve a tenant context for this request',
      description:
        'X-Tenant-ID is a context request only. Membership and tenant state are revalidated in PostgreSQL for every request. Operational modules remain disabled until separately isolated.',
      parameters: [{ name: 'X-Tenant-ID', in: 'header', required: true, schema: uuid }],
      responses: {
        200: jsonResponse('Onboarding or disabled operational context', ref('TenantContext')),
        400: badRequest,
        401: error('Authentication required or user inactive'),
        403: error('Workspace access denied'),
      },
    },
  },
  '/api/v1/tenants': {
    post: {
      ...admin,
      summary: 'Create a pending tenant and provision its tenant-scoped Owner',
      requestBody: body({
        ...json(object(create, creationRequired)),
        ...multipart(object({ ...create, logo }, creationRequired)),
      }),
      responses: { 201: tenant, ...adminErrors, ...uploads, 409: conflict },
    },
    get: {
      ...admin,
      summary: 'List tenants as platform admin',
      parameters: [
        { name: 'cursor', in: 'query', schema: uuid },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
        { name: 'search', in: 'query', schema: { type: 'string', maxLength: 100 } },
        { name: 'status', in: 'query', schema: status },
      ],
      responses: {
        200: jsonResponse('Cursor-paginated tenants', ref('TenantPage')),
        ...adminErrors,
      },
    },
  },
  '/api/v1/tenants/{id}': {
    parameters: id,
    get: { ...admin, summary: 'Get tenant', responses: { 200: tenant, ...resourceErrors } },
    patch: {
      ...admin,
      summary: 'Update tenant commercial information',
      requestBody: body(json(object(commercial))),
      responses: { 200: tenant, ...resourceErrors },
    },
  },
  '/api/v1/tenants/{id}/status': {
    parameters: id,
    patch: {
      ...admin,
      summary: 'Change administrative status without provisioning access',
      requestBody: body(json(object({ status }, ['status']))),
      responses: { 200: tenant, ...resourceErrors },
    },
  },
  '/api/v1/tenants/{id}/branding': {
    parameters: id,
    get: {
      ...admin,
      summary: 'Get tenant branding',
      responses: { 200: branding, ...resourceErrors },
    },
    patch: {
      ...admin,
      summary: 'Update tenant colors',
      requestBody: body(json(object(colors))),
      responses: { 200: branding, ...resourceErrors },
    },
  },
  '/api/v1/tenants/{id}/branding/logo': {
    parameters: id,
    put: {
      ...admin,
      summary: 'Upload or replace the logo',
      requestBody: body(multipart(object({ logo }, ['logo']))),
      responses: { 200: branding, ...resourceErrors, ...uploads },
    },
    delete: {
      ...admin,
      summary: 'Remove the logo',
      responses: { 204: { description: 'Logo removed or already absent' }, ...resourceErrors },
    },
  },
  '/api/v1/tenant/messaging/conversations/{id}/messages': {
    parameters: id,
    post: {
      tags: ['Tenant messaging'],
      security: [{ bearerAuth: [] }],
      summary: 'Send an outbound text message (gated capability)',
      description:
        'Requires tenant.messaging.send AND server-side module availability ' +
        '(TENANT_OUTBOUND_MESSAGING_ENABLED). The tenant is derived from the ' +
        'authenticated X-Tenant-ID context, never from the body. Persists the ' +
        'message and its outbox intent in one transaction; the provider call is ' +
        'performed asynchronously by the tenant-aware worker.',
      parameters: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: { type: 'string', minLength: 8, maxLength: 200 },
        },
      ],
      requestBody: body(
        json(object({ body: { type: 'string', minLength: 1, maxLength: 4096 } }, ['body'])),
      ),
      responses: {
        201: jsonResponse('Outbound intent created', ref('TenantOutboundSendResult')),
        200: jsonResponse('Idempotent replay', ref('TenantOutboundSendResult')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, send permission or module availability denied'),
        404: error('Conversation not found in the authorized tenant'),
        409: error('Line unavailable or idempotency key reused'),
        422: badRequest,
        500: failed,
      },
    },
  },
  '/api/v1/tenant/bulk': {
    post: {
      tags: ['Tenant bulk actions'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a tenant-owned bulk job',
      description:
        'Requires the operation permission (tenant.messaging.send for send_message, ' +
        'tenant.tickets.manage for close_tickets) and the corresponding capability. ' +
        'Bot operations are rejected until Phase 2.8. The tenant and actor are ' +
        'derived from the authenticated context, never from the body.',
      parameters: [
        {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          schema: uuid,
        },
      ],
      requestBody: body(
        json(
          object({
            action: { type: 'string', enum: ['send_message', 'close_tickets'] },
            conversation_ids: { type: 'array', items: uuid, minItems: 1, maxItems: 500 },
            message: { type: 'string', minLength: 1, maxLength: 1000 },
          }),
        ),
      ),
      responses: {
        202: jsonResponse('Job accepted', ref('TenantBulkJobAccepted')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, permission or capability denied'),
        409: error('Operation blocked or idempotency key reused'),
        500: failed,
      },
    },
    get: {
      tags: ['Tenant bulk actions'],
      security: [{ bearerAuth: [] }],
      summary: 'List the actor bulk jobs in the authorized tenant',
      parameters: [
        { name: 'cursor', in: 'query', schema: uuid },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
      ],
      responses: {
        200: jsonResponse('Owner-scoped bulk jobs', ref('TenantBulkJobPage')),
        401: error('Authentication required'),
        403: error('Tenant context or permission denied'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/bulk/{jobId}': {
    parameters: [{ name: 'jobId', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant bulk actions'],
      security: [{ bearerAuth: [] }],
      summary: 'Get one owned bulk job with status counts',
      responses: {
        200: jsonResponse('Bulk job', ref('TenantBulkJob')),
        401: error('Authentication required'),
        403: error('Tenant context or permission denied'),
        404: error('Job not found in the authorized tenant'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/bulk/{jobId}/items': {
    parameters: [{ name: 'jobId', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant bulk actions'],
      security: [{ bearerAuth: [] }],
      summary: 'List item results of one owned bulk job',
      parameters: [
        { name: 'cursor', in: 'query', schema: uuid },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
        },
      ],
      responses: {
        200: jsonResponse('Item results', ref('TenantBulkItemPage')),
        401: error('Authentication required'),
        403: error('Tenant context or permission denied'),
        404: error('Job not found in the authorized tenant'),
        500: failed,
      },
    },
  },
  '/api/v1/tenants/{id}/capabilities': {
    parameters: id,
    get: {
      ...admin,
      summary: 'List per-tenant capabilities (platform admin only)',
      description:
        'SUPER_ADMIN only. Returns capability state, never tenant data. Absence of ' +
        'a row means disabled; a disabled global gate overrides the tenant row.',
      responses: {
        200: jsonResponse(
          'Capability state',
          object(
            {
              capabilities: { type: 'array', items: ref('TenantCapabilityRow') },
            },
            ['capabilities'],
          ),
        ),
        ...resourceErrors,
      },
    },
  },
  '/api/v1/tenants/{id}/capabilities/{capability}': {
    parameters: [
      ...id,
      { name: 'capability', in: 'path', required: true, schema: { type: 'string' } },
    ],
    put: {
      ...admin,
      summary: 'Enable or disable one tenant capability (audited)',
      description:
        'SUPER_ADMIN only. Idempotent; records actor, previous state, new state ' +
        'and reason in the audit log. A tenant Owner can never call this.',
      requestBody: body(
        json(
          object(
            { enabled: { type: 'boolean' }, reason: { type: 'string', maxLength: 500 } },
            ['enabled'],
          ),
        ),
      ),
      responses: {
        200: jsonResponse('Applied state', ref('TenantCapabilityChange')),
        ...resourceErrors,
        409: error('Tenant is not active'),
      },
    },
  },
  '/api/v1/tenant/messaging/conversations/{id}/attachments/{attachmentId}/content': {
    parameters: [
      ...id,
      { name: 'attachmentId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant messaging'],
      security: [{ bearerAuth: [] }],
      summary: 'Download a tenant-owned attachment (gated capability)',
      description:
        'Requires tenant.messaging.read, the messaging.media tenant capability and ' +
        'the attachment to belong to the authorized tenant. The storage key is read ' +
        'from the database, never from the client. Foreign or absent resources ' +
        'share one opaque 404.',
      parameters: [
        { name: 'download', in: 'query', required: false, schema: { type: 'string', enum: ['1'] } },
      ],
      responses: {
        307: { description: 'Redirect to a short-lived signed URL' },
        401: error('Authentication required'),
        403: error('Tenant context, permission or media capability denied'),
        404: error('Attachment not found in the authorized tenant'),
      },
    },
  },
  '/api/v1/tenant/crm/contacts': {
    get: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'List contacts of the authorized tenant',
      description:
        'Requires tenant.crm.read and the crm capability. X-Tenant-ID is a context ' +
        'request only; membership, tenant status, capability and permission are ' +
        'revalidated server-side. Search, filters and pagination only narrow the ' +
        'authorized partition.',
      parameters: [
        ...tenantHeader,
        { name: 'cursor', in: 'query', required: false, schema: uuid },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100 } },
        { name: 'search', in: 'query', required: false, schema: { type: 'string' } },
      ],
      responses: {
        200: jsonResponse('Tenant contacts', object({ citizens: { type: 'array', items: { type: 'object' } }, meta: { type: 'object' } }, ['citizens', 'meta'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
      },
    },
    post: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a contact in the authorized tenant',
      description:
        'Requires tenant.crm.write. Ownership is derived exclusively from the ' +
        'authorized context; a tenantId in the body is ignored. The same phone may ' +
        'exist in another tenant.',
      parameters: tenantHeader,
      requestBody: body(json(object({ phone: { type: 'string' }, name: { type: 'string' }, lastName: { type: 'string' }, email: { type: 'string', format: 'email' } }, ['phone']))),
      responses: {
        201: jsonResponse('Created contact', object({ citizen: { type: 'object' } }, ['citizen'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        409: error('Phone already used in this tenant'),
      },
    },
  },
  '/api/v1/tenant/crm/contacts/{id}': {
    parameters: [...id, ...tenantHeader],
    get: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Read one contact of the authorized tenant',
      description: 'A contact of another tenant is indistinguishable from an absent one (404).',
      responses: {
        200: jsonResponse('Contact', object({ citizen: { type: 'object' } }, ['citizen'])),
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        404: error('Contact not found in the authorized tenant'),
      },
    },
    patch: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Update a contact of the authorized tenant',
      description: 'Requires tenant.crm.write; a foreign id is never updated.',
      requestBody: body(json(object({ name: { type: 'string' }, lastName: { type: 'string' }, email: { type: 'string', format: 'email' }, phone: { type: 'string' } }))),
      responses: {
        200: jsonResponse('Updated contact', object({ citizen: { type: 'object' } }, ['citizen'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        404: error('Contact not found in the authorized tenant'),
      },
    },
    delete: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Delete a contact (blocked while dependencies are not isolated)',
      description:
        'Requires tenant.crm.write. Returns 409 CRM_DELETE_BLOCKED_DEPENDENCY because ' +
        'Citizen owns rows in modules that are not tenant-isolated yet.',
      responses: {
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        409: error('Deletion blocked by non-isolated dependencies'),
      },
    },
  },
  '/api/v1/tenant/crm/tags': {
    get: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'List tags of the authorized tenant',
      parameters: [...tenantHeader, { name: 'cursor', in: 'query', required: false, schema: uuid }],
      responses: {
        200: jsonResponse('Tenant tags', object({ items: { type: 'array', items: { type: 'object' } }, meta: { type: 'object' } }, ['items', 'meta'])),
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
      },
    },
    post: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a tag in the authorized tenant',
      description: 'Requires tenant.crm.write. Names are unique per tenant, not globally.',
      parameters: tenantHeader,
      requestBody: body(json(object({ name: { type: 'string' }, description: { type: 'string' }, color: { type: 'string' } }, ['name']))),
      responses: {
        201: jsonResponse('Created tag', object({ tag: { type: 'object' } }, ['tag'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        409: error('Tag name already used in this tenant'),
      },
    },
  },
  '/api/v1/tenant/crm/departments': {
    get: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'List departments of the authorized tenant',
      parameters: [...tenantHeader, { name: 'cursor', in: 'query', required: false, schema: uuid }],
      responses: {
        200: jsonResponse('Tenant departments', object({ items: { type: 'array', items: { type: 'object' } }, meta: { type: 'object' } }, ['items', 'meta'])),
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
      },
    },
    post: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a department with optional schedule and exceptions',
      description: 'Requires tenant.crm.write. Slug is unique per tenant.',
      parameters: tenantHeader,
      requestBody: body(json(object({ slug: { type: 'string' }, name: { type: 'string' } }, ['slug', 'name']))),
      responses: {
        201: jsonResponse('Created department', object({ department: { type: 'object' } }, ['department'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
        409: error('Department slug already used in this tenant'),
      },
    },
  },
  '/api/v1/tenant/crm/neighborhoods': {
    get: {
      tags: ['Tenant CRM'],
      security: [{ bearerAuth: [] }],
      summary: 'Read the shared geographic catalog',
      description:
        'Neighborhood is a global catalog, not tenant-owned: tenants can read it but the tenant router exposes no mutation.',
      parameters: tenantHeader,
      responses: {
        200: jsonResponse('Shared catalog page', object({ items: { type: 'array', items: { type: 'object' } }, meta: { type: 'object' } }, ['items', 'meta'])),
        401: error('Authentication required'),
        403: error('Tenant context, CRM permission or crm capability denied'),
      },
    },
  },
  '/api/v1/tenant/tickets': {
    get: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'List tickets of the authorized tenant',
      description:
        'Requires tenant.tickets.read and the tickets capability. X-Tenant-ID is a ' +
        'context request only; membership, tenant status, capability and permission ' +
        'are revalidated server-side. Search, filters, sorting and pagination only ' +
        'narrow the authorized partition. Totals are cached per tenant partition.',
      parameters: [
        ...tenantHeader,
        { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 500, default: 1 } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 25 } },
        { name: 'sortBy', in: 'query', required: false, schema: { type: 'string', enum: ['updatedAt', 'createdAt', 'priority'] } },
        { name: 'sort', in: 'query', required: false, schema: { type: 'string', enum: ['asc', 'desc'] } },
        { name: 'citizenId', in: 'query', required: false, schema: uuid },
        { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] } },
        { name: 'priority', in: 'query', required: false, schema: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] } },
        { name: 'departmentSlug', in: 'query', required: false, schema: { type: 'string', maxLength: 100 } },
        { name: 'assignedUserId', in: 'query', required: false, schema: uuid },
        { name: 'search', in: 'query', required: false, schema: { type: 'string', maxLength: 255 } },
      ],
      responses: {
        200: jsonResponse('Tenant tickets', ref('TenantTicketPage')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
    post: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a ticket in the authorized tenant',
      description:
        'Requires tenant.tickets.manage and the tickets capability. Conversation, ' +
        'citizen and department must belong to the authorized tenant; ownership is ' +
        'derived from persisted rows and the scope, never from the body. A tenantId ' +
        'in the body is ignored. One active ticket per conversation is preserved.',
      parameters: tenantHeader,
      requestBody: body(
        json(
          object(
            {
              conversationId: uuid,
              citizenId: uuid,
              title: { type: 'string', maxLength: 255 },
              description: { type: 'string', maxLength: 10000 },
              priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
              source: { type: 'string', enum: ['WHATSAPP', 'WEB', 'OTHER'] },
              departmentSlug: { type: 'string', maxLength: 100 },
            },
            ['conversationId', 'citizenId'],
          ),
        ),
      ),
      responses: {
        201: jsonResponse('Created ticket', object({ ticket: ref('TenantTicket') }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Conversation, citizen or department not found in the authorized tenant'),
        409: error('The conversation already has an active ticket'),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Read one ticket of the authorized tenant',
      description:
        'Requires tenant.tickets.read and the tickets capability. A ticket of ' +
        'another tenant is indistinguishable from an absent one (opaque 404).',
      responses: {
        200: jsonResponse('Ticket detail', object({ ticket: ref('TenantTicket') }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket not found in the authorized tenant'),
      },
    },
    delete: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Blocked: physical ticket deletion',
      description:
        'Tickets are traceability records. Physical deletion is not part of the domain ' +
        'contract and always returns 409 with no write.',
      responses: {
        409: error('TICKET_OPERATION_BLOCKED'),
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/messages': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'List messages associated with an owned ticket',
      description:
        'Requires tenant.tickets.read and the tickets capability. The ticket is ' +
        'resolved inside the ticket scope before any message is read; messages are ' +
        'then filtered by the same tenant. A foreign ticket returns 404.',
      parameters: [
        { name: 'cursor', in: 'query', required: false, schema: uuid },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
      ],
      responses: {
        200: jsonResponse('Ticket messages', object({ items: { type: 'array', items: { type: 'object' } }, meta: { type: 'object' } }, ['items', 'meta'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket not found in the authorized tenant'),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/status': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    patch: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Apply an FSM status transition',
      description:
        'Requires tenant.tickets.manage and the tickets capability. Only transitions ' +
        'allowed by the existing FSM are accepted; closing clears the conversation ' +
        'active-ticket pointer for the same tenant.',
      requestBody: body(
        json(
          object(
            {
              status: { type: 'string', enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] },
              escalationReason: { type: 'string', maxLength: 500 },
            },
            ['status'],
          ),
        ),
      ),
      responses: {
        200: jsonResponse('Updated ticket', object({ ticket: ref('TenantTicket') }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket not found in the authorized tenant'),
        409: error('Invalid ticket transition'),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/close': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Close an owned ticket',
      description:
        'Requires tenant.tickets.manage and the tickets capability. The ticket must ' +
        'exist in the authorized tenant and must not already be closed.',
      requestBody: body(
        json(
          object({
            reason: { type: 'string', maxLength: 50 },
            summary: { type: 'string', maxLength: 2000 },
          }),
        ),
      ),
      responses: {
        200: jsonResponse('Closed ticket', object({ ticket: { type: 'object' } }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket not found in the authorized tenant'),
        409: error('Ticket is already closed'),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/assign': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Assign, reassign or unassign a ticket',
      description:
        'Requires tenant.tickets.manage and the tickets capability. The target user must be ' +
        'active and have an active membership in the ticket tenant; a department must belong ' +
        'to that tenant, be active and be inside its service schedule. `userId: null` ' +
        'unassigns. A read grant never authorizes this write.',
      requestBody: body(
        json(
          object({
            userId: { ...uuid, nullable: true },
            departmentSlug: { type: 'string', maxLength: 100 },
          }),
        ),
      ),
      responses: {
        200: jsonResponse('Assigned ticket', object({ ticket: ref('TenantTicket') }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket or department not found in the authorized tenant'),
        409: error(
          'Assignee not eligible, department inactive/closed, or ticket closed',
        ),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/transfer': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Transfer a ticket to another department',
      description:
        'Requires tenant.tickets.manage and the tickets capability. The destination department ' +
        'must belong to the same tenant, be active and be inside its service schedule. The ' +
        'ticket and its conversation keep their owner and are updated in one transaction. If ' +
        'the current assignee is no longer eligible the transfer is rejected; reassign or ' +
        'unassign explicitly first.',
      requestBody: body(json(object({ departmentSlug: { type: 'string', maxLength: 100 } }, [
        'departmentSlug',
      ]))),
      responses: {
        200: jsonResponse('Transferred ticket', object({ ticket: ref('TenantTicket') }, ['ticket'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Ticket or department not found in the authorized tenant'),
        409: error(
          'Department inactive/closed, current assignee ineligible, or ticket closed',
        ),
      },
    },
  },
  '/api/v1/tenant/tickets/{ticketId}/reopen': {
    parameters: [
      { name: 'ticketId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant tickets'],
      security: [{ bearerAuth: [] }],
      summary: 'Blocked: reopen',
      description: 'The ticket FSM has no regressions. Always returns 409 and performs no write.',
      responses: {
        409: error('TICKET_OPERATION_BLOCKED'),
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
  },
  '/api/v1/tenant/notifications': {
    get: {
      tags: ['Tenant notifications'],
      security: [{ bearerAuth: [] }],
      summary: 'List the authenticated recipient ticket notifications',
      description:
        'Requires tenant.tickets.read|manage and the tickets capability. The tenant comes ' +
        'from X-Tenant-ID through TenantContext and the recipient from the JWT. Rows are ' +
        'revalidated on every request: the ticket must still belong to the tenant and be ' +
        'assigned to the user. Another recipient, another tenant or a reassigned ticket is ' +
        'excluded; a foreign id is an opaque 404.',
      parameters: [
        ...tenantHeader,
        { name: 'cursor', in: 'query', required: false, schema: { type: 'string', maxLength: 1024 } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 50, default: 25 } },
      ],
      responses: {
        200: jsonResponse(
          'Recipient notifications',
          object(
            {
              data: { type: 'array', items: ref('TenantNotification') },
              meta: object(
                {
                  nextCursor: { type: 'string', nullable: true },
                  hasNextPage: { type: 'boolean' },
                },
                ['nextCursor', 'hasNextPage'],
              ),
            },
            ['data', 'meta'],
          ),
        ),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
  },
  '/api/v1/tenant/notifications/unread-count': {
    get: {
      tags: ['Tenant notifications'],
      security: [{ bearerAuth: [] }],
      summary: 'Count unread ticket notifications for the recipient',
      description:
        'Same authorization and revalidation as the feed. Counters never cross recipients or tenants.',
      parameters: tenantHeader,
      responses: {
        200: jsonResponse(
          'Unread count',
          object({ data: object({ unread: { type: 'integer', minimum: 0 } }, ['unread']) }, [
            'data',
          ]),
        ),
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
  },
  '/api/v1/tenant/notifications/read-all': {
    post: {
      tags: ['Tenant notifications'],
      security: [{ bearerAuth: [] }],
      summary: 'Mark every visible notification of the recipient as read',
      description:
        'Updates only rows that pass the recipient, owner and revalidation predicates of the feed.',
      parameters: tenantHeader,
      responses: {
        200: jsonResponse(
          'Updated rows',
          object({ data: object({ updated: { type: 'integer', minimum: 0 } }, ['updated']) }, [
            'data',
          ]),
        ),
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
      },
    },
  },
  '/api/v1/tenant/notifications/{notificationId}/read': {
    parameters: [
      { name: 'notificationId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant notifications'],
      security: [{ bearerAuth: [] }],
      summary: 'Mark one owned notification as read',
      description:
        'Idempotent for an already read row. A row of another recipient or tenant returns the ' +
        'same opaque 404 as a missing one and is never modified.',
      responses: {
        200: jsonResponse(
          'Read marker',
          object({ data: object({ id: uuid, readAt: dateTime }, ['id', 'readAt']) }, ['data']),
        ),
        401: error('Authentication required'),
        403: error('Tenant context, ticket permission or tickets capability denied'),
        404: error('Notification not found for this recipient and tenant'),
      },
    },
  },
  '/api/v1/tenant/campaigns': {
    get: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'List campaigns of the authorized tenant',
      description:
        'Requires tenant.campaigns.read (or manage) and the campaigns capability. ' +
        'X-Tenant-ID is a context request only. The scope tenant is merged last, so ' +
        'filters cannot widen the partition and another tenant is never returned.',
      parameters: [
        ...tenantHeader,
        { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 } },
      ],
      responses: {
        200: jsonResponse('Tenant campaign page', object({ rows: { type: 'array', items: { type: 'object' } }, total: { type: 'integer' }, page: { type: 'integer' }, pageSize: { type: 'integer' } }, ['rows', 'total', 'page', 'pageSize'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission or campaigns capability denied'),
      },
    },
    post: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a private campaign without executing it',
      description:
        'Requires tenant.campaigns.manage and the campaigns capability. Line, WABA, ' +
        'template, attachment and audience ownership are proven server-side; a body ' +
        'tenantId/createdBy is rejected. Citizen audiences additionally require the ' +
        'crm capability and tenant.crm.read. The campaign is persisted queued and is ' +
        'never dispatched to Cloud Tasks or the provider in Phase 2.6E.',
      parameters: [
        ...tenantHeader,
        { name: 'Idempotency-Key', in: 'header', required: true, schema: uuid },
      ],
      requestBody: body(json(object({}, []))),
      responses: {
        202: jsonResponse('Persisted campaign', object({ id: uuid, total: { type: 'integer' }, status: { type: 'string' } }, ['id', 'total', 'status'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission, campaigns/crm capability or CRM permission denied'),
        404: error('Line or template not found in the authorized tenant'),
        409: error('Idempotency key reused with a different request hash'),
      },
    },
  },
  '/api/v1/tenant/campaigns/{campaignId}/execute': {
    parameters: [
      { name: 'campaignId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Authorize and prepare a campaign execution',
      description:
        'Requires tenant.campaigns.execute, tenant.messaging.send, the campaigns and ' +
        'messaging_outbound capabilities and TENANT_OUTBOUND_MESSAGING_ENABLED. It ' +
        'persists a durable execution and one outbox intent per eligible recipient; ' +
        'it does not send. A 202 means authorized/prepared, never accepted or delivered. ' +
        'CSV recipients without individual consent evidence stay blocked. A campaign of ' +
        'another tenant is an opaque 404.',
      parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: uuid }],
      responses: {
        202: jsonResponse('Durable execution summary', object({ executionId: uuid, campaignId: uuid, status: { type: 'string' }, authorization: { type: 'string' }, preparedRecipients: { type: 'integer' }, blockedRecipients: { type: 'integer' }, totalRecipients: { type: 'integer' } }, ['executionId', 'campaignId', 'status'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, execute/send permission, capability or global gate denied'),
        404: error('Campaign not found in the authorized tenant'),
        409: error('No eligible recipients or idempotency key reused for another campaign'),
        503: error('Preparation incomplete; the durable execution can be retried'),
      },
    },
  },
  '/api/v1/tenant/campaigns/{campaignId}': {
    parameters: [
      { name: 'campaignId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Read one campaign of the authorized tenant',
      description:
        'Requires tenant.campaigns.read (or manage) and the campaigns capability. ' +
        'A campaign of another tenant or a historical campaign is an opaque 404.',
      responses: {
        200: jsonResponse('Campaign detail with owned recipients', object({ id: uuid, counts: { type: 'object' }, recipients: { type: 'array', items: { type: 'object' } } }, ['id', 'counts', 'recipients'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission or campaigns capability denied'),
        404: error('Campaign not found in the authorized tenant'),
      },
    },
  },
  '/api/v1/tenant/campaigns/{campaignId}/results': {
    parameters: [
      { name: 'campaignId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Read contextualized campaign results',
      description:
        'Requires tenant.campaigns.read (or manage) and the campaigns capability. ' +
        'Returns aggregate metrics derived from persisted states only. `buckets` are ' +
        'mutually exclusive; `evidence` is cumulative (delivered includes read). ' +
        'Rates with a zero denominator are null, never 0. A foreign campaign UUID is ' +
        'an opaque 404. Cache-Control is private, no-store.',
      responses: {
        200: jsonResponse(
          'Campaign results: audience, exclusive buckets, cumulative evidence, processing completion and documented denominators',
          object(
            {
              campaignId: uuid,
              tenantId: uuid,
              audience: { type: 'object' },
              buckets: { type: 'object' },
              evidence: { type: 'object' },
              processing: { type: 'object' },
              rates: { type: 'object' },
              denominators: { type: 'object' },
            },
            ['campaignId', 'tenantId', 'audience', 'buckets', 'evidence', 'processing', 'rates', 'denominators'],
          ),
        ),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission or campaigns capability denied'),
        404: error('Campaign not found in the authorized tenant'),
      },
    },
  },
  '/api/v1/tenant/campaigns/media': {
    post: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Upload private campaign media',
      description:
        'Requires tenant.campaigns.manage and the campaigns capability. The file is ' +
        'validated (MIME, signature, size), written under a server-generated tenant ' +
        'namespace and persisted with explicit ownership. It never starts a send and ' +
        'never calls Meta. On persistence failure only the exact created object is ' +
        'compensated.',
      parameters: tenantHeader,
      requestBody: body({
        required: true,
        content: {
          'multipart/form-data': {
            schema: object(
              { lineId: uuid, templateId: { type: 'string', pattern: '^\\d+$' }, file: { type: 'string', format: 'binary' } },
              ['lineId', 'templateId', 'file'],
            ),
          },
        },
      }),
      responses: {
        201: jsonResponse('Owned private attachment', object({ id: uuid, filename: { type: 'string' }, mediaType: { type: 'string' } }, ['id', 'filename', 'mediaType'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission or campaigns capability denied'),
        404: error('Line or template not found in the authorized tenant'),
        502: error('Private storage or metadata persistence failed'),
        503: error('Private media storage is not configured'),
      },
    },
  },
  '/api/v1/tenant/campaigns/media/{attachmentId}': {
    parameters: [
      { name: 'attachmentId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant campaigns'],
      security: [{ bearerAuth: [] }],
      summary: 'Sign a private campaign attachment',
      description:
        'Requires tenant.campaigns.read (or manage) and the campaigns capability. ' +
        'Row ownership, tenant namespace and the claiming campaign are rechecked before ' +
        'signing. Foreign and historical rows return an opaque 404. An already issued ' +
        'URL remains valid until its 15-minute expiry; revocation stops new signatures only.',
      responses: {
        200: jsonResponse('Signed URL', object({ id: uuid, url: { type: 'string' }, expiresAt: dateTime }, ['id', 'url', 'expiresAt'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, campaign permission or campaigns capability denied'),
        404: error('Attachment not found in the authorized tenant'),
        503: error('Private media storage is not configured'),
      },
    },
  },
  '/api/v1/tenant/templates/lines': {
    get: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'List authorized WhatsApp lines of the tenant',
      description:
        'Requires tenant.templates.read (or manage) and the templates capability. ' +
        'Only active lines of the authorized tenant with a WABA are returned.',
      parameters: tenantHeader,
      responses: {
        200: jsonResponse('Authorized lines', { type: 'array', items: object({ id: uuid, name: { type: 'string' }, phone: { type: 'string', nullable: true }, wabaId: { type: 'string', nullable: true } }, ['id', 'name', 'phone', 'wabaId']) }),
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
      },
    },
  },
  '/api/v1/tenant/templates/stream': {
    get: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Blocked: private template status stream',
      description:
        'An authorized initial subscription does not prove authorization for the whole connection ' +
        'and no verifiable revalidation strategy exists yet. Always returns 409 with no stream.',
      parameters: tenantHeader,
      responses: {
        409: error('TEMPLATE_OPERATION_BLOCKED'),
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
      },
    },
  },
  '/api/v1/tenant/templates/{lineId}': {
    parameters: [
      { name: 'lineId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'List templates of an authorized line',
      description:
        'Requires tenant.templates.read (or manage) and the templates capability. The ' +
        'line must belong to the tenant; its WABA and credentials are resolved server-side.',
      parameters: [
        { name: 'after', in: 'query', required: false, schema: { type: 'string' } },
        { name: 'name', in: 'query', required: false, schema: { type: 'string', maxLength: 512 } },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100 } },
      ],
      responses: {
        200: jsonResponse('Template page', object({ data: { type: 'array', items: { type: 'object' } }, nextCursor: { type: 'string', nullable: true } }, ['data'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
    post: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a template on an authorized line',
      description:
        'Requires tenant.templates.manage and the templates capability. This is template ' +
        'administration, not a message send. Ownership is recorded only for the authorized WABA.',
      requestBody: body(json(object({ name: { type: 'string' }, language: { type: 'string' }, category: { type: 'string' }, body: { type: 'string' } }, ['name', 'language', 'category', 'body']))),
      responses: {
        201: jsonResponse('Created template', object({ id: { type: 'string' }, status: { type: 'string' } }, ['id', 'status'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
    delete: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Delete a template by name on an authorized line',
      description: 'Requires tenant.templates.manage and the templates capability.',
      parameters: [
        { name: 'name', in: 'query', required: true, schema: { type: 'string', pattern: '^[a-z0-9_]+$' } },
      ],
      responses: {
        200: jsonResponse('Provider result', { type: 'object' }),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
  },
  '/api/v1/tenant/templates/{lineId}/samples': {
    parameters: [
      { name: 'lineId', in: 'path', required: true, schema: uuid },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Upload a template sample through an authorized line',
      description:
        'Requires tenant.templates.manage and the templates capability. MIME, signature and ' +
        'size are validated before the provider session is created with the line credentials.',
      requestBody: body({
        required: true,
        content: {
          'multipart/form-data': {
            schema: object({ file: { type: 'string', format: 'binary' } }, ['file']),
          },
        },
      }),
      responses: {
        200: jsonResponse('Provider sample handle', object({ handle: { type: 'string' } }, ['handle'])),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
  },
  '/api/v1/tenant/templates/{lineId}/{templateId}': {
    parameters: [
      { name: 'lineId', in: 'path', required: true, schema: uuid },
      { name: 'templateId', in: 'path', required: true, schema: { type: 'string', pattern: '^\\d+$' } },
      ...tenantHeader,
    ],
    post: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Edit an owned template',
      description:
        'Requires tenant.templates.manage and the templates capability. Name, language and ' +
        'parameter format are immutable; a foreign template id is an opaque 404.',
      requestBody: body(json(object({}, []))),
      responses: {
        200: jsonResponse('Provider result', { type: 'object' }),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line or template not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
  },
  '/api/v1/tenant/templates/{lineId}/{templateId}/analytics': {
    parameters: [
      { name: 'lineId', in: 'path', required: true, schema: uuid },
      { name: 'templateId', in: 'path', required: true, schema: { type: 'string', pattern: '^\\d+$' } },
      ...tenantHeader,
    ],
    get: {
      tags: ['Tenant templates'],
      security: [{ bearerAuth: [] }],
      summary: 'Read provider analytics for an owned template',
      description:
        'Requires tenant.templates.read (or manage) and the templates capability. Ownership is ' +
        'verified against the authorized line and WABA before the provider call.',
      responses: {
        200: jsonResponse('Provider analytics', { type: 'object' }),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, template permission or templates capability denied'),
        404: error('Line or template not found in the authorized tenant'),
        502: error('Provider rejected the operation'),
      },
    },
  },
  '/api/v1/tenant/ai/executions': {
    parameters: tenantHeader,
    post: {
      tags: ['Tenant AI execution'],
      security: [{ bearerAuth: [] }],
      summary: 'Request one authenticated manual AI execution',
      description:
        'Requires tenant.ai.execution, the ai_execution tenant capability and the ' +
        'TENANT_PRIVATE_AI_EXECUTION_ENABLED gate. The request only references a message; ' +
        'the server resolves the conversation, line, agent, topic and prompt. Returns 202 ' +
        'only when the run was durably accepted by a consumer; without a consumer it ' +
        'returns 503 and creates no row.',
      requestBody: body(
        json(
          object(
            {
              messageId: uuid,
              conversationId: uuid,
              agentId: uuid,
            },
            ['messageId'],
          ),
        ),
      ),
      responses: {
        202: jsonResponse('Accepted admission', ref('AiExecutionAdmission')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context, execution permission, capability or feature gate denied'),
        404: error('Opaque NOT_FOUND for a missing or foreign message, agent or conversation'),
        409: error('EXECUTION_STATE_INCOMPATIBLE or IDEMPOTENCY_CONFLICT'),
        503: error('EXECUTION_CONSUMER_UNAVAILABLE: no durable execution consumer'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/ai/executions/{executionId}': {
    parameters: [...tenantHeader, { name: 'executionId', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant AI execution'],
      security: [{ bearerAuth: [] }],
      summary: 'Read the status of an execution initiated by the caller',
      responses: {
        200: jsonResponse('Execution status', ref('AiExecutionStatus')),
        401: error('Authentication required'),
        403: error('Tenant context or execution permission denied'),
        404: error('Opaque NOT_FOUND for a missing or foreign execution'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/ai/executions/{executionId}/result': {
    parameters: [...tenantHeader, { name: 'executionId', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant AI execution'],
      security: [{ bearerAuth: [] }],
      summary: 'Read the bounded, redacted result summary',
      description:
        'Only a terminal run exposes a summary. Structured model output, tool arguments or ' +
        'provider payloads are never projected, and credentials are redacted.',
      responses: {
        200: jsonResponse('Execution result', ref('AiExecutionResult')),
        401: error('Authentication required'),
        403: error('Tenant context or execution permission denied'),
        404: error('Opaque NOT_FOUND for a missing or foreign execution'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/ai/executions/{executionId}/cancel': {
    parameters: [...tenantHeader, { name: 'executionId', in: 'path', required: true, schema: uuid }],
    post: {
      tags: ['Tenant AI execution'],
      security: [{ bearerAuth: [] }],
      summary: 'Cancel a running execution initiated by the caller',
      description:
        'Stops further steps. It never transfers authority and never claims to revert a ' +
        'confirmed domain effect.',
      responses: {
        202: jsonResponse('Cancellation accepted', ref('AiExecutionCancellation')),
        401: error('Authentication required'),
        403: error('Tenant context or execution permission denied'),
        404: error('Opaque NOT_FOUND for a missing or foreign execution'),
        409: error('EXECUTION_TERMINAL: the execution already finished'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows': {
    parameters: tenantHeader,
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'List tenant-owned workflow definitions',
      description:
        'Configuration only. Requires tenant.workflows.configuration.read. This endpoint ' +
        'never executes a workflow.',
      responses: {
        200: jsonResponse('Definitions', {
          type: 'array',
          items: ref('WorkflowDefinition'),
        }),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        500: failed,
      },
    },
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Create a workflow definition',
      description:
        'Requires tenant.workflows.configuration.manage. Ownership comes from the tenant ' +
        'context, never from the payload.',
      requestBody: body(
        json(
          object(
            {
              name: { type: 'string', minLength: 1, maxLength: 150 },
              slug: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[a-z0-9][a-z0-9-]{1,63}$' },
              description: { type: 'string', maxLength: 2000 },
            },
            ['name', 'slug'],
          ),
        ),
      ),
      responses: {
        201: jsonResponse('Definition created', ref('WorkflowDefinition')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        409: error('WORKFLOW_SLUG_TAKEN: the slug already exists in this tenant'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{id}': {
    parameters: [...tenantHeader, { name: 'id', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Get an owned workflow definition',
      responses: {
        200: jsonResponse('Definition', ref('WorkflowDefinition')),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_NOT_FOUND: missing or foreign definition'),
        500: failed,
      },
    },
    patch: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Update an owned workflow definition',
      requestBody: body(
        json(
          object({
            name: { type: 'string', minLength: 1, maxLength: 150 },
            description: { type: 'string', maxLength: 2000, nullable: true },
            status: { type: 'string', enum: ['active', 'inactive'] },
          }),
        ),
      ),
      responses: {
        200: jsonResponse('Definition updated', ref('WorkflowDefinition')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_NOT_FOUND: missing or foreign definition'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{id}/deactivate': {
    parameters: [...tenantHeader, { name: 'id', in: 'path', required: true, schema: uuid }],
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Deactivate a definition while preserving published evidence',
      responses: {
        200: jsonResponse('Definition deactivated', ref('WorkflowDefinition')),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_NOT_FOUND: missing or foreign definition'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{id}/versions': {
    parameters: [...tenantHeader, { name: 'id', in: 'path', required: true, schema: uuid }],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'List the versions of an owned definition',
      responses: {
        200: jsonResponse('Versions', { type: 'array', items: ref('WorkflowVersion') }),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_NOT_FOUND: missing or foreign definition'),
        500: failed,
      },
    },
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Create the next draft version',
      description:
        'Requires tenant.workflows.configuration.manage. The graph is validated as a ' +
        'closed declarative DAG and every referenced agent, topic, prompt and tool must ' +
        'belong to the tenant. A version is configuration, never a runnable process.',
      requestBody: body(
        json(
          object(
            {
              graph: { type: 'object', description: 'Closed DAG: start + steps with typed config' },
              inputSchema: { type: 'object', description: 'Must match the entry validate_input schema' },
              outputSchema: { type: 'object' },
            },
            ['graph', 'inputSchema', 'outputSchema'],
          ),
        ),
      ),
      responses: {
        201: jsonResponse('Draft created', ref('WorkflowVersion')),
        400: error('WORKFLOW_GRAPH_INVALID or WORKFLOW_REFERENCE_INVALID'),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_NOT_FOUND: missing or foreign definition'),
        409: error('WORKFLOW_INACTIVE: the definition is inactive'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{id}/versions/{versionId}': {
    parameters: [
      ...tenantHeader,
      { name: 'id', in: 'path', required: true, schema: uuid },
      { name: 'versionId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Get an owned version',
      responses: {
        200: jsonResponse('Version', ref('WorkflowVersion')),
        401: error('Authentication required'),
        403: error('Tenant context or workflow configuration permission denied'),
        404: error('WORKFLOW_VERSION_NOT_FOUND: missing or foreign version'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{id}/versions/{versionId}/publish': {
    parameters: [
      ...tenantHeader,
      { name: 'id', in: 'path', required: true, schema: uuid },
      { name: 'versionId', in: 'path', required: true, schema: uuid },
    ],
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Validate and publish a version immutably',
      description:
        'Requires the distinct tenant.workflows.configuration.publish permission. The ' +
        'version is revalidated against live ownership inside the transaction and frozen. ' +
        'Publishing configuration never authorizes execution: no workflow runtime exists.',
      responses: {
        200: jsonResponse('Published version', ref('WorkflowVersion')),
        400: error('WORKFLOW_GRAPH_INVALID or WORKFLOW_REFERENCE_INVALID'),
        401: error('Authentication required'),
        403: error('Tenant context or publish permission denied'),
        404: error('WORKFLOW_VERSION_NOT_FOUND: missing or foreign version'),
        409: error('WORKFLOW_INACTIVE or WORKFLOW_VERSION_CONFLICT'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/{definitionId}/executions': {
    parameters: [
      ...tenantHeader,
      { name: 'definitionId', in: 'path', required: true, schema: uuid },
    ],
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Admit a durable execution of a published version',
      description:
        'Requires tenant.workflows.execution.start, the workflows_execution capability ' +
        '(TENANT_WORKFLOW_EXECUTION_ENABLED) and a running durable consumer. The tenant, the ' +
        'actor and the version are resolved on the server. The body can select an owned ' +
        'published version and provide input; it can never provide a tenant, principal, ' +
        'permission, scope or credential as authority. Blocked step types are rejected. ' +
        'A compatible replay returns the same execution; an incompatible one returns 409.',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          additionalProperties: false,
          required: ['input', 'idempotencyKey'],
          properties: {
            input: { type: 'object' },
            idempotencyKey: { type: 'string', maxLength: 128 },
            versionId: { ...uuid, description: 'Optional explicit owned published version.' },
            correlationId: uuid,
            deadlineSeconds: { type: 'integer', minimum: 1, maximum: 3600 },
          },
        }),
      },
      responses: {
        202: jsonResponse('Execution durably admitted', ref('WorkflowExecution')),
        200: jsonResponse('Compatible idempotent replay', ref('WorkflowExecution')),
        400: error('VALIDATION_ERROR'),
        401: error('Authentication required'),
        403: error('TENANT_CAPABILITY_DISABLED or permission/scope denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND: missing or foreign definition'),
        409: error('WORKFLOW_IDEMPOTENCY_CONFLICT or WORKFLOW_VERSION_NOT_PUBLISHED'),
        422: error('WORKFLOW_INPUT_INVALID or WORKFLOW_STEP_TYPE_BLOCKED'),
        429: error('WORKFLOW_EXECUTION_BACKPRESSURE'),
        503: error('EXECUTION_CONSUMER_UNAVAILABLE'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Read one execution',
      description:
        'Requires tenant.workflows.execution.read. A foreign UUID is indistinguishable from a missing one (404).',
      responses: {
        200: jsonResponse('Execution', ref('WorkflowExecution')),
        401: error('Authentication required'),
        403: error('Tenant context or read permission denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}/steps': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'List the logical steps of an execution',
      description:
        'Requires tenant.workflows.execution.read. Attempt tokens, leases and raw inputs are never exposed.',
      responses: {
        200: jsonResponse('Steps', { type: 'array', items: ref('WorkflowExecutionStep') }),
        401: error('Authentication required'),
        403: error('Tenant context or read permission denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}/result': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Read the authorized result',
      description:
        'Requires tenant.workflows.execution.read. Only a succeeded execution exposes its result; any other state returns 409.',
      responses: {
        200: jsonResponse('Authorized result', ref('WorkflowExecutionResult')),
        401: error('Authentication required'),
        403: error('Tenant context or read permission denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND'),
        409: error('WORKFLOW_EXECUTION_NOT_SUCCEEDED'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}/cancel': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
    ],
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Request cancellation',
      description:
        'Requires tenant.workflows.execution.cancel. New steps stop and a running attempt is fenced. Already confirmed results are never reversed. Repeating the request is idempotent.',
      requestBody: {
        required: false,
        content: json({
          type: 'object',
          additionalProperties: false,
          properties: { reason: { type: 'string', maxLength: 100 } },
        }),
      },
      responses: {
        200: jsonResponse('Execution after cancellation', ref('WorkflowExecution')),
        400: error('VALIDATION_ERROR'),
        401: error('Authentication required'),
        403: error('Tenant context or cancel permission denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}/waits': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
    ],
    get: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'List the waits of an execution',
      description:
        'Requires tenant.workflows.execution.read. Correlation keys, expected schemas, payloads, resource ids and the resuming actor are never exposed.',
      responses: {
        200: jsonResponse('Waits', { type: 'array', items: ref('WorkflowWait') }),
        401: error('Authentication required'),
        403: error('Tenant context or read permission denied'),
        404: error('WORKFLOW_EXECUTION_NOT_FOUND'),
        500: failed,
      },
    },
  },
  '/api/v1/tenant/workflows/executions/{executionId}/waits/{waitId}/resume': {
    parameters: [
      ...tenantHeader,
      { name: 'executionId', in: 'path', required: true, schema: uuid },
      { name: 'waitId', in: 'path', required: true, schema: uuid },
    ],
    post: {
      tags: ['Tenant workflows'],
      security: [{ bearerAuth: [] }],
      summary: 'Deliver a validated event to one wait',
      description:
        'Requires tenant.workflows.execution.resume plus the workflows_execution capability and the ' +
        'global gate. The original principal authority is revalidated: the event never transfers it ' +
        'to the resuming actor. The body never names a tenant, actor, principal, scope, permission or ' +
        'step. A compatible replay with the same idempotency key returns 200; an incompatible one ' +
        'returns 409.',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          additionalProperties: false,
          required: ['payload', 'idempotencyKey'],
          properties: {
            payload: { type: 'object' },
            idempotencyKey: { type: 'string', maxLength: 128 },
          },
        }),
      },
      responses: {
        202: jsonResponse('Event consumed and checkpoint confirmed', {
          type: 'object',
          properties: {
            waitId: uuid,
            status: { type: 'string', enum: ['consumed'] },
            executionStatus: { type: 'string' },
            replay: { type: 'boolean' },
          },
        }),
        200: jsonResponse('Compatible idempotent replay', { type: 'object' }),
        400: error('VALIDATION_ERROR'),
        401: error('Authentication required'),
        403: error('TENANT_CAPABILITY_DISABLED, permission denied or WORKFLOW_WAIT_AUTHORITY_REVOKED'),
        404: error('WORKFLOW_WAIT_NOT_FOUND: missing or foreign wait'),
        409: error('WORKFLOW_WAIT_NOT_ACTIVE, WORKFLOW_WAIT_EXPIRED or WORKFLOW_WAIT_CONFLICT'),
        422: error('WORKFLOW_WAIT_PAYLOAD_INVALID'),
        500: failed,
      },
    },
  },
};
