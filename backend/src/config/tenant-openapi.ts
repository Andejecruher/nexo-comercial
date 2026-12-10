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
  'branding',
];

export const tenantSchemas = {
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
};
