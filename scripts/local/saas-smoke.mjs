#!/usr/bin/env node
/**
 * Nexo Comercial — local functional smoke (Phase 7).
 *
 * Exercises real HTTP contracts against the local API: public catalog and
 * billing, workspace authentication, platform administration, inventory and
 * commercial catalog. It never prints tokens or passwords, never contacts an
 * external provider and never sends a real message.
 *
 * Required env (see scripts/local/saas-local.sh smoke):
 *   SAAS_OWNER_PASSWORD, SAAS_READER_PASSWORD, SAAS_SUPERADMIN_PASSWORD,
 *   SAAS_BETA_OWNER_PASSWORD
 * Optional: API_URL (default http://127.0.0.1:8000/api/v1)
 */
const API = process.env.API_URL ?? 'http://127.0.0.1:8000/api/v1';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const alfaSlug = process.env.SAAS_ALFA_SLUG ?? 'nexo-demo-alfa';
const betaSlug = process.env.SAAS_BETA_SLUG ?? 'nexo-demo-beta';

const credentials = {
  owner: { email: 'owner.alfa@demo.example.test', password: process.env.SAAS_OWNER_PASSWORD ?? '' },
  reader: { email: 'reader.alfa@demo.example.test', password: process.env.SAAS_READER_PASSWORD ?? '' },
  beta: { email: 'owner.beta@demo.example.test', password: process.env.SAAS_BETA_OWNER_PASSWORD ?? '' },
  gamma: { email: 'owner.gamma@demo.example.test', password: process.env.SAAS_OWNER_PASSWORD ?? '' },
  delta: { email: 'owner.delta@demo.example.test', password: process.env.SAAS_OWNER_PASSWORD ?? '' },
  dual: { email: 'dual@demo.example.test', password: process.env.SAAS_READER_PASSWORD ?? '' },
  restricted: { email: 'restricted.alfa@demo.example.test', password: process.env.SAAS_READER_PASSWORD ?? '' },
  suspended: { email: 'suspended.alfa@demo.example.test', password: process.env.SAAS_READER_PASSWORD ?? '' },
  superadmin: {
    email: process.env.SAAS_SUPERADMIN_EMAIL ?? 'platform@demo.example.test',
    password: process.env.SAAS_SUPERADMIN_PASSWORD ?? '',
  },
};

