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
      messagingRead: { type: 'boolean' },
      messagingInbound: { type: 'boolean' },
      messagingOutbound: { type: 'boolean' },
      messagingMedia: { type: 'boolean' },
      messagingRealtime: { type: 'boolean' },
    },
    [
      'crm',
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
};
