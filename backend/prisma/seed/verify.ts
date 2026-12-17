import type { Prisma } from '@prisma/client';
import { evaluateCommercialAccess } from '../../src/services/billing/commercial-access';
import { catalogImageKey } from '../../src/services/catalog/catalog-image.storage';
import { publicationCount, seedStorage } from './catalog';
import { PERMISSIONS } from './core/permissions.seed';
import { demoMemberships, liveTenants, namespace, roles, seedId, tenants } from './dataset';
import type { TenantKey } from './dataset';
import { movementPrefix, productCount, warehouseNames } from './inventory';
import { SeedError } from './policy';

type Db = Prisma.TransactionClient;

export async function seedStatus(db: Db) {
  return db.tenant.findMany({
    where: { id: { in: (Object.keys(tenants) as TenantKey[]).map((key) => seedId('tenant', key)) } },
    orderBy: { name: 'asc' },
    select: {
      name: true, slug: true, status: true,
      subscription: { select: { status: true, currentPeriodEnd: true } },
      _count: { select: { citizens: true, conversations: true, tickets: true, campaigns: true,
        managedTemplates: true, inventoryProducts: true, inventoryMovements: true, catalogItems: true,
        catalogImages: true, memberships: true } },
    },
  });
}

async function verifyStock(db: Db, tenantId: string) {
  const [result] = await db.$queryRaw<{ invalid: number }[]>`
    WITH points AS (
      SELECT i.variant_id, i.source_warehouse_id AS warehouse_id, i.source_location_id AS location_id,
        CASE WHEN m.type = 'adjustment' OR (m.type = 'reversal' AND m0.type = 'adjustment')
          THEN i.quantity ELSE -i.quantity END AS delta
      FROM inventory_movement_items i
      JOIN inventory_movements m ON m.tenant_id = i.tenant_id AND m.id = i.movement_id
      LEFT JOIN inventory_movements m0 ON m0.tenant_id = m.tenant_id AND m0.id = m.reverses_movement_id
      WHERE i.tenant_id = ${tenantId}::uuid AND i.source_warehouse_id IS NOT NULL
      UNION ALL
      SELECT variant_id, destination_warehouse_id, destination_location_id, quantity
      FROM inventory_movement_items
      WHERE tenant_id = ${tenantId}::uuid AND destination_warehouse_id IS NOT NULL
    ), expected AS (
      SELECT variant_id, warehouse_id, location_id, sum(delta) AS quantity
      FROM points GROUP BY variant_id, warehouse_id, location_id
    ), actual AS (
      SELECT variant_id, warehouse_id, location_id, quantity
      FROM inventory_balances WHERE tenant_id = ${tenantId}::uuid
    )
    SELECT count(*)::int AS invalid
    FROM expected FULL JOIN actual USING (variant_id, warehouse_id, location_id)
    WHERE expected.quantity IS DISTINCT FROM actual.quantity
  `;
  return result?.invalid === 0;
}

