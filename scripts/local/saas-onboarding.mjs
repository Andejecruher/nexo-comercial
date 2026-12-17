#!/usr/bin/env node
/**
 * Nexo Comercial — local onboarding acceptance (Phase 7).
 *
 * Public plan selection → checkout → simulated payment (approved/rejected) →
 * tenant provisioning → local invitation capture → activation → login →
 * workspace/subscription checks → platform suspension/reactivation.
 *
 * No real payment, email or message is produced. Tokens and passwords are
 * never printed. Requires the local API with MAIL_PROVIDER=fake and
 * MAIL_FAKE_OUTBOX_DIR pointing at the same directory this script reads.
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const API = process.env.API_URL ?? 'http://127.0.0.1:8000/api/v1';
const OUTBOX = resolve(process.env.MAIL_FAKE_OUTBOX_DIR ?? 'backend/.tmp/saas-local/mail');
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const SUPERADMIN_EMAIL = process.env.SAAS_SUPERADMIN_EMAIL ?? 'platform@demo.example.test';
const SUPERADMIN_PASSWORD = process.env.SAAS_SUPERADMIN_PASSWORD ?? '';

let passed = 0;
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
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${API}${path}`, { method, headers, body });
  const type = response.headers.get('content-type') ?? '';
  const parsed = type.includes('application/json') ? await response.json().catch(() => null) : null;
  return { status: response.status, body: parsed };
}

const data = (response) => response.body?.data ?? response.body;

async function latestInvitation(email) {
  if (!existsSync(OUTBOX)) return null;
  const files = (await readdir(OUTBOX)).filter((name) => name.endsWith('.json')).sort();
  for (const file of files.reverse()) {
    const message = JSON.parse(await readFile(join(OUTBOX, file), 'utf8'));
    if (message.to?.email === email) return message;
  }
  return null;
}

function activationToken(message) {
  const source = `${message?.text ?? ''}\n${message?.html ?? ''}`;
  const match = source.match(/https?:\/\/[^\s"'<>\\)]*activate-account[^\s"'<>\\)]*/);
  if (!match) return null;
  try {
    return new URL(match[0]).searchParams.get('token');
  } catch {
    return null;
  }
}