let passed = 0;
/** Restores the shared demo storefront if a run mutates it. */
let restoreCatalog = null;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push({ name, detail });
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function call(method, path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.tenantId) headers['X-Tenant-ID'] = options.tenantId;
  let body;
  if (options.form) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${API}${path}`, { method, headers, body });
  const type = response.headers.get('content-type') ?? '';
  const parsed = type.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.arrayBuffer();
  return { status: response.status, body: parsed, type };
}

const data = (response) => response.body?.data ?? response.body;

async function login(role) {
  const { email, password } = credentials[role];
  if (!password) throw new Error(`missing password for ${role}`);
  const response = await call('POST', '/auth/login', { body: { email, password } });
  if (response.status !== 200) throw new Error(`login ${role} -> ${response.status}`);
  return response.body.accessToken;
}

async function contextTenant(token, tenantId) {
  const response = await call('POST', '/auth/tenant/select', {
    token,
    tenantId,
    body: { tenantId },
  });
  return response;
}

async function main() {
  // ── A. Public surfaces ───────────────────────────────────────────────────
  const plans = await call('GET', '/public/billing/plans');
  check('public plans 200', plans.status === 200);
  const planList = plans.body?.plans ?? [];
  check('public plans have integer minor-unit prices', planList.length >= 3 && planList.every((plan) => plan.prices.every((price) => typeof price.amountMinor === 'string')));
  const professional = planList.find((plan) => plan.slug === 'nexo-seed-72-professional');
  const basic = planList.find((plan) => plan.slug === 'nexo-seed-72-basic');
  check('demo plans published', Boolean(professional && basic));

  const publicAlfa = await call('GET', `/public/catalogs/${alfaSlug}`);
  check('public Alfa catalog 200', publicAlfa.status === 200);
  const publicJson = JSON.stringify(publicAlfa.body ?? {});
  check('public catalog DTO hides tenant and stock', !/tenantId|"stock"|storageKey/.test(publicJson));
  const publicBeta = await call('GET', `/public/catalogs/${betaSlug}`);
  check('public Beta catalog 200', publicBeta.status === 200);
  for (const slug of ['nexo-demo-gamma', 'nexo-demo-delta']) {
    const blocked = await call('GET', `/public/catalogs/${slug}`);
    check(`${slug} catalog is not public`, blocked.status === 404);
  }

  // ── B. Authentication and workspace context ─────────────────────────────
  const owner = await login('owner');
  const reader = await login('reader');
  const beta = await login('beta');
  const superadmin = await login('superadmin');
  check('owner/reader/beta/superadmin login', Boolean(owner && reader && beta && superadmin));

  const ownerTenants = await call('GET', '/auth/tenants', { token: owner });
  const alfa = (ownerTenants.body?.tenants ?? []).find((tenant) => tenant.slug === alfaSlug);
  const betaTenant = (ownerTenants.body?.tenants ?? []).find((tenant) => tenant.slug === betaSlug);
  check('owner lists Alfa', Boolean(alfa));
  check('owner does not list Beta', !betaTenant);

  const alfaContext = alfa ? await contextTenant(owner, alfa.id) : { status: 0 };
  check('owner selects Alfa context', alfaContext.status === 200);
  check('Alfa context exposes inventory+catalog', data(alfaContext)?.capabilities?.inventory === true && data(alfaContext)?.capabilities?.catalog === true);

  // Need Beta id from platform administration.
  const platformTenants = await call('GET', '/tenants?limit=100', { token: superadmin });
  check('platform tenants 200', platformTenants.status === 200);
  const tenantRows = data(platformTenants)?.items ?? data(platformTenants)?.tenants ?? [];
  const betaRow = tenantRows.find((tenant) => tenant.slug === betaSlug);
  const alfaRow = tenantRows.find((tenant) => tenant.slug === alfaSlug);
  const gamma = tenantRows.find((tenant) => tenant.slug === 'nexo-demo-gamma');
  const delta = tenantRows.find((tenant) => tenant.slug === 'nexo-demo-delta');
  check('platform lists Alfa and Beta', Boolean(betaRow && alfaRow));
  check('platform lists Gamma and Delta', Boolean(gamma && delta));

  if (betaRow && alfa) {
    const foreign = await contextTenant(owner, betaRow.id);
    check('owner cannot select foreign tenant context', foreign.status === 403 || foreign.status === 404, `status ${foreign.status}`);
  }

  // ── C. Platform administration ──────────────────────────────────────────
  const summary = await call('GET', '/platform/summary', { token: superadmin });
  check('SUPER_ADMIN platform summary 200', summary.status === 200);
  const ownerPlatform = await call('GET', '/platform/summary', { token: owner });
  check('tenant account denied platform summary', ownerPlatform.status === 403, `status ${ownerPlatform.status}`);
  const platformUsers = await call('GET', '/platform/users?limit=10', { token: superadmin });
  check('platform users 200', platformUsers.status === 200);
  for (const route of ['/platform/billing/plans', '/platform/billing/subscriptions']) {
    check(`${route} 200`, (await call('GET', route, { token: superadmin })).status === 200);
  }

  if (!alfa) {
    console.log('\nNo Alfa tenant found; stopping module checks.');
    return finish();
  }
  const tenantId = alfa.id;
  const contactsResponse = await call('GET', '/tenant/crm/contacts', { token: owner, tenantId });
  const contacts = contactsResponse.body?.citizens ?? [];
  check('owner reads scoped CRM', contactsResponse.status === 200 && contacts.length > 0);
  for (const route of ['/tenant/messaging/conversations', '/tenant/tickets', '/tenant/campaigns', '/tenant/notifications']) {
    check(`${route} is readable`, (await call('GET', route, { token: owner, tenantId })).status === 200);
  }
  const restricted = await login('restricted');
  check('workspace-only member cannot read CRM', (await call('GET', '/tenant/crm/contacts', { token: restricted, tenantId })).status === 403);
  const suspended = await login('suspended');
  const suspendedContext = await contextTenant(suspended, tenantId);
  check('suspended membership denied', [403, 404].includes(suspendedContext.status));
  if (gamma && delta) {
    const gammaOwner = await login('gamma');
    const deltaOwner = await login('delta');
    check('expired Gamma cannot access CRM', (await call('GET', '/tenant/crm/contacts', { token: gammaOwner, tenantId: gamma.id })).status === 403);
    check('suspended Delta cannot select context', [403, 404].includes((await contextTenant(deltaOwner, delta.id)).status));
  }
  if (betaRow) {
    const dual = await login('dual');
    const betaId = betaRow.id;
    check('dual member can select both workspaces',
      (await contextTenant(dual, tenantId)).status === 200 && (await contextTenant(dual, betaId)).status === 200);
    const tag = { token: dual, body: { name: `Smoke ${RUN}`, color: '#2563EB' } };
    check('dual member can write in Alfa', (await call('POST', '/tenant/crm/tags', { ...tag, tenantId })).status === 201);
    check('dual member cannot write in Beta', (await call('POST', '/tenant/crm/tags', { ...tag, tenantId: betaId })).status === 403);
    const foreign = contacts[0]?.id;
    check('Beta context cannot read Alfa contact', foreign &&
      (await call('GET', `/tenant/crm/contacts/${foreign}`, { token: dual, tenantId: betaId })).status === 404);
  }

  // ── D. Inventory ────────────────────────────────────────────────────────
  const dashboard = await call('GET', '/tenant/inventory/dashboard', { token: owner, tenantId });
  check('inventory dashboard 200', dashboard.status === 200);

  const category = await call('POST', '/tenant/inventory/categories', {
    token: owner,
    tenantId,
    body: { name: `E2E Categoría ${RUN}`, description: 'Sintética' },
  });
  check('inventory category created', category.status === 201, `status ${category.status}`);

  const product = await call('POST', '/tenant/inventory/products', {
    token: owner,
    tenantId,
    body: {
      name: `E2E Producto ${RUN}`,
      currency: 'MXN',
      unit: 'piece',
      ...(category.status === 201 ? { categoryId: data(category).id } : {}),
      variants: [{ sku: `E2E-${RUN}-A`, isDefault: true, minStock: '2' }],
    },
  });
  check('inventory product+default variant created', product.status === 201, `status ${product.status}`);
  const variantId = data(product)?.variants?.[0]?.id;

  const warehouse = await call('POST', '/tenant/inventory/warehouses', {
    token: owner,
    tenantId,
    body: { name: `E2E Almacén ${RUN}`, code: `E2E-${RUN}` },
  });
  check('inventory warehouse created', warehouse.status === 201, `status ${warehouse.status}`);
  const warehouseId = data(warehouse)?.id;
  const locationId = data(warehouse)?.locations?.[0]?.id;

  if (variantId && warehouseId && locationId) {
    const key = `e2e-input-${RUN}`;
    const input = await call('POST', '/tenant/inventory/movements/input', {
      token: owner,
      tenantId,
      headers: { 'Idempotency-Key': key },
      body: {
        type: 'input',
        idempotencyKey: key,
        reason: 'E2E entrada',
        items: [{ variantId, quantity: '10', warehouseId, locationId }],
      },
    });
    check('inventory input 10', input.status === 201, `status ${input.status}`);
    const replay = await call('POST', '/tenant/inventory/movements/input', {
      token: owner,
      tenantId,
      headers: { 'Idempotency-Key': key },
      body: {
        type: 'input',
        idempotencyKey: key,
        reason: 'E2E entrada',
        items: [{ variantId, quantity: '10', warehouseId, locationId }],
      },
    });
    check('inventory input replay is idempotent', replay.status === 201 && data(replay)?.id === data(input)?.id);

    const conflict = await call('POST', '/tenant/inventory/movements/input', {
      token: owner,
      tenantId,
      headers: { 'Idempotency-Key': key },
      body: {
        type: 'input',
        idempotencyKey: key,
        reason: 'E2E entrada distinta',
        items: [{ variantId, quantity: '99', warehouseId, locationId }],
      },
    });
    check('inventory idempotency payload mismatch rejected', conflict.status === 409, `status ${conflict.status}`);

    const balances = await call('GET', `/tenant/inventory/balances?variantId=${variantId}`, { token: owner, tenantId });
    const balanceRows = data(balances)?.items ?? [];
    check('balance matches input movement', balanceRows.reduce((sum, row) => sum + Number(row.quantity), 0) === 10, JSON.stringify(balanceRows.map((row) => row.quantity)));

    const output = await call('POST', '/tenant/inventory/movements/output', {
      token: owner,
      tenantId,
      body: { type: 'output', reason: 'E2E salida', items: [{ variantId, quantity: '4', warehouseId, locationId }] },
    });
    check('inventory output 4', output.status === 201, `status ${output.status}`);

    const oversized = await call('POST', '/tenant/inventory/movements/output', {
      token: owner,
      tenantId,
      body: { type: 'output', reason: 'E2E salida excesiva', items: [{ variantId, quantity: '1000', warehouseId, locationId }] },
    });
    check('inventory rejects negative stock', oversized.status === 409 || oversized.status === 400, `status ${oversized.status}`);

    const after = await call('GET', `/tenant/inventory/balances?variantId=${variantId}`, { token: owner, tenantId });
    check('balance after output is 6', (data(after)?.items ?? []).reduce((sum, row) => sum + Number(row.quantity), 0) === 6);

    const reversed = await call('POST', `/tenant/inventory/movements/${data(output)?.id}/reverse`, {
      token: owner,
      tenantId,
      body: { reason: 'E2E reverso', idempotencyKey: `e2e-reverse-${RUN}` },
    });
    check('inventory reversal created', reversed.status === 201, `status ${reversed.status}`);

    const warehouseB = await call('POST', '/tenant/inventory/warehouses', {
      token: owner,
      tenantId,
      body: { name: `E2E Almacén B ${RUN}`, code: `E2E-${RUN}-B` },
    });
    const warehouseBId = data(warehouseB)?.id;
    const locationBId = data(warehouseB)?.locations?.[0]?.id;
    check('second warehouse created', warehouseB.status === 201, `status ${warehouseB.status}`);

    if (warehouseBId && locationBId) {
      const transfer = await call('POST', '/tenant/inventory/movements/transfer', {
        token: owner,
        tenantId,
        body: {
          type: 'transfer',
          reason: 'E2E transferencia',
          items: [{
            variantId,
            quantity: '2',
            fromWarehouseId: warehouseId,
            fromLocationId: locationId,
            toWarehouseId: warehouseBId,
            toLocationId: locationBId,
          }],
        },
      });
      check('inventory transfer created', transfer.status === 201, `status ${transfer.status}`);

      const transferred = await call('GET', `/tenant/inventory/balances?variantId=${variantId}`, { token: owner, tenantId });
      const transferRows = data(transferred)?.items ?? [];
      check(
        'transfer keeps the total and moves it between warehouses',
        transferRows.reduce((sum, row) => sum + Number(row.quantity), 0) === 10 &&
          transferRows.some((row) => row.warehouseId === warehouseBId && Number(row.quantity) === 2),
        JSON.stringify(transferRows.map((row) => [row.warehouseName, row.quantity])),
      );

      const adjustment = await call('POST', '/tenant/inventory/movements/adjustment', {
        token: owner,
        tenantId,
        body: {
          type: 'adjustment',
          reason: 'E2E ajuste',
          items: [{ variantId, delta: '-1', warehouseId: warehouseBId, locationId: locationBId }],
        },
      });
      check('inventory adjustment created with authoritative delta', adjustment.status === 201, `status ${adjustment.status}`);
      const adjusted = await call('GET', `/tenant/inventory/balances?variantId=${variantId}`, { token: owner, tenantId });
      check(
        'adjustment reduces the exact balance',
        (data(adjusted)?.items ?? []).reduce((sum, row) => sum + Number(row.quantity), 0) === 9,
      );
    }

    const readerWrite = await call('POST', '/tenant/inventory/categories', {
      token: reader,
      tenantId,
      body: { name: `E2E Lector ${RUN}` },
    });
    check('reader cannot write inventory', readerWrite.status === 403, `status ${readerWrite.status}`);

    if (betaRow) {
      const betaInventory = await call('GET', '/tenant/inventory/dashboard', { token: beta, tenantId: betaRow.id });
      check('Beta inventory available', betaInventory.status === 200, `status ${betaInventory.status}`);
    }
  } else {
    check('inventory ids available for movement checks', false);
  }

  // ── E. Commercial catalog ───────────────────────────────────────────────
  const slug = `e2e-catalogo-${RUN}`;
  const originalSettings = data(await call('GET', '/tenant/catalog/settings', { token: owner, tenantId }))?.catalog;
  if (originalSettings) {
    restoreCatalog = async () => {
      await call('PUT', '/tenant/catalog/settings', {
        token: owner,
        tenantId,
        body: {
          name: originalSettings.name,
          description: originalSettings.description ?? undefined,
          publicSlug: originalSettings.publicSlug,
          contactEmail: originalSettings.contactEmail ?? undefined,
          contactPhone: originalSettings.contactPhone ?? undefined,
          whatsappPhone: originalSettings.whatsappPhone ?? undefined,
          showPrices: originalSettings.showPrices,
          outOfStockBehavior: originalSettings.outOfStockBehavior,
        },
      });
      restoreCatalog = null;
    };
  }
  const settings = await call('PUT', '/tenant/catalog/settings', {
    token: owner,
    tenantId,
    body: {
      name: `E2E Catálogo ${RUN}`,
      description: 'Escaparate sintético de aceptación',
      publicSlug: slug,
      showPrices: true,
      outOfStockBehavior: 'show_unavailable',
    },
  });
  check('catalog settings saved', settings.status === 200, `status ${settings.status}`);

  const activated = await call('POST', '/tenant/catalog/settings/activate', { token: owner, tenantId, body: {} });
  check('catalog activated', activated.status === 200 && data(activated)?.isActive === true, `status ${activated.status}`);

  const selector = await call('GET', `/tenant/catalog/products?search=${encodeURIComponent(`E2E Producto ${RUN}`)}`, { token: owner, tenantId });
  const selectable = (data(selector)?.items ?? []).find(
    (item) => item.id === data(product)?.id && item.variants.some((variant) => variant.isActive),
  );
  check('catalog lists inventory products', Boolean(selectable));

  let itemId;
  if (selectable) {
    const itemVariant = selectable.variants.find((variant) => variant.isActive);
    const item = await call('POST', '/tenant/catalog/items', {
      token: owner,
      tenantId,
      body: {
        productId: selectable.id,
        title: `E2E Publicación ${RUN}`,
        description: 'Descripción sintética',
        priceVisibility: 'visible',
        variantIds: [itemVariant.id],
      },
    });
    check('catalog item created as draft', item.status === 201 && data(item)?.status === 'draft', `status ${item.status}`);
    itemId = data(item)?.id;

    const variants = await call('PUT', `/tenant/catalog/items/${itemId}/variants`, {
      token: owner,
      tenantId,
      body: { variants: [{ variantId: itemVariant.id, priceMinor: '12345', isPublished: true }] },
    });
    check('catalog variant price set', variants.status === 200, `status ${variants.status}`);

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAn0lEQVRoge2SQQkAQRDDqqQ6T2JkrYh7hIFCBKSh6cdpoht0A9ArdhfiLtENugHoFbsLcZfoBt0A9IrdhbhLdINuAHrF7kLcJbpBNwC9Ynch7hLdoBuAXrG7EHeJbtANQK/YXYi7RDfoBqBX7C7EXaIbdAPQK3YX4i7RDboB6BW7C3GX6AbdAPSK3YW4S3SDbgB6xe5C3CW6QTcAveIfHn1w4Ty4UmDiAAAAAElFTkSuQmCC',
      'base64',
    );
    const form = new FormData();
    form.append('image', new Blob([png], { type: 'image/png' }), 'e2e.png');
    const image = await call('POST', `/tenant/catalog/items/${itemId}/images`, { token: owner, tenantId, form });
    check('catalog image uploaded', image.status === 201, `status ${image.status} ${JSON.stringify(image.body)}`);
    if (image.status === 201) {
      const publishImage = await call('PATCH', `/tenant/catalog/items/${itemId}/images/${data(image)?.id}`, {
        token: owner,
        tenantId,
        body: { isPublished: true },
      });
      check('catalog image published', publishImage.status === 200, `status ${publishImage.status}`);
      const primary = await call('PATCH', `/tenant/catalog/items/${itemId}/images/${data(image)?.id}`, {
        token: owner,
        tenantId,
        body: { isPrimary: true },
      });
      check('catalog image marked primary', primary.status === 200, `status ${primary.status}`);
    }

    const published = await call('POST', `/tenant/catalog/items/${itemId}/publish`, { token: owner, tenantId, body: {} });
    check('catalog item published', published.status === 200 && data(published)?.status === 'published', `status ${published.status}`);

    const publicCatalog = await call('GET', `/public/catalogs/${slug}`);
    check('public catalog visible', publicCatalog.status === 200, `status ${publicCatalog.status}`);
    const publicItems = await call('GET', `/public/catalogs/${slug}/items?search=${encodeURIComponent(`E2E Publicación ${RUN}`)}`);
    const publicItem = (data(publicItems)?.items ?? []).find((entry) => entry.title === `E2E Publicación ${RUN}`);
    check('published item listed publicly', Boolean(publicItem), `status ${publicItems.status}`);

    if (publicItem) {
      const detail = await call('GET', `/public/catalogs/${slug}/items/${publicItem.slug}`);
      check('public item detail 200', detail.status === 200);
      if (publicItem.images?.[0]?.url) {
        const imageResponse = await fetch(publicItem.images[0].url);
        check('public image served as webp', imageResponse.status === 200 && (imageResponse.headers.get('content-type') ?? '').includes('image/webp'));
      }
    }

    // Exhausting the variant flips public availability to out_of_stock.
    if (variantId && warehouseId && locationId) {
      const current = await call('GET', `/tenant/inventory/balances?variantId=${variantId}`, { token: owner, tenantId });
      for (const row of data(current)?.items ?? []) {
        if (Number(row.quantity) <= 0) continue;
        await call('POST', '/tenant/inventory/movements/output', {
          token: owner,
          tenantId,
          body: {
            type: 'output',
            reason: 'E2E agotar',
            items: [{
              variantId,
              quantity: row.quantity,
              warehouseId: row.warehouseId,
              locationId: row.locationId,
            }],
          },
        });
      }
      const afterStock = publicItem
        ? await call('GET', `/public/catalogs/${slug}/items/${publicItem.slug}`)
        : { status: 0 };
      const variant = data(afterStock)?.variants?.[0];
      check('public availability follows inventory', afterStock.status === 200 && variant?.availability === 'out_of_stock', `availability ${variant?.availability}`);
    }

    const readerPublish = await call('POST', `/tenant/catalog/items/${itemId}/publish`, { token: reader, tenantId, body: {} });
    check('reader cannot publish catalog', readerPublish.status === 403, `status ${readerPublish.status}`);

    const unpublished = await call('POST', `/tenant/catalog/items/${itemId}/unpublish`, { token: owner, tenantId, body: {} });
    check('catalog item unpublished', unpublished.status === 200 && data(unpublished)?.status === 'unpublished');
    const afterUnpublish = publicItem
      ? await call('GET', `/public/catalogs/${slug}/items/${publicItem.slug}`)
      : { status: 0 };
    check('unpublished item is not public', afterUnpublish.status === 404, `status ${afterUnpublish.status}`);
    if (publicItem?.images?.[0]?.url) {
      const revoked = await fetch(publicItem.images[0].url);
      check('image link revoked after unpublish', revoked.status === 404, `status ${revoked.status}`);
    }
  } else {
    check('catalog publication flow executed', false);
  }

  if (restoreCatalog) await restoreCatalog();

  if (betaRow) {
    const betaCatalog = await call('GET', '/tenant/catalog/settings', { token: beta, tenantId: betaRow.id });
    check('Beta catalog available', betaCatalog.status === 200, `status ${betaCatalog.status}`);
  }

  return finish();
}

function finish() {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`- ${failure.name}${failure.detail ? `: ${failure.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(`smoke aborted: ${error.message}`);
  if (restoreCatalog) await restoreCatalog().catch(() => {});
  process.exitCode = 1;
});
