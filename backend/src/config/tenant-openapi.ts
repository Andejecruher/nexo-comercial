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
const invitationStatus = { type: 'string', enum: ['sent', 'pending', 'failed'] };
const onboarding = object(
  {
    accountStatus: { type: 'string', enum: ['pending_activation', 'active'] },
    invitationStatus,
    ownerEmail: { type: 'string', format: 'email' },
  },
  ['accountStatus', 'invitationStatus', 'ownerEmail'],
);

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
  OwnerBranding: object(
    { ...brandProperties, onboardingCompletedAt: { ...dateTime, nullable: true } },
    ['primaryColor', 'secondaryColor', 'onboardingCompletedAt'],
  ),
  OwnerTenant: object(
    {
      tenant: object({ ...core, status }, ['id', 'name', 'slug', 'status', 'createdAt']),
      branding: ref('OwnerBranding'),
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
        'Creates the tenant, branding, Owner user and activation invitation. No password is accepted; the Owner sets it through the invitation link. The response never includes secrets, tokens or session data.',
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
        'Always returns the same generic response. Eligible pending Owners receive a fresh single-use invitation; previous invitations are revoked. Rate limited per connection peer.',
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
        'Reads the selected tenant only when the session user is its owner and has an active owner membership.',
      responses: {
        200: jsonResponse('Owner tenant context', ref('OwnerTenant')),
        401: error('Authentication required'),
        403: error('The session user does not own a tenant'),
        500: failed,
      },
    },
  },
  '/api/v1/owner/tenant/branding': {
    put: {
      ...admin,
      summary: 'Save the selected tenant’s branding during owner onboarding',
      description:
        'Requires an active owner account and membership in the selected tenant. Clients cannot set tenant IDs, logo URLs, or storage keys in the body. Omitting the logo preserves it. The save does not grant platform roles.',
      requestBody: body({
        'application/json': { schema: object(colors, ['primaryColor', 'secondaryColor']) },
        'multipart/form-data': {
          schema: object({ ...colors, logo }, ['primaryColor', 'secondaryColor']),
        },
      }),
      responses: {
        200: jsonResponse('Saved owner branding', ref('OwnerBranding')),
        400: badRequest,
        401: error('Authentication required'),
        403: error('Active tenant ownership required'),
        ...uploads,
        500: failed,
      },
    },
  },
  '/api/v1/tenants': {
    post: {
      ...admin,
      summary: 'Create a pending tenant and provision its Owner as platform admin',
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
};