async function main() {
  const plans = await call('GET', '/public/billing/plans');
  const plan = (plans.body?.plans ?? []).find((entry) => entry.slug === 'nexo-seed-72-professional');
  const price = plan?.prices?.find((entry) => entry.billingPeriod === 'monthly');
  check('professional plan with monthly price available', Boolean(price));
  if (!price) return;

  const slug = `e2e-onboard-${RUN}`;
  const email = `owner.${RUN}@e2e.local`;
  const company = `E2E Onboarding ${RUN}`;
  const registration = { name: company, slug, contactEmail: email, ownerFullName: 'Propietario E2E' };
  const key = randomUUID();

  // Retry with the same idempotency key returns the same checkout.
  const first = await call('POST', '/public/billing/checkouts', {
    headers: { 'Idempotency-Key': key },
    body: { planPriceId: price.id, registration },
  });
  check('checkout created', first.status === 201, `status ${first.status}`);
  const second = await call('POST', '/public/billing/checkouts', {
    headers: { 'Idempotency-Key': key },
    body: { planPriceId: price.id, registration },
  });
  check('checkout retry is idempotent', second.status === 201 && data(second)?.id === data(first)?.id);
  const tampered = await call('POST', '/public/billing/checkouts', {
    headers: { 'Idempotency-Key': key },
    body: { planPriceId: price.id, registration: { ...registration, slug: `${slug}-alterado` } },
  });
  check('checkout payload tampering rejected', tampered.status === 400 || tampered.status === 409, `status ${tampered.status}`);

  // Rejected simulated payment does not provision.
  const rejectedKey = randomUUID();
  const rejectedCheckout = await call('POST', '/public/billing/checkouts', {
    headers: { 'Idempotency-Key': rejectedKey },
    body: {
      planPriceId: price.id,
      registration: {
        name: `E2E Rechazado ${RUN}`,
        slug: `e2e-rejected-${RUN}`,
        contactEmail: `rejected.${RUN}@e2e.local`,
        ownerFullName: 'Rechazado E2E',
      },
    },
  });
  const rejectedPayment = await call('POST', `/public/billing/checkouts/${data(rejectedCheckout)?.id}/fake-payment`, {
    headers: { 'Idempotency-Key': rejectedKey },
    body: { outcome: 'rejected' },
  });
  check('rejected payment returns non-approved state', rejectedPayment.status === 200 && data(rejectedPayment)?.status !== 'completed', `status ${rejectedPayment.status} ${data(rejectedPayment)?.status}`);
  check('rejected checkout has no tenant', data(rejectedPayment)?.tenantId == null);

  // Approved payment provisions exactly one tenant.
  const approvedPayment = await call('POST', `/public/billing/checkouts/${data(first)?.id}/fake-payment`, {
    headers: { 'Idempotency-Key': key },
    body: { outcome: 'approved' },
  });
  check('approved payment completes checkout', approvedPayment.status === 200 && data(approvedPayment)?.tenantId, `status ${approvedPayment.status}`);
  const tenantId = data(approvedPayment)?.tenantId;

  const replay = await call('POST', `/public/billing/checkouts/${data(first)?.id}/fake-payment`, {
    headers: { 'Idempotency-Key': key },
    body: { outcome: 'approved' },
  });
  check('payment replay does not create another tenant', replay.status === 200 && data(replay)?.tenantId === tenantId, `status ${replay.status}`);

  const superadmin = await call('POST', '/auth/login', {
    body: { email: SUPERADMIN_EMAIL, password: SUPERADMIN_PASSWORD },
  });
  const superToken = superadmin.body?.accessToken;
  const tenantList = await call('GET', '/tenants?limit=100', { token: superToken });
  const rows = data(tenantList)?.items ?? data(tenantList)?.tenants ?? [];
  const matches = rows.filter((row) => row.slug === slug);
  check(
    'exactly one tenant for the provisioned slug',
    matches.length === 1,
    `rows=${rows.length} matches=${matches.length} onboardSlugs=${rows.filter((row) => row.slug?.startsWith('e2e-onboard-')).map((row) => row.slug).join(',')}`,
  );
  check('rejected registration created no tenant', !rows.some((row) => row.slug === `e2e-rejected-${RUN}`));

  // Local invitation capture.
  const message = await latestInvitation(email);
  check('owner invitation captured locally', Boolean(message));
  const token = activationToken(message);
  check('invitation contains an activation token', Boolean(token));

  if (token) {
    const validation = await call('GET', `/auth/activate-account/validate?token=${encodeURIComponent(token)}`);
    check('activation token validates', validation.status === 200 && validation.body?.valid === true, `status ${validation.status}`);
    check('activation identifies the company', validation.body?.teamName === company, validation.body?.teamName);

    const password = `Local-${RUN}-Passw0rd!`;
    const activation = await call('POST', '/auth/activate-account', {
      body: { token, password, passwordConfirmation: password },
    });
    check('owner activates account', activation.status === 200, `status ${activation.status}`);

    const reused = await call('GET', `/auth/activate-account/validate?token=${encodeURIComponent(token)}`);
    check('activation token is single use', reused.body?.valid === false);

    const login = await call('POST', '/auth/login', { body: { email, password } });
    check('owner logs in after activation', login.status === 200, `status ${login.status}`);
    const ownerToken = login.body?.accessToken;

    const tenants = await call('GET', '/auth/tenants', { token: ownerToken });
    const own = (data(tenants)?.tenants ?? []).find((row) => row.id === tenantId);
    check('owner sees the new tenant', Boolean(own));

    if (own) {
      const context = await call('POST', '/auth/tenant/select', {
        token: ownerToken,
        tenantId,
        body: { tenantId },
      });
      check('owner resolves workspace context', context.status === 200, `status ${context.status}`);
      const capabilities = data(context)?.capabilities ?? {};

      const subscription = await call('GET', '/tenant/billing/subscription', { token: ownerToken, tenantId });
      const subscriptionBody = data(subscription);
      check(
        'subscription active for the new tenant',
        subscription.status === 200 &&
          ['active', 'trialing'].includes(subscriptionBody?.subscription?.status) &&
          subscriptionBody?.commercial?.mode === 'allowed',
        `status ${subscription.status} sub=${subscriptionBody?.subscription?.status} mode=${subscriptionBody?.commercial?.mode}`,
      );

      for (const [module, path] of [
        ['crm', '/tenant/crm/contacts'],
        ['tickets', '/tenant/tickets'],
        ['conversations', '/tenant/conversations'],
        ['notifications', '/tenant/notifications'],
        ['campaigns', '/tenant/campaigns'],
        ['templates', '/tenant/templates'],
      ]) {
        const response = await call('GET', path, { token: ownerToken, tenantId });
        check(`workspace module ${module} responds (200 or explicit gate)`, response.status === 200 || [403, 404].includes(response.status), `status ${response.status} code ${response.body?.code ?? ''}`);
      }

      check('plan capability projected to tenant row (crm)', capabilities.crm === true, `crm=${capabilities.crm}`);
      check('inventory module entitlement provisioned', capabilities.inventory === true);
      check('catalog module entitlement provisioned', capabilities.catalog === true);

      // ── Phase 7.3 Owner policy: operate contracted modules without a
      // platform grant, with restricted operations still denied. ──────────
      const ownerPermissions = data(context)?.permissions ?? [];
      check(
        'owner policy includes contracted module permissions',
        ownerPermissions.includes('tenant.inventory.read') && ownerPermissions.includes('tenant.catalog.read'),
        `permissions=${ownerPermissions.length}`,
      );
      check(
        'owner policy excludes outbound messaging and campaign execution',
        !ownerPermissions.includes('tenant.messaging.send') &&
          !ownerPermissions.includes('tenant.campaigns.execute'),
      );

      const inventoryDashboard = await call('GET', '/tenant/inventory/dashboard', { token: ownerToken, tenantId });
      check('owner opens contracted inventory', inventoryDashboard.status === 200, `status ${inventoryDashboard.status} code ${inventoryDashboard.body?.code ?? ''}`);
      const product = await call('POST', '/tenant/inventory/products', {
        token: ownerToken,
        tenantId,
        body: {
          name: `Owner Product ${RUN}`,
          currency: 'MXN',
          unit: 'piece',
          variants: [{ sku: `OWNER-${RUN}`, isDefault: true, minStock: '1' }],
        },
      });
      check('owner writes contracted inventory', product.status === 201, `status ${product.status} code ${product.body?.code ?? ''}`);
      const ownerVariantId = data(product)?.variants?.[0]?.id;

      const catalogSlug = `e2e-owner-${RUN}`;
      const settings = await call('PUT', '/tenant/catalog/settings', {
        token: ownerToken,
        tenantId,
        body: {
          name: `Owner Catalog ${RUN}`,
          description: 'Owner-published storefront',
          publicSlug: catalogSlug,
          showPrices: true,
          outOfStockBehavior: 'show_unavailable',
        },
      });
      check('owner configures contracted catalog', settings.status === 200, `status ${settings.status} code ${settings.body?.code ?? ''}`);
      const activated = await call('POST', '/tenant/catalog/settings/activate', { token: ownerToken, tenantId, body: {} });
      check('owner activates contracted catalog', activated.status === 200, `status ${activated.status} code ${activated.body?.code ?? ''}`);

      if (ownerVariantId) {
        const item = await call('POST', '/tenant/catalog/items', {
          token: ownerToken,
          tenantId,
          body: {
            productId: data(product)?.id,
            title: `Owner Publication ${RUN}`,
            description: 'Owner-published item',
            priceVisibility: 'visible',
            variantIds: [ownerVariantId],
          },
        });
        check('owner creates a catalog item', item.status === 201, `status ${item.status}`);
        const itemId = data(item)?.id;
        const priced = await call('PUT', `/tenant/catalog/items/${itemId}/variants`, {
          token: ownerToken,
          tenantId,
          body: { variants: [{ variantId: ownerVariantId, priceMinor: '2500', isPublished: true }] },
        });
        check('owner sets the catalog price', priced.status === 200, `status ${priced.status}`);
        const published = await call('POST', `/tenant/catalog/items/${itemId}/publish`, { token: ownerToken, tenantId, body: {} });
        check('owner publishes the catalog item', published.status === 200, `status ${published.status}`);
        const publicCatalog = await call('GET', `/public/catalogs/${catalogSlug}`);
        check('owner storefront is public', publicCatalog.status === 200, `status ${publicCatalog.status}`);
      } else {
        check('owner catalog publication chain', false, 'missing owner variant');
      }

      const sendDenied = await call('POST', `/tenant/messaging/conversations/${randomUUID()}/messages`, {
        token: ownerToken,
        tenantId,
        body: { content: 'blocked' },
      });
      check('owner cannot send outbound messages', sendDenied.status === 403, `status ${sendDenied.status}`);
      const executeDenied = await call('POST', `/tenant/campaigns/${randomUUID()}/execute`, {
        token: ownerToken,
        tenantId,
        body: {},
      });
      check('owner cannot execute campaigns', executeDenied.status === 403, `status ${executeDenied.status}`);

      // Platform administration: suspension revokes workspace access, reactivation restores it.
      const suspend = await call('PATCH', `/tenants/${tenantId}/status`, {
        token: superToken,
        body: { status: 'suspended', reason: 'E2E suspension check' },
      });
      check('platform suspends tenant', suspend.status === 200, `status ${suspend.status}`);
      const blocked = await call('POST', '/auth/tenant/select', { token: ownerToken, tenantId, body: { tenantId } });
      check('suspended tenant context denied', blocked.status === 401 || blocked.status === 403, `status ${blocked.status}`);
      const reactivate = await call('PATCH', `/tenants/${tenantId}/status`, {
        token: superToken,
        body: { status: 'active', reason: 'E2E reactivation' },
      });
      check('platform reactivates tenant', reactivate.status === 200, `status ${reactivate.status}`);
      const restored = await call('POST', '/auth/tenant/select', { token: ownerToken, tenantId, body: { tenantId } });
      check('workspace restored after reactivation', restored.status === 200, `status ${restored.status}`);
    }
  }
}

function finish() {
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`- ${failure.name}${failure.detail ? `: ${failure.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().then(finish).catch((error) => {
  console.error(`onboarding aborted: ${error.message}`);
  process.exitCode = 1;
});