async function verifyWorkspace(db: Db, key: TenantKey, tenantId: string) {
  const [ownership] = await db.$queryRaw<{ invalid: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM conversations c
      LEFT JOIN citizens p ON p.id = c.citizen_id
      LEFT JOIN communication_lines l ON l.id = c.communication_line_id
      WHERE c.conversation_tenant_id = ${tenantId}::uuid AND
        (p.citizen_tenant_id IS DISTINCT FROM c.conversation_tenant_id
          OR l.communication_line_tenant_id IS DISTINCT FROM c.conversation_tenant_id)
      UNION ALL
      SELECT 1 FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN tickets t ON t.id = m.ticket_id
      WHERE m.tenant_id = ${tenantId}::uuid AND (c.conversation_tenant_id IS DISTINCT FROM m.tenant_id
        OR (m.ticket_id IS NOT NULL AND (t.conversation_id IS DISTINCT FROM m.conversation_id OR t.tenant_id IS DISTINCT FROM m.tenant_id)))
      UNION ALL
      SELECT 1 FROM notifications n
      JOIN tickets t ON t.id = n.ticket_id
      WHERE n.tenant_id = ${tenantId}::uuid AND
        (t.tenant_id IS DISTINCT FROM n.tenant_id OR t.conversation_id IS DISTINCT FROM n.conversation_id)
      UNION ALL
      SELECT 1 FROM catalog_item_variants v
      JOIN catalog_items i ON i.id = v.catalog_item_id
      JOIN product_variants p ON p.id = v.variant_id
      WHERE v.tenant_id = ${tenantId}::uuid AND p.product_id <> i.product_id
    ) AS invalid
  `;
  const line = await db.communicationLine.findUnique({ where: { id: seedId('line', key) } });
  const templates = await db.managedTemplate.findMany({ where: { tenantId, templateId: { startsWith: namespace } } });
  const waba = line?.whatsappBusinessAccountId
    ? await db.wabaOwnership.findUnique({ where: { wabaId: line.whatsappBusinessAccountId } })
    : undefined;
  return !ownership?.invalid && line?.isActive === false && !line.aiEnabled && !line.whatsappAccessToken &&
    !line.whatsappAppSecret && waba?.tenantId === tenantId && templates.length === tenants[key].templates &&
    templates.every((template) => template.wabaId === waba.wabaId);
}

export async function verifySeed(db: Db, env: NodeJS.ProcessEnv) {
  const problems: string[] = [];
  const expect = (pass: unknown, issue: string) => { if (!pass) problems.push(issue); };
  const storage = seedStorage(env);
  const core = await db.permission.count({ where: { slug: { in: PERMISSIONS.map(({ slug }) => slug) }, isSystem: true, isActive: true } });
  expect(core === PERMISSIONS.length, 'system permission catalog');
  const adminEmail = env.NEXO_SEED_ADMIN_EMAIL?.toLowerCase().trim();
  const admin = adminEmail ? await db.user.findUnique({
    where: { email: adminEmail }, select: { isActive: true, userRoles: { where: { role: { name: 'SUPER_ADMIN' } } } },
  }) : undefined;
  expect(admin?.isActive && admin.userRoles.length === 1, 'configured SUPER_ADMIN');
  expect(await db.plan.count({ where: { slug: { startsWith: `${namespace}-` } } }) === 3, 'three local plans');

  for (const key of Object.keys(tenants) as TenantKey[]) {
    const tenantId = seedId('tenant', key);
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      include: { branding: true, commercialCatalog: true, subscription: {
        include: { checkoutSession: { include: { payment: true } }, invoices: true },
      }, _count: { select: { citizens: true, conversations: true, tickets: true, campaigns: true, departments: true } } },
    });
    if (!tenant) {
      problems.push(`${key}: tenant missing`);
      continue;
    }
    const live = liveTenants.some((name) => name === key);
    expect(tenant.status === (key === 'delta' ? 'suspended' : 'active') && tenant.branding, `${key}: status/branding`);
    const sub = tenant.subscription;
    const access = await evaluateCommercialAccess(db, tenantId);
    const billingOk = sub?.checkoutSession?.tenantId === tenantId &&
      sub.checkoutSession.payment?.status === 'approved' && sub.checkoutSession.payment.provider === 'fake' &&
      sub.invoices.some(({ paymentId, tenantId: owner, totalMinor }) =>
        paymentId === sub.checkoutSession!.payment!.id && owner === tenantId && totalMinor === sub.checkoutSession!.amountMinor);
    expect(billingOk && access.mode === (key === 'gamma' ? 'denied' : 'allowed'), `${key}: subscription/payment/invoice`);
    expect(sub?.status === (key === 'gamma' ? 'expired' : 'active'), `${key}: subscription status`);
    const capabilities = await db.tenantCapability.findMany({ where: { tenantId } });
    const effective = new Set(capabilities.filter(({ enabled, capability }) =>
      enabled && access.mode === 'allowed' && tenant.status === 'active' && access.entitledCapabilities.includes(capability),
    ).map(({ capability }) => capability));
    expect(['inventory', 'catalog', 'crm', 'tickets', 'messaging_read'].every((capability) =>
      effective.has(capability as typeof capabilities[number]['capability']) === live,
    ), `${key}: effective operational capabilities`);
    expect(!capabilities.some(({ capability, enabled }) => enabled && [
      'messaging_outbound', 'ai_execution', 'workflows_execution', 'external_tools', 'provider_reconciliation', 'human_approval',
    ].includes(capability)), `${key}: restricted capability`);
    if (live) expect(capabilities.filter(({ capability, enabled, source }) =>
      ['inventory', 'catalog'].includes(capability) && enabled && source === 'plan').length === 2, `${key}: contracted module provenance`);
    if (key === 'beta') expect(sub?.cancelAtPeriodEnd &&
      capabilities.some(({ capability, enabled, source }) => capability === 'messaging_inbound' && !enabled && source === 'administrative'),
    'beta: scheduled cancellation / administrative capability restriction');
    if (key === 'gamma') expect(await db.checkoutSession.count({ where: {
      id: seedId('checkout', key, 'rejected'), tenantId: null, status: 'failed',
      payment: { status: 'rejected', provider: 'fake' },
    } }) === 1, 'gamma: simulated rejection without provisioning');
    const membershipRows = await db.tenantMembership.findMany({
      where: { tenantId }, include: { user: { select: { isActive: true, userRoles: true } },
        tenantRoles: { include: { tenantRole: { include: { permissions: { include: { permission: true } } } } } } },
    });
    for (const member of demoMemberships(key)) {
      const row = membershipRows.find(({ userId }) => userId === seedId('user', member.user));
      const permissions = row?.tenantRoles.flatMap(({ tenantRole }) =>
        tenantRole.permissions.filter(({ permission }) => permission.isActive).map(({ permission }) => permission.slug),
      );
      expect(row?.status === (member.suspended ? 'suspended' : 'active') && row.user.isActive &&
        row.user.userRoles.length === 0 && JSON.stringify(permissions?.sort()) === JSON.stringify([...roles[member.role]].sort()),
      `${key}: membership/permission mismatch for fixture ${member.user}`);
    }
    const spec = tenants[key];
    expect(tenant._count.citizens >= spec.contacts && tenant._count.conversations >= spec.threads &&
      tenant._count.tickets >= spec.tickets && tenant._count.campaigns >= spec.campaigns && tenant._count.departments >= 6 &&
      await db.message.count({ where: { tenantId } }) >= spec.threads * 7.5,
    `${key}: incomplete workspace`);
    expect(await verifyWorkspace(db, key, tenantId), `${key}: workspace ownership/WABA`);
    if (live) {
      expect(await db.product.count({ where: { tenantId } }) >= productCount &&
        await db.productVariant.count({ where: { tenantId } }) >= 75 &&
        await db.warehouse.count({ where: { tenantId } }) >= warehouseNames.length &&
        await db.warehouseLocation.count({ where: { tenantId } }) >= warehouseNames.length * 3 &&
        await db.inventoryMovement.count({ where: { tenantId, idempotencyKey: { startsWith: movementPrefix(key) } } }) >= 150 &&
        await verifyStock(db, tenantId), `${key}: inventory counts or balance mismatch`);
      const images = await db.catalogImage.findMany({ where: { tenantId }, include: { catalogItem: true } });
      expect(tenant.commercialCatalog?.isActive && await db.catalogItem.count({ where: { tenantId } }) >= publicationCount &&
        images.length >= publicationCount, `${key}: incomplete storefront`);
      for (const image of images) {
        // The app uses a storage UUID independent of the DB image id. Validate
        // the tenant/item prefix using the asset identifier from the key.
        const assetId = image.storageKey.split('/').at(-1)?.replace(/\.webp$/, '') ?? '';
        expect(image.storageKey === catalogImageKey(tenantId, image.catalogItemId, assetId) &&
          !(image.isPublished && image.catalogItem.status !== 'published') && await storage.read(image.storageKey),
        `${key}: invalid or missing catalog image ${image.id}`);
      }
    }
    const unwanted = await Promise.all([
      db.outboxEvent.count({ where: { tenantId, status: { in: ['pending', 'sending', 'failed'] } } }),
      db.campaignExecution.count({ where: { tenantId, status: { not: 'revoked' } } }),
      db.campaignRecipient.count({ where: { campaign: { tenantId }, OR: [
        { executionId: { not: null } }, { messageId: { not: null } },
      ] } }),
      db.externalEffectBinding.count({ where: { tenantId, status: { in: ['authorized', 'in_flight', 'uncertain'] } } }),
      db.aiRun.count({ where: { conversation: { tenantId }, status: { in: ['pending', 'running'] } } }),
      db.workflowExecution.count({ where: { tenantId } }),
      db.documentProcessingJob.count({ where: { tenantId, status: { in: ['pending', 'running'] } } }),
      db.structuredExtractionJob.count({ where: { tenantId, status: { in: ['pending', 'running'] } } }),
      db.providerCredential.count({ where: { tenantId } }),
    ]);
    expect(unwanted.every((count) => count === 0), `${key}: active provider/job/send state`);
  }
  if (problems.length) throw new SeedError(`Verification failed:\n- ${problems.join('\n- ')}`);
  return seedStatus(db);
}
